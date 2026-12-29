import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostAdapter,validateModel} from '../runtime/host-models.mjs';
import {hostCommand} from '../runtime/host-cli.mjs';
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
test('one host service on both platforms; runtime-qualified CLI routes remain compatible',()=>{
  assert.equal(hostCommand(['connect',sessionId,'wss://test'],false),true);assert.equal(hostCommand(['connect','codex',sessionId],false),false);
  assert.equal(serviceSpec('host',undefined,{platform:'linux'}).unit,'agent-os-host-provider.service');
  assert.equal(serviceSpec('host',undefined,{platform:'darwin'}).label,'dev.archeonis.agent-os.host');
});
