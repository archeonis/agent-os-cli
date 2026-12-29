import test from 'node:test';
import assert from 'node:assert/strict';
import {mcpArguments,main,help} from '../bin/agent-os.mjs';
import {parseConnectArgs,defaultProviderUrl} from '../host/runtime/host-cli.mjs';
const id='00000000-0000-4000-8000-000000000001',url='wss://example1234.execute-api.eu-north-1.amazonaws.com/provider';
test('host connection defaults to public WSS domain; explicit existing AWS endpoint is accepted',()=>{
 assert.deepEqual(parseConnectArgs([id]),{providerId:id,url:defaultProviderUrl,engine:'auto'});
 assert.deepEqual(parseConnectArgs([id,url,'--engine','docker']),{providerId:id,url,engine:'docker'});
 assert.deepEqual(parseConnectArgs([]),{providerId:undefined,url:defaultProviderUrl,engine:'auto'});
 for(const args of [[id,'wss://evil.example/provider'],[id,defaultProviderUrl+'?x=1'],['codex',id,url],[id,'--engine'],[id,'--engine','docker','--engine','podman']])assert.throws(()=>parseConnectArgs(args));
});
test('MCP config native public PKCE OAuth, no tokens or provider credentials',()=>{
 const args=mcpArguments();assert.equal(args[0],'https://agent-os.archeonis.dev/mcp');
 const metadata=JSON.parse(args.at(-1));assert.equal(metadata.application_type,'native');assert.equal(metadata.token_endpoint_auth_method,'none');assert.equal(metadata.scope,'agent-os:workspace');
 assert.throws(()=>mcpArguments('http://evil.example/mcp'));
 assert.throws(()=>mcpArguments('https://user:secret@example.com/mcp'));
});
test('all supported runtime commands route to one host; legacy commands fail before side effects',async()=>{
 const calls=[];const runHost=async args=>{calls.push(args);return 0;};
 const valid=[['connect',id],['connect',id,url],['disconnect'],['refresh-daemon'],['enable','codex','--model','gpt-5.4'],['enable','claude','--model','claude-sonnet-4-6'],['enable','antigravity','--model','gemini-3-pro'],['disable','codex'],['models'],['login','claude'],['update','antigravity'],...['start','stop','restart','status','logs'].map(x=>[x])];
 for(const args of valid)assert.equal(await main(args,{runHost}),0);
 assert.deepEqual(calls,valid);
 const invalid=[['disconnect',id],['refresh-daemon',id],['list'],['connect','codex',id,url],['connect','claude',id,url],['connect','antigravity',id,url],['start','codex'],['stop','claude',id],['update','claude',id],['login','antigravity',id],['models','codex'],['update','cli','bad'],['enable','codex','--model','auto'],['enable','codex','--native']];
 for(const args of invalid)await assert.rejects(main(args,{runHost}));
 assert.deepEqual(calls,valid);
 assert.doesNotMatch(help(),/Legacy|agent-os list|connect codex/);
});
test('doctor selects engine without host registration',async()=>{
 const output=[];await main(['doctor','--engine','docker'],{detect:x=>({name:x}),write:x=>output.push(x)});
 assert.match(output[0],/docker/);
 await assert.rejects(main(['doctor','docker']),/Usage/);
});
test('CLI version is taken from release-managed package metadata', async()=>{
 const {readFile}=await import('node:fs/promises');
 const metadata=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
 const output=[];
 await main(['--version'],{write:s=>output.push(s)});
 assert.deepEqual(output,[metadata.version]);
});

test('CLI update is independent of host registration and image update commands',async()=>{const calls=[];for(const args of [['update'],['update','cli']])assert.equal(await main(args,{runUpdate:async()=>calls.push(args)}),0);assert.equal(calls.length,2);});
