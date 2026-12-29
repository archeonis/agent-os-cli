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
test('separate Codex and Antigravity profiles overlap, and resume stays bound to original profile',async()=>{
  const root=await mkdtemp(join(tmpdir(),'host-profiles-'));try{
    const {randomUUID}=await import('node:crypto');
    const seen=new Map(),resolves=new Map(),adapters=[];
    for(const runtime of ['codex','antigravity'])for(const profile of ['default','second'])adapters.push({runtime,profile,models:['explicit-model'],adapter:{execute:job=>new Promise(resolve=>{seen.set(job.sessionId,runtime+':'+profile);resolves.set(job.sessionId,resolve);})}});
    const host=new HostAdapter({root,adapters});
    const make=runtime=>({environmentId:'host',sessionId:randomUUID(),kind:'start',allowedModels:[runtime+':explicit-model']});
    const jobs=[make('codex'),make('codex'),make('antigravity'),make('antigravity')];
    const pending=[];
    for(const j of jobs){
      pending.push(host.execute(j,{}));
      for(let i=0;i<100&&!seen.has(j.sessionId);i++)await new Promise(r=>setTimeout(r,5));
      assert.ok(seen.has(j.sessionId));
    }
    assert.equal(new Set(seen.values()).size,4);
    assert.equal(await host.canAcceptOffer(make('codex')),false);
    for(const resolve of resolves.values())resolve({status:'completed'});await Promise.all(pending);
    const second=jobs[1],resumed={...second,kind:'resume'};
    seen.delete(second.sessionId);const execution=host.execute(resumed,{});
    for(let i=0;i<100&&!seen.has(second.sessionId);i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(seen.get(second.sessionId),'codex:second');
    resolves.get(second.sessionId)({status:'completed'});await execution;
  }finally{await rm(root,{recursive:true,force:true});}
});

test('a broker-enabled Codex profile can use multiple slots without allowing the same session twice',async()=>{
 const root=await mkdtemp(join(tmpdir(),'host-broker-'));try{
  const {randomUUID}=await import('node:crypto'),active=new Map();
  const host=new HostAdapter({root,adapters:[{runtime:'codex',models:['explicit-model'],adapter:{parallelSafe:true,execute:job=>new Promise(resolve=>active.set(job.sessionId,resolve))}}]});
  const make=()=>({environmentId:'host',sessionId:randomUUID(),kind:'start',allowedModels:['codex:explicit-model']});
  const jobs=Array.from({length:5},make),runs=[];
  for(const job of jobs){
   assert.equal(await host.canAcceptOffer(job),true);
   runs.push(host.execute(job,{}));
   for(let i=0;i<200&&!active.has(job.sessionId);i++)await new Promise(r=>setTimeout(r,5));
   assert.ok(active.has(job.sessionId));
  }
  assert.equal(active.size,5);
  assert.equal(await host.canAcceptOffer(jobs[0]),false);
  assert.equal((await host.execute(jobs[0],{})).code,'SESSION_BUSY');
  for(const resolve of active.values())resolve({status:'completed'});
  assert.equal((await Promise.all(runs)).every(x=>x.status==='completed'),true);
 }finally{await rm(root,{recursive:true,force:true});}
});
