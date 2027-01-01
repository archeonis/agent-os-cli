import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {checkoutOperation,handoffContext} from '../codex/runtime/delegated-checkout.mjs';
const id=randomUUID,repo='archeonis/test',branch='task/checkout';
const sessionId=id(),assignmentId=id(),planId=id(),taskId=id(),lease=id(),bootstrapToken='a'.repeat(64);
const context={delegationId:assignmentId,sessionId,bootstrapToken,planId,taskId,repository:repo,branch,title:'Task',instructions:'Work'};
const job={kind:'start',environmentId:'host',assignmentId,sessionId,prompt:'Legacy startup\n'+JSON.stringify(context)};
const binding={delegationId:assignmentId,planId,taskId,actor:sessionId,assignmentId:lease,gitRepository:repo,gitBranch:branch};
const canonicalBinding={delegationId:assignmentId,goalId:planId,objectiveId:taskId,actor:sessionId,assignmentId:lease,gitRepository:repo,gitBranch:branch};
const access={...binding,url:`https://agent-os.archeonis.dev/api/agent-os/git/task/${planId}/${taskId}.git`,transportVersion:2,mergeTarget:'main',gitAccessToken:'synthetic',expiresAt:Date.now()+60000};
const skill={files:[{path:'scripts/git-proxy-setup.mjs',content:'#!/usr/bin/env node\n// simulated helper'}]};
function fixture(overrides={}){const calls=[];return {calls,call:async(name,args)=>{calls.push({name,args});return {...{accept_delegated_objective:canonicalBinding,get_git_proxy_access:access,get_agent_os_skill:skill,get_skill_reference:{content:skill.files[0].content},get_objective_delegation:{status:'accepted',leaseLive:true,sessionId,goalId:planId,objectiveId:taskId}},...overrides}[name];}};}
test('provider consumes the exact handoff before checkout, removes bootstrap secret from model prompt',async()=>{
  const {call,calls}=fixture();const op=checkoutOperation(job,undefined,{call});
  assert.ok(!op.prompt.includes(bootstrapToken));assert.ok(op.prompt.includes('Do not accept or claim'));
  const p=await op.prepare();assert.equal(p.renew,false);assert.deepEqual(p.bound,binding);
  assert.deepEqual(calls.map(c=>c.name),['accept_delegated_objective','get_git_proxy_access','get_skill_reference']);
  assert.deepEqual(calls[1].args,{planId,taskId,actor:sessionId,assignmentId:lease});
  assert.throws(()=>handoffContext({...job,assignmentId:id()}),/binding/);
});
test('resume refreshes capability without accepting again, revoked assignment gets no Git grant',async()=>{
  const f=fixture();const op=checkoutOperation({...job,kind:'resume',prompt:'Continue'},undefined,f);
  assert.equal((await op.prepare(binding)).renew,true);
  assert.deepEqual(f.calls.map(c=>c.name),['get_objective_delegation','get_git_proxy_access','get_skill_reference']);
  const revoked=fixture({get_objective_delegation:{status:'accepted',leaseLive:false}});
  assert.equal(await checkoutOperation({...job,kind:'resume'},undefined,revoked).prepare(binding),null);
  assert.deepEqual(revoked.calls.map(c=>c.name),['get_objective_delegation']);
});
test('mismatched capability fails closed and records visible blocker',async()=>{
  const f=fixture({get_git_proxy_access:{...access,gitBranch:'main'}});
  await assert.rejects(checkoutOperation(job,undefined,f).prepare(),/Mismatched Git capability/);
  assert.deepEqual(f.calls.map(c=>c.name),['accept_delegated_objective','get_git_proxy_access','set_objective_status']);
  assert.deepEqual(f.calls[2].args,{goalId:planId,objectiveId:taskId,actor:sessionId,assignmentId:lease,status:'blocked',note:'Provider checkout preflight failed before the agent turn; inspect the provider setup and retry the delegation.'});
});

test('legacy catalog fallback reads the original Git helper only if the registry is missing',async()=>{
  const f=fixture({get_skill_reference:undefined});
  const result=await checkoutOperation(job,undefined,f).prepare();
  assert.equal(result.script,skill.files[0].content);
  assert.deepEqual(f.calls.map(c=>c.name),['accept_delegated_objective','get_git_proxy_access','get_skill_reference','get_agent_os_skill']);
});

test('canonical startup envelope preserves durable binding and emits canonical prompt',async()=>{
  const {planId:goalId,taskId:objectiveId,...rest}=context;
  const f=fixture();
  const op=checkoutOperation({...job,bootstrap:{...rest,goalId,objectiveId}},undefined,f);
  assert.deepEqual((await op.prepare()).bound,binding);
  const prompt=JSON.parse(op.prompt.split('\n').at(-1));
  assert.equal(prompt.goalId,planId);assert.equal(prompt.objectiveId,taskId);
  assert.equal('planId' in prompt,false);assert.equal('taskId' in prompt,false);
  assert.throws(()=>handoffContext({...job,bootstrap:{...context,goalId:id()}}),/binding/);
});
test('canonical acceptance and resume mismatches reject before granting Git access',async()=>{
  for(const field of ['goalId','objectiveId']){
    const f=fixture({accept_delegated_objective:{...canonicalBinding,[field]:id()}});
    await assert.rejects(checkoutOperation(job,undefined,f).prepare(),/Mismatched accepted assignment/);
    assert.deepEqual(f.calls.map(x=>x.name),['accept_delegated_objective']);
    const resume=fixture({get_objective_delegation:{status:'accepted',leaseLive:true,sessionId,goalId:planId,objectiveId:taskId,[field]:id()}});
    await assert.rejects(checkoutOperation({...job,kind:'resume'},undefined,resume).prepare(binding),/Mismatched resumed assignment/);
    assert.deepEqual(resume.calls.map(x=>x.name),['get_objective_delegation']);
  }
});
