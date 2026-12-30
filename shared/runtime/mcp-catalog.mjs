// The scoped operation credential already authorizes this exact catalog. Use
// names only for telemetry; runtime-native search still owns discovery/loading.
export async function readProviderToolNames(mcp,{fetcher=fetch}={}){
  if(!mcp||!/^rp1_[A-Za-z0-9_-]{118}$/.test(mcp.token??''))return [];
  const url=new URL(mcp.url);
  if(url.href!=='https://agent-os.archeonis.dev/mcp')return [];
  try{
    const names=new Set();let cursor;
    for(let page=0;page<20;page++){
      const response=await fetcher(url.href,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{Authorization:'Bearer '+mcp.token,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2026-07-28'},body:JSON.stringify({jsonrpc:'2.0',id:page+1,method:'tools/list',params:{...(cursor?{cursor}:{}),_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}})});
      if(!response.ok||!response.body)return [];
      const reader=response.body.getReader(), chunks=[];let bytes=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>2_000_000){await reader.cancel();return [];}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(body.id!==page+1||!Array.isArray(body.result?.tools))return [];
      for(const t of body.result.tools){if(typeof t.name!=='string'||!/^[a-z][a-z0-9_]{0,100}$/.test(t.name))return [];names.add('agent-os/'+t.name);}
      const next=body.result.nextCursor;
      if(next==null)return [...names];
      if(typeof next!=='string'||!next||next===cursor||next.length>1024)return [];
      cursor=next;
    }
  }catch{/* No tool names from an unverified or unavailable catalog. */}
  return [];
}
