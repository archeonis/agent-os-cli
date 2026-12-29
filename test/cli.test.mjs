import test from 'node:test';
import assert from 'node:assert/strict';
import {connectArgs,serviceUnit,mcpArguments,main} from '../bin/agent-os.mjs';
const id='00000000-0000-4000-8000-000000000001',url='wss://example1234.execute-api.eu-north-1.amazonaws.com/provider';
test('runtime connection defaults and strict public arguments',()=>{
 assert.deepEqual(connectArgs('codex',[id,url]),[id,url,'default']);
 assert.deepEqual(connectArgs('claude',[id,url]),[id,url,'claude-code','2.1.352']);
 assert.throws(()=>connectArgs('claude',[id,url,'a','not-a-version']));
 assert.throws(()=>connectArgs('codex',[id,'https://evil.example/']));
});
test('runtime daemon routing and ambiguity',()=>{
 assert.equal(serviceUnit('codex'),'agent-os-provider.service');
 assert.equal(serviceUnit('claude',undefined,[id]),`agent-os-claude-provider@${id}.service`);
 assert.throws(()=>serviceUnit('claude',undefined,[],[]));
 assert.throws(()=>serviceUnit('claude',undefined,[],[id]));
 assert.throws(()=>serviceUnit('claude','../../bad'));
});
test('MCP config native public PKCE OAuth, no tokens or provider credentials',()=>{
 const args=mcpArguments();assert.equal(args[0],'https://agent-os.archeonis.dev/mcp');
 const metadata=JSON.parse(args.at(-1));assert.equal(metadata.application_type,'native');assert.equal(metadata.token_endpoint_auth_method,'none');assert.equal(metadata.scope,'agent-os:workspace');
 assert.throws(()=>mcpArguments('http://evil.example/mcp'));
 assert.throws(()=>mcpArguments('https://user:secret@example.com/mcp'));
});
test('CLI starts appropriate systemd unit and passes only public connect arguments',async()=>{
 const calls=[];const run=async(...args)=>{calls.push(args);return 0;};
 await main(['start','claude',id],{run});
 const [program,args]=calls.shift();assert.equal(program,process.execPath);assert.ok(args[0].endsWith('service-manager.mjs'));assert.deepEqual(args.slice(1),['start','claude',id]);
 await main(['connect','codex',id,url,'--container'],{run});
 assert.equal(calls[0][0],'bash');assert.ok(calls[0][1][0].endsWith('codex/scripts/connect-local-provider.sh'));
 assert.deepEqual(calls[0][1].slice(1),[id,url,'default']);
});

test('default connects via container installer and supports explicit Docker',async()=>{
 const calls=[];const run=async(...args)=>{calls.push(args);return 0;};
 await main(['connect','claude',id,url,'--engine','docker'],{run});
 assert.ok(calls[0][1][0].endsWith('claude/scripts/connect-claude-provider.sh'));
 assert.equal(calls[0][2].env.AGENT_OS_CONTAINER_ENGINE,'docker');
 await assert.rejects(main(['connect','claude',id,url,'--native'],{run}),/no longer supported/);
});

test('manual update downloads immediately using the registered engine and waits for success',async()=>{
 const calls=[];const target={root:'/tmp/agent-os-test',engine:'docker',runtime:'claude'};
 const output=[];
 const result=await main(['update','claude',id],{
  resolveUpdate:(runtime,provider)=>{assert.equal(runtime,'claude');assert.equal(provider,id);return target;},
  detect:engine=>({name:engine}),
  update:async options=>{calls.push(options);return {runtimeVersion:'claude-1.2.3',image:'sha256:'+'a'.repeat(64)};},
  write:text=>output.push(text),info:()=>{}
 });
 assert.equal(result,0);assert.equal(calls.length,1);assert.equal(calls[0].engine,'docker');assert.match(output[0],/Ready: claude-1.2.3/);
 await assert.rejects(main(['update','claude',id],{resolveUpdate:()=>target,detect:()=>({name:'docker'}),update:async()=>{throw Error('offline');},info:()=>{}}),/offline/);
});

test('CLI version is taken from release-managed package metadata', async()=>{
 const {readFile}=await import('node:fs/promises');
 const metadata=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
 const output=[];
 await main(['--version'],{write:s=>output.push(s)});
 assert.deepEqual(output,[metadata.version]);
});
