import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {LocalProvider,podmanArgs} from '../runtime/local-provider.mjs';
import {telemetryNormalizer} from '../runtime/telemetry.mjs';
const image='localhost/agent-os-codex:0.175.0';
const fixture=fileURLToPath(new URL('../runtime/fixtures/fake-app-server.mjs',import.meta.url));
function harness(root,overrides={}){
 const calls=[],events=[],environments=[];
 const provider=new LocalProvider({root,image,runPodman:async()=>1,onEvent:async e=>events.push(e),spawnProcess:(_bin,args,options)=>{
  calls.push(args);environments.push(options.env);const mount=args[args.findIndex((a,i)=>args[i-1]==='--volume'&&a.includes(':/codex-state:'))];
  return spawn(process.execPath,[fixture,mount.split(':')[0]],{stdio:['pipe','pipe','pipe']});
 },...overrides});return {provider,calls,events,environments};
}
const operation=(sessionId,text='work')=>({sessionId,operationId:randomUUID(),input:[{type:'text',text}]});
async function isolated(fn){const root=await mkdtemp(join(tmpdir(),'agentos-local-test-'));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}}

test('Podman arguments prohibit host credentials, socket, privilege and network host mode',()=>{
 const a=podmanArgs({name:'test-123',workspace:'/tmp/work',codexHome:'/tmp/state',image,uid:1000,gid:1000},['app-server','--listen','stdio://']);
 assert.ok(a.includes('--log-driver=none'));assert.ok(a.includes('--network=private'));assert.ok(a.includes('--read-only'));assert.ok(a.includes('--userns=keep-id'));assert.ok(a.includes('--cap-drop=ALL'));assert.ok(a.includes('--security-opt=no-new-privileges'));
 assert.equal(a.filter(x=>x==='--volume').length,2);assert.ok(!a.join(' ').includes('podman.sock'));assert.ok(!a.includes('--privileged'));assert.ok(!a.includes('--network=host'));
 assert.throws(()=>podmanArgs({name:'test-123',workspace:'/tmp/work',codexHome:'/tmp/state',image,uid:0,gid:0},[]));
});
test('stop and resume same thread in a new container; duplicate receipt does not rerun',async()=>isolated(async root=>{
 const sessionId=randomUUID(),first=operation(sessionId),h=harness(root);
 const a=await h.provider.run(first);assert.equal(a.status,'completed');assert.equal(a.generation,1);assert.equal(h.calls.length,1);
 await writeFile(join(root,sessionId,'workspace','uncommitted.txt'),'preserved');
 const h2=harness(root);const b=await h2.provider.run(operation(sessionId,'continue'));assert.equal(b.threadId,a.threadId);assert.equal(b.generation,2);assert.notEqual(b.executionId,a.executionId);
 assert.equal(await readFile(join(root,sessionId,'workspace','uncommitted.txt'),'utf8'),'preserved');
 const duplicate=await h2.provider.run(first);assert.equal(duplicate.replayed,true);assert.equal(duplicate.executionId,a.executionId);assert.equal(h2.calls.length,1);
 await assert.rejects(h2.provider.run({...first,input:[{type:'text',text:'different'}]}),/identity conflict/);
 assert.ok(h.events.some(e=>e.kind==='runtime.command.completed'&&e.payload.summary==='npm run typecheck'&&e.payload.exitCode===0));
 assert.ok(!JSON.stringify(h.events).includes('SECRET-output'));
 assert.equal((await h2.provider.status(sessionId)).phase,'idle');
}));
test('disconnect after turn delivery fences further execution',async()=>isolated(async root=>{
 const sessionId=randomUUID(),h=harness(root);
 await assert.rejects(h.provider.run(operation(sessionId,'disconnect')));
 assert.equal((await h.provider.status(sessionId)).phase,'uncertain');
 await assert.rejects(h.provider.run(operation(sessionId)),/recovery required/);
 assert.equal(h.calls.length,1);
}));
test('missing saved thread does not silently start a replacement',async()=>isolated(async root=>{
 const sessionId=randomUUID(),h=harness(root);await h.provider.run(operation(sessionId));
 await rm(join(root,sessionId,'codex','fake-thread'));
 await assert.rejects(h.provider.run(operation(sessionId)),/thread\/resume/);assert.equal((await h.provider.status(sessionId)).phase,'uncertain');
}));
test('existing container fails closed before App Server launch',async()=>isolated(async root=>{
 const h=harness(root,{runPodman:async()=>0});await assert.rejects(h.provider.run(operation(randomUUID())),/already exists/);assert.equal(h.calls.length,0);
}));
test('concurrent execution is rejected by session fence',async()=>isolated(async root=>{
 let entered,release;const observed=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 const h=harness(root,{onEvent:async()=>{entered();await gate;}});const sessionId=randomUUID();const first=h.provider.run(operation(sessionId));
 await observed;
 try{await assert.rejects(h.provider.run(operation(sessionId)),/already active/);}finally{release();}
 await first;assert.equal(h.calls.length,1);
}));
test('telemetry emits only approved command forms, tool names and measured metadata',()=>{
 const f=telemetryNormalizer({sessionId:'s',executionId:'e',knownMcpTools:['agent-os/get_plan']});
 const item=(item)=>({method:'item/completed',params:{threadId:'t',turnId:'u',item:{id:'i',...item}}});
 const command=f(item({type:'commandExecution',command:'curl -H Authorization:secret',aggregatedOutput:'secret',exitCode:0}));assert.equal(command.payload.summary,'Shell command');
 const mcp=f(item({type:'mcpToolCall',server:'agent-os',tool:'get_plan',arguments:{token:'secret'},result:'secret'}));assert.equal(mcp.payload.summary,'agent-os/get_plan');assert.ok(!JSON.stringify([command,mcp]).includes('secret'));
 assert.equal(f(item({type:'reasoning',summary:['private']})),null);
 assert.equal(f({method:'item/agentMessage/delta',params:{threadId:'t',turnId:'u',delta:'secret'}}),null);
});

