import test from 'node:test';
import assert from 'node:assert/strict';
import {readProviderToolNames} from '../shared/runtime/mcp-catalog.mjs';
const mcp={url:'https://agent-os.archeonis.dev/mcp',token:'rp1_'+'x'.repeat(118)};
test('load names from scoped live catalog only',async()=>{
  const calls=[];
  const names=await readProviderToolNames(mcp,{fetcher:async(url,options)=>{
    calls.push({url,options});
    const {id,params}=JSON.parse(options.body);
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer '+mcp.token);
    return Response.json({jsonrpc:'2.0',id,result:{tools:[{name:id===1?'get_skill':'put_knowledge_batch'}],...(params.cursor?{}:{nextCursor:'two'})}});
  }});
  assert.deepEqual(names,['agent-os/get_skill','agent-os/put_knowledge_batch']);
  assert.equal(calls.length,2);
});
test('reject different endpoint, invalid catalog and transport failure',async()=>{
  assert.deepEqual(await readProviderToolNames({...mcp,url:'https://example.com/mcp'},{fetcher:()=>{throw Error('must not fetch');}}),[]);
  assert.deepEqual(await readProviderToolNames(mcp,{fetcher:async()=>Response.json({id:1,result:{tools:[{name:'bad token'}]}})}),[]);
  assert.deepEqual(await readProviderToolNames(mcp,{fetcher:async()=>{throw Error('unavailable');}}),[]);
});
