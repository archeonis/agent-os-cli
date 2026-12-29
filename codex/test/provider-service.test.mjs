import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,randomBytes} from 'node:crypto';
import {ProviderService} from '../runtime/provider-service.mjs';
import {CodexAccount} from '../runtime/codex-account.mjs';
class Socket extends EventTarget{
  constructor(){super();this.readyState=0;this.sent=[];this.waiters=[];}
  open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
  send(raw){const f=JSON.parse(raw);this.sent.push(f);for(const w of this.waiters.splice(0))w();}
  receive(frame){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(frame)}));}
  close(){if(this.readyState===3)return;this.readyState=3;this.dispatchEvent(new Event('close'));}
  async expect(type){for(let i=0;i<200;i++){const f=this.sent.find(f=>f.type===type);if(f)return f;await new Promise(r=>setTimeout(r,5));}throw Error('Missing frame '+type);}
}
const secret=()=>randomBytes(32).toString('base64url');
async function isolated(fn){const root=await mkdtemp(join(tmpdir(),'provider-service-test-'));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}}
test('provider initiates connection; server offers a job without polling; reconnect replays receipt not operation',async()=>isolated(async root=>{
  const sockets=[],calls=[],providerId=randomUUID(),token=secret(),operationId=randomUUID(),sessionId=randomUUID();
  let resolveExecution;
  const adapter={execute:async(job,{emit})=>{calls.push(job);emit({eventId:'a'.repeat(64),sessionId,kind:'runtime.turn.started',threadId:'private-id',payload:{}});return new Promise(r=>resolveExecution=r);}};
  const service=new ProviderService({url:'wss://example.test/provider',providerId,token,environmentId:'test',adapter,journalPath:join(root,'journal.json'),websocket:()=>{const s=new Socket();sockets.push(s);return s;},heartbeatMs:99999});
  await service.init();const connection=service.connectOnce(),first=sockets[0];first.open();
  assert.equal((await first.expect('hello')).token,token);
  first.receive({type:'welcome'});await first.expect('ready');
  first.receive({type:'offer',operationId});assert.equal((await first.expect('claim')).operationId,operationId);
  first.receive({type:'execute',job:{operationId,sessionId,kind:'start',environmentId:'test',prompt:'work'}});
  const event=await first.expect('event');assert.equal(event.event.threadId,undefined);
  first.close();await connection;
  assert.equal(JSON.parse(await readFile(join(root,'journal.json'),'utf8')).phase,'executing');
  const secondConnection=service.connectOnce(),second=sockets[1];second.open();
  assert.equal((await second.expect('hello')).pendingOperationId,operationId);
  second.receive({type:'welcome'});resolveExecution({status:'completed'});
  assert.deepEqual((await second.expect('receipt')).result,{status:'completed'});
  second.receive({type:'receipt_ack',operationId});await second.expect('ready');
  assert.equal(calls.length,1);await assert.rejects(readFile(join(root,'journal.json')),/ENOENT/);
  service.stop();await secondConnection;
}));
test('provider restart after an unknown execution emits uncertain receipt without relaunch',async()=>isolated(async root=>{
  const operationId=randomUUID();const journalPath=join(root,'journal.json');
  await writeFile(journalPath,JSON.stringify({operationId,phase:'executing'}),{mode:0o600});
  let calls=0;const socket=new Socket(),service=new ProviderService({url:'wss://example.test',providerId:randomUUID(),token:secret(),environmentId:'test',adapter:{execute:async()=>{calls++;}},journalPath,websocket:()=>socket});
  await service.init();const p=service.connectOnce();socket.open();await socket.expect('hello');socket.receive({type:'welcome'});
  assert.deepEqual((await socket.expect('receipt')).result,{status:'uncertain',code:'PROVIDER_RESTARTED'});
  assert.equal(calls,0);service.stop();await p;
}));
const auth=refresh=>JSON.stringify({auth_mode:'chatgpt',tokens:{account_id:'synthetic-account',access_token:'synthetic-access',refresh_token:refresh}});
test('one local managed login stages credentials serially and retains refreshed managed file only after safe shutdown',async()=>isolated(async root=>{
  const providerId=randomUUID(),a=new CodexAccount({root,providerId,createProvider:({root})=>({login:async id=>{const dir=join(root,id,'codex');await mkdir(dir,{recursive:true,mode:0o700});await writeFile(join(dir,'auth.json'),auth('fake-original'),{mode:0o600});}})});
  await a.login();assert.equal(await a.available(),true);
  const sessionId=randomUUID(),release=await a.stage(sessionId),file=join(root,sessionId,'codex','auth.json');
  assert.equal(await a.available(),false);
  assert.equal(await readFile(file,'utf8'),auth('fake-original'));
  await assert.rejects(a.stage(randomUUID()),/busy/);
  await writeFile(file,auth('fake-refreshed'),{mode:0o600});
  await release({safe:true});
  assert.equal(await readFile(a.accountPath,'utf8'),auth('fake-refreshed'));
  await assert.rejects(readFile(file),/ENOENT/);
  const second=await a.stage(randomUUID());await assert.rejects(second({safe:false}),/uncertain/);
  assert.equal(await a.available(),false);await assert.rejects(a.stage(randomUUID()),/recovery/);
}));
test('adapter receives automatic MCP credentials without passing control token or source secret in command arguments',async()=>{
 const {CodexAdapter}=await import('../runtime/codex-adapter.mjs');
 const job={operationId:randomUUID(),sessionId:randomUUID(),kind:'start',environmentId:'test',prompt:'accept delegation',mcp:{url:'https://agent-os.example.test/mcp',token:'rp1_'+'A'.repeat(118)}};
 let executed,release;
 const adapter=new CodexAdapter({root:'/tmp/unused',environmentId:'test',image:'test/image',prepare:async request=>({authorized:true,mcp:request.mcp,release:async r=>{release=r;}}),createProvider:()=>({run:async args=>{executed=args;return {status:'completed'};}})});
 assert.deepEqual(await adapter.execute(job,{emit:()=>{}}),{status:'completed'});
 assert.deepEqual(executed.mcp,job.mcp);
 assert.equal(JSON.stringify(executed.input).includes(job.mcp.token),false);
 assert.deepEqual(release,{safe:true});
});