test('managed execution gets an automatic MCP bearer without exposing it in Podman arguments',async()=>isolated(async root=>{
 const h=harness(root),token='rp1_'+'a'.repeat(118);
 const first=operation(randomUUID());
 const mcp={url:'https://agent-os.archeonis.dev/mcp',token};
 assert.equal((await h.provider.run({...first,mcp})).status,'completed');
 assert.ok(h.calls[0].includes('AGENT_OS_MCP_TOKEN'));
 assert.ok(h.calls[0].some(a=>a.includes('mcp_servers.agent-os.bearer_token_env_var')));
 assert.ok(h.calls[0].some(a=>a.includes('shell_environment_policy.exclude')));
 assert.ok(!JSON.stringify(h.calls[0]).includes(token));
 assert.equal(h.environments[0].AGENT_OS_MCP_TOKEN,token);
 const rotated='rp1_'+'b'.repeat(118);
 assert.equal((await h.provider.run({...operation(first.sessionId),mcp:{...mcp,token:rotated}})).status,'completed');
 assert.equal(h.environments[1].AGENT_OS_MCP_TOKEN,rotated);
 assert.ok(!JSON.stringify(h.calls[1]).includes(rotated));
}));

test('SELinux detection honours enforcing and permissive modes and labels only dedicated private mounts',async()=>isolated(async root=>{
 const {selinuxEnabled}=await import('../runtime/local-provider.mjs');
 assert.equal(selinuxEnabled({hasEnforce:()=>true,getEnforce:()=>{throw Error('not needed');}}),true);
 for(const mode of ['Enforcing','Permissive','Disabled']){
   assert.equal(selinuxEnabled({hasEnforce:()=>false,getEnforce:()=>mode+'\n'}),mode!=='Disabled');
 }
 assert.equal(selinuxEnabled({hasEnforce:()=>false,getEnforce:()=>{throw Error('not installed');}}),false);
 const calls=[],sessionId=randomUUID();
 const provider=new LocalProvider({root,image,selinux:true,runPodman:async(_bin,args)=>{calls.push(args);return args[0]==='container'?1:0;}});
 await provider.login(sessionId);
 const mounts=calls[1].filter((_,i,a)=>a[i-1]==='--volume');
 assert.deepEqual(mounts,[join(root,sessionId,'workspace')+':/workspace:rw,Z',join(root,sessionId,'codex')+':/codex-state:rw,Z']);
 assert.ok(!calls[1].includes('label=disable'));
 const h=harness(root,{selinux:true});
 await h.provider.run(operation(randomUUID()));
 assert.ok(h.calls[0].filter((_,i,a)=>a[i-1]==='--volume').every(x=>x.endsWith(':rw,Z')));
}));

test('legacy empty session lock recovers only when its container is absent; uncertain turn remains fenced',async()=>isolated(async root=>{
 const sessionId=randomUUID(),legacy=join(root,sessionId,'execution.lock');
 await mkdir(legacy,{recursive:true,mode:0o700});
 const blocked=harness(root,{runPodman:async()=>0});
 await assert.rejects(blocked.provider.run(operation(sessionId)),/already exists/);
 const h=harness(root);
 const result=await h.provider.run(operation(sessionId));
 assert.equal(result.status,'completed');
 await assert.rejects(readFile(legacy),/ENOENT/);
 await assert.rejects(h.provider.run(operation(sessionId,'disconnect')));
 await mkdir(legacy,{mode:0o700});
 await assert.rejects(h.provider.run(operation(sessionId)),/recovery required/);
 assert.equal(h.calls.length,2);
}));

