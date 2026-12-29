import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostAdapter,validateModel} from '../runtime/host-models.mjs';

import {serviceSpec} from '../../shared/runtime/service-manager.mjs';
const sessionId='00000000-0000-4000-8000-000000000001';
test('only an explicitly permitted model is selected; exact route survives restart and denial never falls back',async()=>{
  const root=await mkdtemp(join(tmpdir(),'host-models-'));try{
    const seen=[],make=()=>new HostAdapter({root,adapters:[{runtime:'codex',models:['gpt-6.3-astra','gpt-5.4'],adapter:{execute:async job=>{seen.push(job);return {status:'completed'};}}},{runtime:'claude',models:['claude-sonnet-4-6'],adapter:{execute:async job=>{seen.push(job);return {status:'completed'};}}}]});
    const job={environmentId:'host',sessionId,kind:'start',allowedModels:['codex:gpt-5.4','claude:claude-sonnet-4-6']};
    assert.equal((await make().execute(job,{})).status,'completed');assert.equal(seen[0].model,'gpt-5.4');
    assert.equal((await make().execute({...job,kind:'resume',allowedModels:['claude:claude-sonnet-4-6']},{})).code,'MODEL_NOT_ALLOWED');assert.equal(seen.length,1);
    assert.equal((await make().execute({...job,kind:'resume',goal:{action:'resume-existing'}},{})).status,'completed');assert.equal(seen[1].model,'gpt-5.4');assert.deepEqual(seen[1].goal,{action:'resume-existing'});
    assert.throws(()=>validateModel('codex','auto'));
  }finally{await rm(root,{recursive:true,force:true});}
});
test('one host service on both platforms',()=>{
  assert.equal(serviceSpec('host',undefined,{platform:'linux'}).unit,'agent-os-host-provider.service');
  assert.equal(serviceSpec('host',undefined,{platform:'darwin'}).label,'dev.archeonis.agent-os.host');
});
test('host excludes duplicate sessions and shared mutable Codex/Antigravity auth consumers, while separate Claude sessions overlap',async()=>{
  const root=await mkdtemp(join(tmpdir(),'host-parallel-'));try {
    const {randomUUID}=await import('node:crypto');
    const active=new Map(),resolvers=new Map();
    const adapter=new HostAdapter({root,adapters:['codex','claude','antigravity'].map(runtime=>({
      runtime,models:['explicit-model'],adapter:{execute:job=>new Promise(resolve=>{
        active.set(job.sessionId,runtime);resolvers.set(job.sessionId,resolve);
      })}
    }))});
    const job=runtime=>({environmentId:'host',sessionId:randomUUID(),kind:'start',allowedModels:[runtime+':explicit-model']});
    const c=job('codex'),a=job('antigravity'),l1=job('claude'),l2=job('claude');
    const first=[c,a,l1,l2].map(j=>adapter.execute(j,{}));
    for(let i=0;i<100&&active.size<4;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(active.size,4);
    assert.equal((await adapter.execute(c,{})).code,'SESSION_BUSY');
    assert.equal((await adapter.execute(job('codex'),{})).code,'RUNTIME_UNAVAILABLE');
    assert.equal((await adapter.execute(job('antigravity'),{})).code,'RUNTIME_UNAVAILABLE');
    for(const resolve of resolvers.values())resolve({status:'completed'});
    assert.deepEqual((await Promise.all(first)).map(r=>r.status),Array(4).fill('completed'));
  } finally {await rm(root,{recursive:true,force:true});}
});
