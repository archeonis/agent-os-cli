import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {OperationJournal} from '../../shared/runtime/operation-journal.mjs';
async function isolated(fn){const root=await mkdtemp(join(tmpdir(),'operation-journal-'));try{await fn(root);}finally{await rm(root,{force:true,recursive:true});}}
test('independent operations, out-of-order receipts and ACKs survive a process restart',()=>isolated(async root=>{
  const a=randomUUID(),b=randomUUID(),c=randomUUID(),sa=randomUUID(),sb=randomUUID();
  const j=new OperationJournal(root);await j.init();
  await j.begin(a,sa);await j.begin(b,sb);
  await assert.rejects(j.begin(c,sa),/Duplicate/);
  await j.complete(b,{status:'completed'});
  assert.equal(await j.acknowledge(a),false);
  const restarted=new OperationJournal(root);await restarted.init();
  assert.deepEqual(new Set(restarted.pendingIds),new Set([a,b]));
  assert.deepEqual(restarted.receipts.find(r=>r.operationId===a).receipt,{status:'uncertain',code:'PROVIDER_RESTARTED'});
  assert.deepEqual(restarted.receipts.find(r=>r.operationId===b).receipt,{status:'completed'});
  assert.equal(await restarted.acknowledge(b),true);
  const later=new OperationJournal(root);await later.init();
  assert.deepEqual(later.pendingIds,[a]);
  assert.equal(await later.acknowledge(a),true);
}));
test('concurrent attempts cannot begin the same session twice',()=>isolated(async root=>{
  const j=new OperationJournal(root);await j.init();const sessionId=randomUUID();
  const results=await Promise.allSettled([j.begin(randomUUID(),sessionId),j.begin(randomUUID(),sessionId)]);
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
  assert.equal(j.pendingIds.length,1);
}));
