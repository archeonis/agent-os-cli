import {readFile,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {ProviderService} from './provider-service.mjs';
import {ClaudeAdapter} from './claude-adapter.mjs';
import {detectEngine} from '../../shared/runtime/container-engine.mjs';
import {startImageUpdates} from '../../shared/runtime/image-updater.mjs';
import {acquireHostLock} from './host-lock.mjs';

const providerId=process.env.AGENT_OS_PROVIDER_ID;
if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(providerId??''))throw Error('Invalid provider ID');
const engine=process.env.AGENT_OS_CONTAINER_ENGINE??'podman';
detectEngine(engine);
const root=resolve(process.env.AGENT_OS_CLAUDE_ROOT??join(homedir(),'.local','share','agent-os-claude',providerId));
const environmentId=process.env.AGENT_OS_ENVIRONMENT_ID??'claude-code';
const image=process.env.AGENT_OS_CLAUDE_IMAGE;
const runtimeVersion=process.env.AGENT_OS_CLAUDE_VERSION;
if(!image||!runtimeVersion)throw Error('Explicit locally built Claude image and version required');
const credential=async name=>(await readFile(join(process.env.CREDENTIALS_DIRECTORY,name),'utf8')).trim();
const token=await credential('provider-token'),subscriptionToken=await credential('claude-subscription-token');
if(!/^sk-ant-oat[0-9]+-[A-Za-z0-9_-]{20,}$/.test(subscriptionToken))throw Error('Claude setup-token credential required');
const trustedMcpUrl=process.env.AGENT_OS_MCP_URL??'https://agent-os.archeonis.dev/mcp';
await mkdir(root,{recursive:true,mode:0o700});
const unlock=await acquireHostLock(join(root,'provider.guard'),'Claude provider already active');
try{
  const updates=startImageUpdates({root,runtime:'claude',fallback:{image,runtimeVersion}});
  const adapter=new ClaudeAdapter({root,environmentId,image,runtimeVersion,selectImage:updates.select,subscriptionToken,trustedMcpUrl});
  const service=new ProviderService({url:process.env.AGENT_OS_PROVIDER_URL,providerId,token,environmentId,adapter,journalPath:join(root,'provider-journal.json'),onError:code=>console.error(code)});
  process.on('SIGTERM',()=>service.stop());process.on('SIGINT',()=>service.stop());
  try{await service.run();}finally{updates.stop();}
}finally{await unlock();}
