import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {LocalProvider,podmanArgs} from '../runtime/local-provider.mjs';
import {ClaudeAdapter} from '../runtime/claude-adapter.mjs';
const fixture=fileURLToPath(new URL('../runtime/fixtures/fake-claude.mjs',import.meta.url));
const subscriptionToken='sk-ant-oat01-'+'x'.repeat(50),mcp={url:'https://agent-os.archeonis.dev/mcp',token:'rp1_'+'m'.repeat(118)};
const image='localhost/claude:2.1.352';
async function isolated(fn){const root=await mkdtemp(join(tmpdir(),'agentos-claude-'));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}}
function harness(root){
  const calls=[],events=[],envs=[];
  const provider=new LocalProvider({root,image,runtime:'claude',runtimeVersion:'claude-2.1.352',subscriptionToken,knownMcpTools:['agent-os/get_goal'],runPodman:async()=>1,onEvent:async event=>events.push(event),spawnProcess:(_bin,args,options)=>{
    calls.push(args);envs.push(options.env);
    const mount=args.find(a=>a.includes(':/claude-state:')).split(':')[0];
    const command=args.slice(args.indexOf('--entrypoint')+3);
    return spawn(process.execPath,[fixture,mount,...command],{stdio:['pipe','pipe','pipe']});
  }});return {provider,calls,events,envs};
}
const operation=(sessionId,kind='start',text='work')=>({sessionId,operationId:randomUUID(),input:[{type:'text',text}],kind,mcp});
test('Claude subscription and MCP secrets are passed by environment, not argv, and session resumes',()=>isolated(async root=>{
  const sessionId=randomUUID(),h=harness(root),first=operation(sessionId);
  const a=await h.provider.run(first);
  await writeFile(join(root,sessionId,'workspace','work.txt'),'preserved');
  const h2=harness(root),b=await h2.provider.run(operation(sessionId,'resume'));
  assert.equal(a.threadId,b.threadId);assert.equal(b.generation,2);
  assert.equal(await readFile(join(root,sessionId,'workspace','work.txt'),'utf8'),'preserved');
  assert.equal((await h2.provider.run(first)).replayed,true);assert.equal(h2.calls.length,1);
  assert.ok(h.calls[0].includes('--session-id'));assert.ok(h2.calls[0].includes('--resume'));
  const args=JSON.stringify(h.calls);
  assert.ok(!args.includes(subscriptionToken)&&!args.includes(mcp.token));
  assert.ok(args.includes('AGENT_OS_MCP_TOKEN')&&args.includes('CLAUDE_CODE_OAUTH_TOKEN'));
  assert.equal(h.envs[0].CLAUDE_CODE_OAUTH_TOKEN,subscriptionToken);
  assert.equal(h.envs[0].ANTHROPIC_API_KEY,undefined);
  assert.ok(h.events.some(e=>e.kind==='runtime.command.completed'&&e.payload.summary==='npm test'));
  assert.ok(h.events.some(e=>e.kind==='runtime.tool.completed'&&e.payload.summary==='agent-os/get_goal'));
  assert.ok(h.events.some(e=>e.kind==='runtime.usage.updated'&&e.payload.outputTokens===7));
  assert.ok(!JSON.stringify(h.events).includes('PRIVATE'));
}));
test('missing MCP, dropped terminal result and missing Claude session all fence against replay',()=>isolated(async root=>{
  for(const prompt of ['missing-mcp','disconnect']){
    const h=harness(root),sessionId=randomUUID();await assert.rejects(h.provider.run(operation(sessionId,'start',prompt)));
    assert.equal((await h.provider.status(sessionId)).phase,'uncertain');
    await assert.rejects(h.provider.run(operation(sessionId,'resume')),/recovery required/);
  }
  const h=harness(root),sessionId=randomUUID();await h.provider.run(operation(sessionId));
  await rm(join(root,sessionId,'claude','thread'));
  await assert.rejects(h.provider.run(operation(sessionId,'resume')));
  assert.equal((await h.provider.status(sessionId)).phase,'uncertain');
}));
test('resume cannot create a new conversation and another start cannot reset an existing one',()=>isolated(async root=>{
  const h=harness(root),sessionId=randomUUID();
  await assert.rejects(h.provider.run(operation(sessionId,'resume')),/lifecycle mismatch/);
  await h.provider.run(operation(sessionId));
  await assert.rejects(h.provider.run(operation(sessionId,'start')),/lifecycle mismatch/);
  assert.equal(h.calls.length,1);
}));
test('Claude container inherits isolation and has no API-key passthrough',()=>{
  const args=podmanArgs({name:'test-123',workspace:'/tmp/work',codexHome:'/tmp/state',image,uid:1000,gid:1000,runtime:'claude',agentOsMcp:true},[]);
  assert.ok(args.includes('--read-only'));assert.ok(args.includes('--cap-drop=ALL'));assert.ok(args.includes('--network=private'));
  assert.ok(!args.includes('ANTHROPIC_API_KEY'));assert.ok(!args.includes('--privileged'));assert.ok(args.includes('claude'));
});
test('adapter rejects wrong MCP grant and unsupported stop without launching',async()=>{
  let launches=0;const adapter=new ClaudeAdapter({environmentId:'claude-code',trustedMcpUrl:mcp.url,createProvider:()=>{launches++;}});
  const job={environmentId:'claude-code',kind:'start',mcp:{...mcp,url:'https://wrong.example/mcp'}};
  assert.equal((await adapter.execute(job,{})).code,'BOOTSTRAP_NOT_AUTHORIZED');
  assert.equal((await adapter.execute({...job,kind:'stop'},{})).code,'STOP_REQUIRES_SAFE_BOUNDARY');
  assert.equal(launches,0);
});