test('explicit login automatically recovers a legacy or interrupted account marker, but not a live container or owner',async()=>isolated(async root=>{
 const providerId=randomUUID(),checks=[];
 let fail=true,containerExists=false;
 const account=new CodexAccount({
   root,providerId,
   checkRecovery:async roots=>{checks.push(roots);if(containerExists)throw Error('A managed Podman container still exists');},
   createProvider:({root})=>({login:async id=>{
     if(fail)throw Error('simulated login interruption');
     const dir=join(root,id,'codex');
     await mkdir(dir,{recursive:true,mode:0o700});
     await writeFile(join(dir,'auth.json'),auth('new-login'),{mode:0o600});
   }}),
 });
 await mkdir(account.lock,{mode:0o700}); // old version's empty lock directory
 assert.equal(await account.available(),false);
 containerExists=true;
 await assert.rejects(account.login(),/managed Podman container still exists/);
 assert.equal(await account.available(),false);
 containerExists=false;
 await assert.rejects(account.login(),/interruption/);
 assert.equal(await account.available(),false);
 fail=false;
 await account.login();
 assert.equal(await account.available(),true);
 assert.equal(checks.length,3);
 assert.deepEqual(checks[0],[root,join(root,'account')]);
 const release=await account.stage(randomUUID());
 await assert.rejects(account.login(),/busy/);
 await assert.rejects(release({safe:false}),/uncertain/);
 await account.login();
 assert.equal(await account.available(),true);
 assert.equal(checks.length,4);
}));

test('kernel lock is automatically released after a separate process is killed, but file is never removed',async()=>isolated(async root=>{
 const {spawn}=await import('node:child_process');
 const {acquireHostLock}=await import('../runtime/host-lock.mjs');
 const {once}=await import('node:events');
 const lock=join(root,'account.guard');
 const module=new URL('../runtime/host-lock.mjs',import.meta.url).href;
 const child=spawn(process.execPath,['--input-type=module','-e',
  'const {acquireHostLock}=await import(process.argv[1]);await acquireHostLock(process.argv[2],"busy");console.log("locked");setInterval(()=>{},1000);',module,lock],
  {stdio:['ignore','pipe','inherit']});
 try{
   const [data]=await once(child.stdout,'data');
   assert.match(String(data),/locked/);
   await assert.rejects(acquireHostLock(lock,'busy'),/busy/);
   const exit=once(child,'exit');child.kill('SIGKILL');await exit;
   const release=await acquireHostLock(lock,'busy');
   await release();
   assert.equal(await readFile(lock,'utf8'),'');
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}
}));

