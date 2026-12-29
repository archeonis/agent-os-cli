import {readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {ParallelProviderService} from '../../shared/runtime/parallel-provider-service.mjs';
import {startImageUpdates} from '../../shared/runtime/image-updater.mjs';
import {detectEngine} from '../../shared/runtime/container-engine.mjs';
import {acquireHostLock} from '../../shared/runtime/host-lock.mjs';
import {assertNoManagedContainers} from '../../shared/runtime/local-provider.mjs';
import {CodexAccount} from '../../codex/runtime/codex-account.mjs';
import {CodexAdapter} from '../../codex/runtime/codex-adapter.mjs';
import {ClaudeAdapter} from '../../claude/runtime/claude-adapter.mjs';
import {AntigravityAdapter} from '../../antigravity/runtime/antigravity-adapter.mjs';
import {watchMaintenance} from './host-maintenance.mjs';
import {HostAdapter,readJson,runtimes,validateModel,profileRoot,validateProfile} from './host-models.mjs';
const config=join(homedir(),'.config','agent-os-host-provider');
const root=join(homedir(),'.local','share','agent-os-host');
const settings=await readJson(join(config,'settings.json'));
const token=(await readFile(join(process.env.CREDENTIALS_DIRECTORY??config,'provider-token'),'utf8')).trim();
const {providerId,url,engine}=settings;
detectEngine(engine);process.env.AGENT_OS_CONTAINER_ENGINE=engine;
const mcpUrl='https://agent-os.archeonis.dev/mcp';
await mkdir(root,{recursive:true,mode:0o700});
const unlock=await acquireHostLock(join(root,'host.guard'),'Host daemon already active');
const cleanups=[];
try{
  const adapters=[],codexFingerprints=new Set();
  for(const runtime of runtimes){
    const c=settings.runtimes[runtime];if(!c?.enabled)continue;
    if(!Array.isArray(c.models)||!c.models.length)throw Error('Explicit models required');
    c.models.forEach(model=>validateModel(runtime,model));
    const profiles=runtime==='claude'?['default']:['default',...new Set(c.profiles??[])];
    if(profiles.length>32||profiles.some((p,i)=>validateProfile(p)!==p||i>0&&p==='default'))throw Error("Invalid login profiles");
    for(const profile of profiles){
    const state=profileRoot(root,runtime,profile);
    await mkdir(state,{recursive:true,mode:0o700});
    await assertNoManagedContainers(runtime==='codex'?[state,join(state,'account')]:[state],{podman:engine});
    const updates=startImageUpdates({root:state,runtime,engine,fallback:{image:c.image,runtimeVersion:c.runtimeVersion}});
    cleanups.push(updates.stop);
    const common={root:state,environmentId:'host',image:c.image,runtimeVersion:c.runtimeVersion,selectImage:updates.select,trustedMcpUrl:mcpUrl};
    let adapter;
    if(runtime==='codex'){
      const account=new CodexAccount({root:state,providerId,image:c.image});
      if(await account.availableParallel()){const fingerprint=await account.credentialFingerprint();if(codexFingerprints.has(fingerprint))throw Error("Codex profiles must have independently issued credentials; sign in each profile separately");codexFingerprints.add(fingerprint);}
      adapter=new CodexAdapter({...common,parallelSafe:true,available:()=>account.availableParallel(),prepare:async job=>{
        if(job.mcp?.url!==mcpUrl||!/^rp1_[A-Za-z0-9_-]{118}$/.test(job.mcp?.token??''))return {authorized:false};
        try{return {authorized:true,mcp:job.mcp,...await account.borrow()};}catch{return {authorized:false};}
      }});
    }else if(runtime==='claude'){
      const subscriptionToken=(await readFile(join(config,'claude-subscription-token'),'utf8')).trim();
      adapter=new ClaudeAdapter({...common,subscriptionToken});
    }else adapter=new AntigravityAdapter({...common,authRoot:join(state,'auth'),loginProfile:join(state,'login-profile')});
    adapters.push({runtime,profile,models:c.models,adapter});
    }
  }
  if(new Set(adapters.flatMap(a=>a.models.map(m=>validateModel(a.runtime,m)))).size>128)throw Error("Host catalog may contain at most 128 models");
  const adapter=new HostAdapter({root,adapters});
  const installed=await readJson(new URL('../../cli-version.json',import.meta.url));
  const cliVersion=installed?.version??JSON.parse(await readFile(new URL('../../package.json',import.meta.url),'utf8')).version;
  const service=new ParallelProviderService({url,providerId,token,environmentId:'host',adapter,cliVersion,journalPath:join(root,'provider-journal.json'),onError:code=>console.error(code)});
  process.on('SIGTERM',()=>service.stop());process.on('SIGINT',()=>service.stop());
  const maintenance=await watchMaintenance(root,service);
  cleanups.push(maintenance);
  await service.run();
}finally{for(const cleanup of cleanups)cleanup();await unlock();}
