import {readFile,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {ProviderService} from '../../shared/runtime/provider-service.mjs';
import {AntigravityAdapter} from './antigravity-adapter.mjs';
import {detectEngine} from '../../shared/runtime/container-engine.mjs';
import {startImageUpdates} from '../../shared/runtime/image-updater.mjs';
import {assertNoManagedContainers} from '../../shared/runtime/local-provider.mjs';
import {acquireHostLock} from '../../shared/runtime/host-lock.mjs';

const providerId=process.env.AGENT_OS_PROVIDER_ID;
if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(providerId??''))throw Error('Invalid provider ID');
const engine=process.env.AGENT_OS_CONTAINER_ENGINE??'podman';
detectEngine(engine);
const root=resolve(process.env.AGENT_OS_ANTIGRAVITY_ROOT??join(homedir(),'.local','share','agent-os-antigravity',providerId));
const environmentId=process.env.AGENT_OS_ENVIRONMENT_ID??'antigravity';
const image=process.env.AGENT_OS_ANTIGRAVITY_IMAGE;
const runtimeVersion=process.env.AGENT_OS_ANTIGRAVITY_VERSION;
if(!image||!runtimeVersion)throw Error('Explicit locally built Antigravity image and version required');
const credential=async name=>(await readFile(join(process.env.CREDENTIALS_DIRECTORY,name),'utf8')).trim();
const token=await credential('provider-token');
const authRoot=join(root,'auth'),loginProfile=join(root,'login-profile');
const trustedMcpUrl=process.env.AGENT_OS_MCP_URL??'https://agent-os.archeonis.dev/mcp';
await mkdir(root,{recursive:true,mode:0o700});
const unlock=await acquireHostLock(join(root,'provider.guard'),'Antigravity provider already active');
try{
  await assertNoManagedContainers([root],{podman:engine});
  const updates=startImageUpdates({root,runtime:'antigravity',fallback:{image,runtimeVersion}});
  const adapter=new AntigravityAdapter({root,environmentId,image,runtimeVersion,selectImage:updates.select,authRoot,loginProfile,trustedMcpUrl});
  const service=new ProviderService({url:process.env.AGENT_OS_PROVIDER_URL,providerId,token,environmentId,adapter,journalPath:join(root,'provider-journal.json'),onError:code=>console.error(code)});
  process.on('SIGTERM',()=>service.stop());process.on('SIGINT',()=>service.stop());
  try{await service.run();}finally{updates.stop();}
}finally{await unlock();}
