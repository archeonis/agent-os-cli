import test from 'node:test';
import assert from 'node:assert/strict';
import {detectEngine} from '../shared/runtime/container-engine.mjs';
import {podmanArgs} from '../shared/runtime/local-provider.mjs';
test('prefer rootless Podman; select local Docker otherwise; reject remote Docker',()=>{
 const podman=()=> 'true';
 assert.equal(detectEngine('auto',{exec:podman}).name,'podman');
 const docker=(bin,args)=>{if(bin==='podman')throw Error();return args[0]==='context'?'unix:///var/run/docker.sock':'["name=seccomp"]';};
 assert.deepEqual(detectEngine('auto',{exec:docker}),{name:'docker',rootless:false});
 assert.throws(()=>detectEngine('docker',{exec:()=> 'tcp://remote:2375'}),/No supported/);
});
test('Docker uses compatible isolation options and correct bind mount identity',()=>{
 const opts={engine:'docker',name:'test-id',workspace:'/tmp/work',codexHome:'/tmp/state',image:'agent-os-codex:0.175.0',uid:1000,gid:1000};
 const args=podmanArgs(opts,[]);
 assert.ok(args.includes('--network=bridge'));assert.ok(!args.includes('--userns=keep-id'));
 assert.ok(args.includes('1000:1000'));assert.ok(args.includes('--cap-drop=ALL'));assert.ok(args.includes('--read-only'));
 assert.equal(args.filter(x=>x==='--volume').length,2);
 assert.ok(podmanArgs({...opts,rootless:true},[]).includes('0:0'));
});
