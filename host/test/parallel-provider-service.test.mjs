import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {ParallelProviderService} from '../../shared/runtime/parallel-provider-service.mjs';
class Socket extends EventTarget{
  constructor(){super();this.readyState=0;this.sent=[];}
  open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
  send(raw){this.sent.push(JSON.parse(raw));}
  receive(frame){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(frame)}));}
  close(){if(this.readyState===3)return;this.readyState=3;this.dispatchEvent(new Event('close'));}
  async expect(predicate){for(let i=0;i<200;i++){const f=this.sent.find(predicate);if(f)return f;await new Promise(r=>setTimeout(r,5));}throw Error('Missing frame');}
}
test('parallel transport enforces server cap, reconnects with all pending operations and ACKs independently',async()=>{
  const root=await mkdtemp(join(tmpdir(),'parallel-wire-')),sockets=[],calls=new Map();
  const service=new ParallelProviderService({url:'wss://example.test',providerId:randomUUID(),token:randomBytes(32).toString('base64url'),environmentId:'host',journalPath:join(root,'journal.json'),websocket:()=>{const s=new Socket();sockets.push(s);return s;},adapter:{models:async()=>['claude:explicit-model'],execute:job=>new Promise(resolve=>calls.set(job.operationId,resolve))},heartbeatMs:99999});
  try{
    await service.init();const c1=service.connectOnce(),s=sockets[0];s.open();assert.equal((await s.expect(f=>f.type==='hello')).protocol,2);
    s.receive({type:'welcome',protocol:2,maxConcurrency:2});
    const newJob=()=>({operationId:randomUUID(),sessionId:randomUUID(),kind:'start',environmentId:'host',allowedModels:['claude:explicit-model']});
    const a=newJob(),b=newJob(),c=newJob();
    async function launch(job){s.receive({type:'offer',...job,type:'offer'});await s.expect(f=>f.type==='claim'&&f.operationId===job.operationId);s.receive({type:'execute',job});for(let i=0;i<200&&!calls.has(job.operationId);i++)await new Promise(r=>setTimeout(r,5));assert.ok(calls.has(job.operationId));}
    await s.expect(f=>f.type==='ready');await launch(a);await launch(b);
    s.receive({type:'offer',...c,type:'offer'});await new Promise(r=>setTimeout(r,20));assert.ok(!s.sent.some(f=>f.type==='claim'&&f.operationId===c.operationId));
    s.close();await c1;
    const c2=service.connectOnce(),again=sockets[1];again.open();const hello=await again.expect(f=>f.type==='hello');
    assert.deepEqual(new Set(hello.pendingOperationIds),new Set([a.operationId,b.operationId]));
    again.receive({type:'welcome',protocol:2,maxConcurrency:1});calls.get(b.operationId)({status:'completed'});
    await again.expect(f=>f.type==='receipt'&&f.operationId===b.operationId);
    again.receive({type:'receipt_ack',operationId:b.operationId});calls.get(a.operationId)({status:'completed'});
    await again.expect(f=>f.type==='receipt'&&f.operationId===a.operationId);
    again.receive({type:'receipt_ack',operationId:a.operationId});
    for(let i=0;i<200&&service.operations.pendingIds.length;i++)await new Promise(r=>setTimeout(r,5));
    assert.deepEqual(service.operations.pendingIds,[]);assert.equal(calls.size,2);
    service.stop();await c2;
  }finally{service.stop();await rm(root,{recursive:true,force:true});}
});
test('maintenance drains in-flight claim and blocks later offers including an asynchronous offer check',async()=>{
  const root=await mkdtemp(join(tmpdir(),'parallel-drain-'));let releaseCheck;
  const service=new ParallelProviderService({url:'wss://example.test',providerId:randomUUID(),token:randomBytes(32).toString('base64url'),environmentId:'host',journalPath:join(root,'journal.json'),adapter:{canAcceptOffer:()=>new Promise(r=>{releaseCheck=r;}),models:async()=>[]}});
  const sent=[];service.send=m=>sent.push(m);service.authenticated=true;
  try{
    await service.init();
    const offer={type:'offer',operationId:randomUUID(),sessionId:randomUUID()};
    const checking=service.message(JSON.stringify(offer));service.setDraining(true);releaseCheck(true);await checking;
    assert.equal(sent.some(m=>m.type==='claim'),false);assert.equal(service.drained,true);
    service.setDraining(false);
    const second=service.message(JSON.stringify(offer));releaseCheck(true);await second;
    service.setDraining(true);assert.equal(service.drained,false);
    await service.message(JSON.stringify({type:'claim_rejected',operationId:offer.operationId}));
    assert.equal(service.drained,true);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('host reports installed CLI version and bounded diagnostic snapshots without raw output',async()=>{
  const root=await mkdtemp(join(tmpdir(),'parallel-diagnostics-')),sockets=[];
  const service=new ParallelProviderService({url:'wss://example.test',providerId:randomUUID(),token:randomBytes(32).toString('base64url'),environmentId:'host',cliVersion:'0.8.2',journalPath:join(root,'journal.json'),websocket:()=>{const s=new Socket();sockets.push(s);return s;},adapter:{models:async()=>['claude:explicit-model'],canAcceptOffer:async()=>false},heartbeatMs:99999});
  try{
    await service.init();const connected=service.connectOnce(),s=sockets[0];s.open();
    const hello=await s.expect(f=>f.type==='hello');
    assert.equal(hello.diagnostics.cliVersion,'0.8.2');
    assert.equal(hello.diagnostics.logs[0].code,'DAEMON_STARTED');
    s.receive({type:'welcome',protocol:2,maxConcurrency:2});
    await s.expect(f=>f.type==='ready');
    const operationId=randomUUID();
    await service.message(JSON.stringify({type:'offer',operationId,sessionId:randomUUID(),secret:'not-forwarded'}));
    service.ping();
    const snapshot=s.sent.at(-1).diagnostics;
    assert.equal(snapshot.logs.at(-1).code,'OFFER_RUNTIME_BUSY');
    assert.equal(snapshot.logs.at(-1).operationId,operationId);
    assert.doesNotMatch(JSON.stringify(snapshot),/not-forwarded/);
    service.ping();assert.ok(s.sent.at(-1).diagnostics,'Unacknowledged snapshots must be retried');
    await service.message(JSON.stringify({type:'pong',diagnosticsReceived:true}));
    service.ping();assert.deepEqual(s.sent.at(-1),{type:'ping'});
    for(let i=0;i<100;i++)service.log('CLAIM_SENT',randomUUID(),'ARBITRARY_SECRET');
    assert.equal(service.diagnostics().logs.length,64);
    assert.doesNotMatch(JSON.stringify(service.diagnostics()),/ARBITRARY_SECRET/);
    service.stop();await connected;
  }finally{service.stop();await rm(root,{force:true,recursive:true});}
});
