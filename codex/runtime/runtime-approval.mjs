import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const command='item/commandExecution/requestApproval',file='item/fileChange/requestApproval',
  permissions='item/permissions/requestApproval',mcp='mcpServer/elicitation/request';
export const approvalMethods=new Set([command,file,permissions,mcp]);
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
export const toolApproval=p=>p?.mode==='form'&&p.requestedSchema?.type==='object'&&
  object(p.requestedSchema.properties)&&Object.keys(p.requestedSchema.properties).length===0&&
  (!p.requestedSchema.required||(Array.isArray(p.requestedSchema.required)&&p.requestedSchema.required.length===0))&&
  p._meta?.codex_approval_kind==='mcp_tool_call'&&typeof p._meta.tool_name==='string'&&p._meta.tool_name.length>0;
const secretKey=/^(?:authorization|bearerToken|api[_-]?key|password|secret|token|access[_-]?token|refresh[_-]?token|bootstrapToken|private[_-]?key)$/i;
function secret(v){
  if(typeof v==='string')return /rp1_[A-Za-z0-9_-]{118}|Bearer\s+[A-Za-z0-9._~+\/-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(v);
  if(!v||typeof v!=='object')return false;
  return Object.entries(v).some(([k,x])=>(secretKey.test(k)&&x!==null&&x!==''&&x!==false)||secret(x));
}
export function approvalDescriptor(method,p,changes){
  if(!approvalMethods.has(method)||!object(p))return null;
  if(method===mcp&&(!toolApproval(p)||!p.serverName))return null;
  if(method===command){
    if(Array.isArray(p.availableDecisions)&&!p.availableDecisions.includes('accept'))return null;
    if(!p.command&&!p.networkApprovalContext&&!p.commandActions?.length)return null;
  }
  if(method===file&&(!Array.isArray(changes)||!changes.length))return null;
  if(method===permissions&&(!object(p.permissions)||!Object.keys(p.permissions).length))return null;
  // Include the complete request rather than approving a truncated or obscured
  // command or permission grant. Details with credentials are denied locally.
  const data={...p,...(method===file?{changes}:{})};
  if(secret(data))return null;
  const details=JSON.stringify(data,null,2);
  if(details.length>6500)return null;
  return {method,details};
}
export function approvalResponse(method,approved,params){
  if(method===mcp)return approved?{action:'accept',content:{}}:{action:'decline',content:null};
  if(method===permissions)return {permissions:approved?params.permissions:{},scope:'turn'};
  return {decision:approved?'accept':method===command&&Array.isArray(params?.availableDecisions)&&!params.availableDecisions.includes('decline')&&params.availableDecisions.includes('cancel')?'cancel':'decline'};
}
// Host-side transport, using the same operation-scoped credential that was
// injected into the container. Never log the body or Authorization header.
export function runtimeApprovalClient(mcpConfig,{fetcher=fetch,pollMs=3000,wait=delay}={}){
  if(!mcpConfig||mcpConfig.url!=='https://agent-os.archeonis.dev/mcp'||!/^rp1_[A-Za-z0-9_-]{118}$/.test(mcpConfig.token??''))return undefined;
  async function rpc(method,params,signal){
    const id=randomUUID();
    const res=await fetcher(mcpConfig.url,{method:'POST',redirect:'error',headers:{
      'Authorization':'Bearer '+mcpConfig.token,'Content-Type':'application/json','Accept':'application/json',
    },body:JSON.stringify({jsonrpc:'2.0',id,method,params}),
      signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
    if(!res.ok)throw Error('Runtime approval transport unavailable');
    const data=await res.json();
    if(data?.id!==id||data.error||!data.result||data.result.requestId!==params.requestId)throw Error('Invalid runtime approval receipt');
    return data.result;
  }
  return async(descriptor,signal)=>{
    const requestId=randomUUID();
    try{
      const first=await rpc('agentos/runtimeApproval/request',{requestId,...descriptor},signal);
      if(!Number.isSafeInteger(first.expiresAt)||first.expiresAt<=Date.now())return false;
      const expiresAt=Math.min(first.expiresAt,Date.now()+10*60*1000);
      let result=first;
      while(result.status==='pending'&&Date.now()<expiresAt&&!signal.aborted){
        await wait(Math.min(pollMs,Math.max(1,expiresAt-Date.now())),undefined,{signal});
        result=await rpc('agentos/runtimeApproval/status',{requestId},signal);
        if(result.expiresAt!==first.expiresAt)return false;
      }
      return !signal.aborted&&Date.now()<expiresAt&&result.status==='approved';
    }catch{return false;}
  };
}