test('recovery container check rejects every managed container name, but leaves unrelated ones untouched',async()=>isolated(async root=>{
 const {assertNoManagedContainers,containerName}=await import('../runtime/local-provider.mjs');
 const account=join(root,'account');
 await assertNoManagedContainers([root,account],{list:async()=> 'unrelated-container\nagent-os-unrelated\n'});
 for(const location of [root,account]){
   await assert.rejects(assertNoManagedContainers([root,account],{list:async()=>containerName(randomUUID(),location)+'\n'}),/managed Podman container still exists/);
 }
 await assert.rejects(assertNoManagedContainers([root,account],{list:async()=>{throw Error('Podman unavailable');}}),/Podman unavailable/);
}));

test('managed checkout runs before App Server in the same constrained container and failure prevents model start',async()=>isolated(async root=>{
 const calls=[],sessionId=randomUUID();let fail=true;const bound={assignmentId:randomUUID()};let blocked=0;
 const provider=new LocalProvider({root,image,runPodman:async()=>1,spawnProcess:(_bin,args,options)=>{
   calls.push({args,env:options.env});const entry=args[args.indexOf('--entrypoint')+1];
   if(entry==='node')return spawn(process.execPath,['-e',`process.stdin.resume();process.stdin.on('end',()=>process.exit(${fail?1:0}))`],{stdio:['pipe','ignore','ignore']});
   const mount=args[args.findIndex((a,i)=>args[i-1]==='--volume'&&a.includes(':/codex-state:'))];
   return spawn(process.execPath,[fixture,mount.split(':')[0]],{stdio:['pipe','pipe','pipe']});
 }});
 const checkout={prepare:async()=>({bound,access:{gitAccessToken:'secret-token'},script:'helper',containerScript:'fixed wrapper'}),failed:async()=>{blocked++;}};
 const result=await provider.run({...operation(sessionId),checkout});assert.equal(result.code,'CHECKOUT_PREFLIGHT_FAILED');assert.equal(blocked,1);assert.equal(calls.length,1);
 assert.equal(calls[0].args[calls[0].args.indexOf('--entrypoint')+1],'node');assert.ok(!calls[0].args.includes('--privileged'));assert.ok(!JSON.stringify(calls[0]).includes('secret-token'));
 fail=false;assert.equal((await provider.run({...operation(sessionId,'external sandbox test'),checkout})).status,'completed');assert.equal(calls.length,3);
 assert.ok(calls[2].args.includes('HOME=/codex-state/home'));assert.ok(calls[2].args.includes('--cap-drop=ALL'));assert.ok(calls[2].args.includes('--read-only'));
}));

test('external account tokens travel only over App Server stdio, with one simultaneous refresh and no task auth file',async()=>isolated(async root=>{
 const h=harness(root);let refreshes=0;
 const accountAuth={
  credentials:async()=>({accessToken:'access-before',chatgptAccountId:'fixture-account',refreshToken:'never-send-this'}),
  refresh:async params=>{assert.deepEqual(params,{reason:'unauthorized',previousAccountId:'fixture-account'});refreshes++;await new Promise(r=>setTimeout(r,20));return {accessToken:'access-after',chatgptAccountId:'fixture-account',refreshToken:'never-send-this'};},
 };
 const sessionId=randomUUID();
 const result=await h.provider.run({...operation(sessionId,'external auth test'),accountAuth});
 assert.equal(result.status,'completed');assert.equal(refreshes,1);
 for(const data of [h.calls,h.environments,h.events,result])assert.ok(!JSON.stringify(data).includes('access-before')&&!JSON.stringify(data).includes('access-after')&&!JSON.stringify(data).includes('never-send-this'));
 await assert.rejects(readFile(join(root,sessionId,'codex','auth.json')),/ENOENT/);
 const old=randomUUID(),dir=join(root,old,'codex');await mkdir(dir,{recursive:true,mode:0o700});await writeFile(join(dir,'auth.json'),'legacy', {mode:0o600});
 await assert.rejects(h.provider.run({...operation(old),accountAuth}),/Unexpected session credential/);
 assert.equal(h.calls.length,1);
}));

test('native managed refresh invokes only account/read in a separate account container',async()=>isolated(async root=>{
 const h=harness(root),accountId=randomUUID();
 await h.provider.refreshAccount(accountId);
 assert.equal(h.calls.length,1);assert.ok(h.calls[0].includes('app-server'));
 assert.ok(!h.calls[0].includes('AGENT_OS_MCP_TOKEN'));
 assert.ok(!h.calls[0].some(a=>a.includes('mcp_servers.agent-os')));
 assert.equal(h.events.length,0);
 await assert.rejects(readFile(join(root,accountId,'state.json')),/ENOENT/);
}));
