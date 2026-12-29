import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pullRuntimeImage,startImageUpdates} from '../shared/runtime/image-updater.mjs';
const a='sha256:'+'a'.repeat(64),b='sha256:'+'b'.repeat(64);
const id='00000000-0000-4000-8000-000000000001',next='00000000-0000-4000-8000-000000000002';
const info=(runtime,image=a,version='1.2.3',labels={})=>JSON.stringify([{Id:image,Config:{Labels:{'io.agent-os.runtime':runtime,'io.agent-os.protocol':'1','org.opencontainers.image.version':version,...labels}}}]);
test('pull only the fixed public image repository, validate protocol and use immutable ID',async()=>{
  const calls=[];
  const result=await pullRuntimeImage({engine:'docker',runtime:'codex',exec:async (engine,args)=>{calls.push([engine,args]);return info('codex');}});
  assert.deepEqual(result,{image:a,runtimeVersion:'codex-1.2.3'});
  assert.deepEqual(calls[0],['docker',['pull','ghcr.io/archeonis/agent-os-codex:latest']]);
  await assert.rejects(pullRuntimeImage({engine:'docker',runtime:'codex',exec:async()=>info('codex',a,'1.2.3',{'io.agent-os.protocol':'2'})}),/Incompatible/);
  await assert.rejects(pullRuntimeImage({engine:'docker',runtime:'codex',channel:'1.2.4',exec:async()=>info('codex')}),/Incompatible/);
});
test('Claude public base is pulled; official version is installed in local layer once',async()=>{
  const calls=[];
  const result=await pullRuntimeImage({engine:'podman',runtime:'claude',exec:async (engine,args)=>{
    calls.push(args);
    if(args[0]==='image'&&args[1]==='inspect'){
      if(args[2].startsWith('ghcr.io/'))return info('claude');
      if(calls.some(x=>x[0]==='build'))return info('claude',b,'1.2.3',{'io.agent-os.base-id':'a'.repeat(64)});
      throw Error('missing local image');
    }
    return '';
  }});
  assert.deepEqual(result,{image:b,runtimeVersion:'claude-1.2.3'});
  assert.deepEqual(calls[0],['pull','ghcr.io/archeonis/agent-os-claude-base:latest']);
  assert.ok(calls.some(x=>x[0]==='build'));
  assert.ok(!calls.some(x=>x[0]==='push'));
});
test('existing sessions stay on old immutable image; new sessions select successful refresh; network failure keeps it',async()=>{
  const root=await mkdtemp(join(tmpdir(),'image-updater-test-'));
  let fail=false;
  const fallback={image:a,runtimeVersion:'codex-1.2.3'};
  await mkdir(join(root,id));
  await writeFile(join(root,id,'state.json'),JSON.stringify({sessionId:id,...fallback}));
  const updates=startImageUpdates({root,runtime:'codex',engine:'docker',fallback,enabled:true,pull:async()=>{if(fail)throw Error('offline');return {image:b,runtimeVersion:'codex-1.2.4'};},log:()=>{}});
  try{
    // Startup refresh is asynchronous.
    for(let i=0;i<100;i++){if((await updates.select({sessionId:next})).image===b)break;await new Promise(r=>setTimeout(r,5));}
    assert.deepEqual(await updates.select({sessionId:id}),fallback);
    assert.deepEqual(await updates.select({sessionId:next}),{image:b,runtimeVersion:'codex-1.2.4'});
    fail=true;await updates.refresh();
    assert.equal((await updates.select({sessionId:next})).image,b);
    await assert.rejects(updates.select({sessionId:'../etc'}),/Invalid session ID/);
  }finally{updates.stop();await rm(root,{recursive:true,force:true});}
});

test('manual refresh activates a new image even with auto refresh disabled',async()=>{
 const {refreshRuntimeImage}=await import('../shared/runtime/image-updater.mjs');
 const root=await mkdtemp(join(tmpdir(),'manual-update-test-'));
 const fallback={image:a,runtimeVersion:'codex-1.2.3'};
 const latest={image:b,runtimeVersion:'codex-1.2.4'};
 const daemon=startImageUpdates({root,runtime:'codex',engine:'docker',fallback,enabled:false});
 try{
  assert.deepEqual(await daemon.select({sessionId:next}),fallback);
  assert.deepEqual(await refreshRuntimeImage({root,runtime:'codex',engine:'docker',pull:async()=>latest}),latest);
  assert.deepEqual(await daemon.select({sessionId:next}),latest);
  await assert.rejects(refreshRuntimeImage({root,runtime:'codex',engine:'docker',pull:async()=>{throw Error('offline');}}),/offline/);
  assert.deepEqual(await daemon.select({sessionId:next}),latest);
 }finally{daemon.stop();await rm(root,{recursive:true,force:true});}
});
