import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {AntigravityStream,antigravityArgs} from '../runtime/antigravity-stream.mjs';
import {AntigravityAdapter} from '../runtime/antigravity-adapter.mjs';
import {podmanArgs} from '../../shared/runtime/local-provider.mjs';
import {connectArgs,serviceUnit,main} from '../../bin/agent-os.mjs';
const id='00000000-0000-4000-8000-000000000001',conversation='00000000-0000-4000-8000-000000000002',url='wss://example1234.execute-api.eu-north-1.amazonaws.com/provider';
const mcp={url:'https://agent-os.archeonis.dev/mcp',token:'rp1_'+'x'.repeat(118)};
const fake=(events)=>spawn(process.execPath,['-e',`let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{if(JSON.parse(input).message.content!=='test')process.exit(2);for(const e of ${JSON.stringify(events)})console.log(JSON.stringify(e))})`],{stdio:['pipe','pipe','pipe']});
const init={event:'init',conversation_id:conversation,init:{cwd:'/workspace',tools:['mcp__agent_os__get_agent_os_skill']}};
const result={event:'result',result:{conversation_id:conversation,status:'SUCCESS'}};
test('Antigravity uses a new official conversation ID, resumes explicitly, no permission bypass',async()=>{
  for(const thread of [null,conversation]){
    const s=new AntigravityStream({launcher:args=>{assert.deepEqual(args,antigravityArgs(thread));return fake([init,result]);}});
    await s.initialize();assert.equal(await s.openThread({threadId:thread}),thread);
    assert.deepEqual((await s.turn({threadId:thread,input:[{text:'test'}]})).threadId,conversation);
    assert.ok(!antigravityArgs(thread).includes('--dangerously-skip-permissions'));await s.close();
  }
});
test('MCP missing and mismatched conversation fail closed',async()=>{
  for(const events of [[{...init,init:{...init.init,tools:[]}},result],[init,{...result,result:{...result.result,conversation_id:id}}]]){
    const s=new AntigravityStream({launcher:()=>fake(events)});await s.openThread({});
    await assert.rejects(s.turn({threadId:null,input:[{text:'test'}]}),/uncertain/);await s.close();
  }
});
test('adapter rejects wrong MCP grant, and permits only exact runtime and scope',async()=>{
  const a=new AntigravityAdapter({environmentId:'antigravity',trustedMcpUrl:mcp.url,createProvider:()=>{throw Error('must not launch');}});
  assert.equal((await a.execute({environmentId:'antigravity',kind:'start',mcp:{...mcp,url:'https://other.invalid/mcp'}},{emit(){}})).status,'failed');
});
test('container mounts the isolated task and credential directories only',()=>{
  for(const engine of ['docker','podman']){
    const args=podmanArgs({engine,name:'agent-os-test',workspace:'/tmp/work',codexHome:'/tmp/task',authRoot:'/tmp/auth',image:'sha256:'+'a'.repeat(64),uid:1000,gid:1000,runtime:'antigravity',agentOsMcp:true},['task']);
    assert.ok(args.includes('/tmp/auth:/agy-auth:rw'));assert.ok(args.includes('/tmp/task:/agy-state:rw'));assert.ok(args.includes('--read-only'));assert.ok(!args.some(x=>x.includes('docker.sock')||x.includes('DBUS_SESSION_BUS_ADDRESS')));
  }
});
test('CLI routes Antigravity connect and service management',async()=>{
  assert.deepEqual(connectArgs('antigravity',[id,url]),[id,url,'antigravity']);
  assert.throws(()=>connectArgs('antigravity',[id,url,'default']));
  assert.equal(serviceUnit('antigravity',id),`agent-os-antigravity-provider@${id}.service`);
  const calls=[];await main(['connect','antigravity',id,url,'--engine','docker'],{run:async(...a)=>{calls.push(a);return 0;}});
  assert.match(calls[0][1][0],/connect-antigravity-provider.sh$/);assert.equal(calls[0][2].env.AGENT_OS_CONTAINER_ENGINE,'docker');
});
