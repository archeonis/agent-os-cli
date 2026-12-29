import test from 'node:test';
import assert from 'node:assert/strict';
import {telemetryNormalizer} from '../../shared/runtime/telemetry.mjs';
import {OperationJournal} from '../../shared/runtime/operation-journal.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
const usage=(total,last=total)=>({method:'thread/tokenUsage/updated',params:{threadId:'t',turnId:'u',tokenUsage:{total,last}}});
test('Codex cumulative snapshots yield additive deltas across resumed operations',()=>{
 const f=telemetryNormalizer({sessionId:'s',executionId:'e',model:'gpt-test'});
 assert.equal(f(usage({inputTokens:100,outputTokens:10,totalTokens:110})).payload.totalTokens,110);
 assert.equal(f(usage({inputTokens:100,outputTokens:10,totalTokens:110})),null);
 assert.equal(f(usage({inputTokens:200,outputTokens:20,totalTokens:220})).payload.totalTokens,110);
 const next=telemetryNormalizer({sessionId:'s',executionId:'f',resumed:true,previousUsage:f.usageSnapshot()});
 assert.equal(next(usage({inputTokens:200,outputTokens:20,totalTokens:220})),null);
 assert.equal(next(usage({inputTokens:250,outputTokens:25,totalTokens:275})).payload.totalTokens,55);
});
test('Claude operation totals do not carry across resumed calls',()=>{
 const f=telemetryNormalizer({sessionId:'s',executionId:'e',runtime:'claude',resumed:true});
 assert.equal(f(usage({inputTokens:100,outputTokens:10,totalTokens:110,cacheWriteInputTokens:25})).payload.cacheWriteInputTokens,25);
 assert.equal(f(usage({inputTokens:100,outputTokens:10,totalTokens:110})),null);
});
test('telemetry outbox survives restart; receipt ack cannot delete unacknowledged events',async()=>{
 const root=await mkdtemp(join(tmpdir(),'telemetry-outbox-'));
 try{
  const j=new OperationJournal(root);await j.init();const op=randomUUID();
  await j.begin(op,randomUUID());await j.appendEvent(op,{eventId:'a',payload:{totalTokens:2}});
  await j.complete(op,{status:'completed'});
  const next=new OperationJournal(root);await next.init();
  assert.equal(next.records.get(op).events[0].eventId,'a');
  assert.equal(await next.acknowledge(op),false);
  await next.acknowledgeEvent(op,'a');assert.equal(await next.acknowledge(op),true);
 }finally{await rm(root,{recursive:true,force:true});}
});