test('parallel Codex borrowers share access snapshots, serialize one native refresh, and retain sole refresh token',async()=>isolated(async root=>{
 const providerId=randomUUID();let refreshes=0;
 const managed=(access,refresh,account='synthetic-account')=>JSON.stringify({auth_mode:'chatgpt',tokens:{account_id:account,access_token:access,refresh_token:refresh}});
 const account=new CodexAccount({root,providerId,createProvider:({root})=>({
   login:async id=>{const dir=join(root,id,'codex');await mkdir(dir,{recursive:true,mode:0o700});await writeFile(join(dir,'auth.json'),managed('access-1','refresh-1'),{mode:0o600});},
   refreshAccount:async id=>{assert.equal(id,providerId);refreshes++;await new Promise(r=>setTimeout(r,20));await writeFile(join(root,id,'codex','auth.json'),managed('access-2','refresh-2'),{mode:0o600});},
 })});
 await account.login();
 const [a,b]=await Promise.all([account.borrow(),account.borrow()]);
 assert.equal(await account.availableParallel(),true);
 assert.equal(await account.available(),false);
 await assert.rejects(account.login(),/busy/);
 await assert.rejects(account.stage(randomUUID()),/busy/);
 for(const lease of [a,b])assert.deepEqual(await lease.accountAuth.credentials(),{accessToken:'access-1',chatgptAccountId:'synthetic-account',chatgptPlanType:null});
 await assert.rejects(a.accountAuth.refresh({reason:'unauthorized',previousAccountId:'different-workspace'}),/Invalid/);
 const params={reason:'unauthorized',previousAccountId:'synthetic-account'};
 const results=await Promise.all([a.accountAuth.refresh(params),b.accountAuth.refresh(params)]);
 assert.equal(refreshes,1);
 for(const result of results)assert.deepEqual(result,{accessToken:'access-2',chatgptAccountId:'synthetic-account',chatgptPlanType:null});
 assert.equal(await readFile(account.accountPath,'utf8'),managed('access-2','refresh-2'));
 await assert.rejects(readFile(account.lock),/ENOENT/);
 await a.release();await a.release();
 await assert.rejects(a.accountAuth.credentials(),/released/);
 await assert.rejects(account.login(),/busy/);
 await b.release();
 assert.equal(await account.available(),true);
}));

test('interrupted native refresh fences every borrower and requires explicit local recovery',async()=>isolated(async root=>{
 const providerId=randomUUID();let refreshes=0;
 const account=new CodexAccount({root,providerId,checkRecovery:async()=>{},createProvider:({root})=>({
   login:async id=>{const dir=join(root,id,'codex');await mkdir(dir,{recursive:true,mode:0o700});await writeFile(join(dir,'auth.json'),auth('fake-login'),{mode:0o600});},
   refreshAccount:async()=>{refreshes++;throw Error('interrupted');},
 })});
 await account.login();
 const a=await account.borrow(),b=await account.borrow();
 await assert.rejects(a.accountAuth.refresh({reason:'unauthorized'}),/interrupted/);
 await assert.rejects(b.accountAuth.refresh({reason:'unauthorized'}),/recovery/);
 assert.equal(refreshes,1);assert.equal(await account.availableParallel(),false);
 await a.release();await b.release();assert.equal(await account.available(),false);
 await assert.rejects(account.borrow(),/recovery/);
 await account.login();assert.equal(await account.availableParallel(),true);
}));

test('a successful native RPC without a fresh bound access token is not accepted as refresh evidence',async()=>isolated(async root=>{
 const providerId=randomUUID();
 const account=new CodexAccount({root,providerId,createProvider:({root})=>({
   login:async id=>{const dir=join(root,id,'codex');await mkdir(dir,{recursive:true,mode:0o700});await writeFile(join(dir,'auth.json'),auth('fake-login'),{mode:0o600});},
   refreshAccount:async()=>{},
 })});
 await account.login();const lease=await account.borrow();
 await assert.rejects(lease.accountAuth.refresh({reason:'unauthorized'}),/unconfirmed/);
 await lease.release();assert.equal(await account.availableParallel(),false);
}));
