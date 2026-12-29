import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {disconnectHost,refreshDaemon,watchMaintenance,drainHost} from '../runtime/host-maintenance.mjs';
const noLock=async()=>async()=>{};
async function sandbox(fn){const home=await mkdtemp(join(tmpdir(),'agent-os-maintenance-'));try{await fn(home);}finally{await rm(home,{recursive:true,force:true});}}
test('disconnect archives secrets and sessions and is repeatable',()=>sandbox(async home=>{
  const config=join(home,'config'),root=join(home,'state');await mkdir(config);await mkdir(root);
  await writeFile(join(config,'provider-token'),'private');await writeFile(join(root,'session'),'history');
  const calls=[],service=action=>{calls.push(action);return false;};
  const backup=await disconnectHost({config,root,settings:{runtimes:{}},service,lock:noLock});
  assert.equal(await readFile(join(backup,'config','provider-token'),'utf8'),'private');
  assert.equal(await readFile(join(backup,'state','session'),'utf8'),'history');
  assert.equal((await stat(backup)).mode&0o777,0o700);
  assert.deepEqual(calls,['is-active','stop']);
  assert.equal(await disconnectHost({config,root,service,lock:noLock}),null);
}));
test('disconnect refuses an active host without touching its registration',()=>sandbox(async home=>{
  const config=join(home,'config'),root=join(home,'state');await mkdir(config);
  await assert.rejects(disconnectHost({config,root,settings:{},service:()=>true}),/stop before disconnecting/);
  assert.ok((await stat(config)).isDirectory());
}));
test('refresh is a no-op on fresh installs, updates stopped hosts without starting and refuses unsafe legacy replacement',()=>sandbox(async root=>{
  const calls=[],service=action=>{calls.push(action);return false;};
  assert.equal(await refreshDaemon({root,settings:null,service}),false);
  assert.deepEqual(calls,[]);
  assert.equal(await refreshDaemon({root,settings:{},service,supportsDrain:false,lock:noLock}),true);
  assert.deepEqual(calls,['is-active','install']);
  await assert.rejects(refreshDaemon({root,settings:{},service:()=>true,supportsDrain:false}),/predates safe automatic upgrades/);
}));
test('drain waits for acknowledgement, then resumes acceptance if timed out',()=>sandbox(async root=>{
  let ready=false,stopped=false;const service={draining:false,setDraining(v){this.draining=v;},get drained(){return this.draining&&ready;}};
  const close=await watchMaintenance(root,service);
  try{
    await assert.rejects(drainHost(root,()=>{stopped=true;},{timeout:350,interval:25}),/did not drain/);assert.equal(stopped,false);
    ready=true;
    await drainHost(root,()=>{assert.equal(service.draining,true);stopped=true;},{timeout:2000,interval:25});assert.equal(stopped,true);
  }finally{close();}
}));
