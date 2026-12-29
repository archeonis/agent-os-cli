import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {ProviderService} from './provider-service.mjs';
import {CodexAdapter} from './codex-adapter.mjs';
import {CodexAccount,DEFAULT_CODEX_IMAGE} from './codex-account.mjs';
const root=resolve(process.env.AGENT_OS_LOCAL_ROOT??join(homedir(),'.local','share','agent-os-runtime'));
const providerId=process.env.AGENT_OS_PROVIDER_ID;
const environmentId=process.env.AGENT_OS_ENVIRONMENT_ID??'default';
const image=process.env.AGENT_OS_LOCAL_IMAGE??DEFAULT_CODEX_IMAGE;
const account=new CodexAccount({root,providerId,image});
const token=(await readFile(join(process.env.CREDENTIALS_DIRECTORY,'provider-token'),'utf8')).trim();
// Agent OS issues an execution-bound MCP bearer automatically. The provider
// keeps its own control secret out of the container and never asks the user
// to authorize each agent separately. The MCP origin is host-configured.
const trustedMcpUrl=process.env.AGENT_OS_MCP_URL??'https://agent-os.archeonis.dev/mcp';
const prepare=async job=>{
  try{
    if(!job.mcp||job.mcp.url!==trustedMcpUrl||typeof job.mcp.token!=='string'||
       !/^rp1_[A-Za-z0-9_-]{118}$/.test(job.mcp.token))return {authorized:false};
    return {authorized:true,mcp:job.mcp,release:await account.stage(job.sessionId)};
  }catch{return {authorized:false};}
};
const adapter=new CodexAdapter({root,environmentId,image,prepare,available:()=>account.available()});
const service=new ProviderService({url:process.env.AGENT_OS_PROVIDER_URL,providerId,token,environmentId,adapter,journalPath:join(root,'provider-journal.json'),onError:code=>console.error(code)});
process.on('SIGTERM',()=>service.stop());process.on('SIGINT',()=>service.stop());
await service.run();
