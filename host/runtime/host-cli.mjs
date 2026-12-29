import {execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile,chmod,lstat} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
import {acquireHostLock} from '../../shared/runtime/host-lock.mjs';
import {disconnectHost,refreshDaemon} from './host-maintenance.mjs';
import {currentInstallation} from './cli-updater.mjs';
import {createInterface} from 'node:readline/promises';
import {manageService,serviceSpec} from '../../shared/runtime/service-manager.mjs';
import {detectEngine,engineEnv} from '../../shared/runtime/container-engine.mjs';
import {pullRuntimeImage,refreshRuntimeImage,installAntigravityRuntime} from '../../shared/runtime/image-updater.mjs';
import {CodexAccount} from '../../codex/runtime/codex-account.mjs';
import {runtimes,uuid,validateModel,readJson,saveJson,profileRoot,validateProfile} from './host-models.mjs';
const source=fileURLToPath(new URL('../../',import.meta.url));
const config=()=>join(homedir(),'.config','agent-os-host-provider');
const state=()=>join(homedir(),'.local','share','agent-os-host');
const settingsFile=()=>join(config(),'settings.json');
const run=(bin,args,env=process.env)=>execFileSync(bin,args,{stdio:'inherit',env});
const hidden=label=>execFileSync('bash',['-c','printf "%s: " "$1" >/dev/tty; IFS= read -rs value </dev/tty; printf "\\n" >/dev/tty; printf "%s" "$value"','agent-os',label],{encoding:'utf8',stdio:['ignore','pipe','inherit']});
async function privateDir(path){await mkdir(path,{recursive:true,mode:0o700});const st=await lstat(path);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid())throw Error('Unsafe host directory');await chmod(path,0o700);}
async function requireStopped(){
  const spec=serviceSpec('host');
  if(process.platform==='linux'){
    let active=false;
    try{const result=execFileSync('systemctl',['--user','is-active',spec.unit],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();active=!['inactive','failed','unknown'].includes(result);}catch(e){if(![3,4].includes(e.status))throw Error('Cannot verify host service state');}
    if(active)throw Error('Wait for active work to finish, then agent-os stop');
  }else{
    try{execFileSync('launchctl',['print',spec.target],{stdio:'ignore'});}catch(e){if(e.status===113||e.status===3||e.status===1)return;throw e;}throw Error('Wait for active work to finish, then agent-os stop');
  }
}
async function installImage(runtime,engine){
  try{return await pullRuntimeImage({engine,runtime});}catch{
    const src=join(source,runtime);
    if(runtime==='antigravity'){
      run(engine,['build','-f',join(src,'Containerfile.base'),'-t','agent-os-antigravity-base:local',src],engineEnv());
      const base=execFileSync(engine,['image','inspect','--format','{{.Id}}','agent-os-antigravity-base:local'],{encoding:'utf8',env:engineEnv()}).trim();
      return installAntigravityRuntime({engine,baseImage:base});
    }
    const version=runtime==='codex'?'0.175.0':'2.1.352',tag='agent-os-'+runtime+':'+version;
    run(engine,['build','--build-arg',runtime==='codex'?'CODEX_VERSION='+version:'CLAUDE_VERSION='+version,'-f',join(src,runtime==='codex'?'Containerfile.local':'Containerfile'),'-t',tag,src],engineEnv());
    const image=execFileSync(engine,['image','inspect','--format','{{.Id}}',tag],{encoding:'utf8',env:engineEnv()}).trim();
    if(!/^(sha256:)?[a-f0-9]{64}$/.test(image))throw Error('Invalid image ID');
    return {image,runtimeVersion:runtime+'-'+version};
  }
}
async function signIn(runtime,settings,image,force=false,profile="default"){
  const root=profileRoot(state(),runtime,profile);await privateDir(root);
  process.env.AGENT_OS_CONTAINER_ENGINE=settings.engine;
  if(runtime==='codex'){
    const account=new CodexAccount({root,providerId:settings.providerId,image});
    if(force||!await account.available())await account.login();
  }else if(runtime==='claude'){
    console.error('Use the official Claude CLI: claude setup-token');
    const token=hidden('Paste Claude subscription setup token');
    if(!/^sk-ant-oat[0-9]+-[A-Za-z0-9_-]{20,}$/.test(token))throw Error('Invalid subscription token');
    await writeFile(join(config(),'claude-subscription-token'),token+'\n',{mode:0o600});
  }else run(process.execPath,[join(source,'antigravity/runtime/login.mjs'),root,settings.engine,image]);
}
export const defaultProviderUrl='wss://provider.agent-os.archeonis.dev/provider';
export const hostCommands=new Set(['connect','disconnect','refresh-daemon','enable','disable','models','login','update','start','stop','restart','status','logs']);
export function parseConnectArgs(args){
  let engine='auto',seenEngine=false;
  const fields=[];
  for(let i=0;i<args.length;i++){
    if(args[i]==='--engine'){
      if(seenEngine||!['auto','docker','podman'].includes(args[i+1]))throw Error('Choose auto, docker or podman');
      seenEngine=true;engine=args[++i];
    }else fields.push(args[i]);
  }
  const [providerId,url=defaultProviderUrl]=fields;
  if(fields.length>2||(fields.length>0&&(!uuid(providerId)||(url!==defaultProviderUrl&&!/^wss:\/\/[a-z0-9]+\.execute-api\.eu-north-1\.amazonaws\.com\/provider$/.test(url)))))throw Error('Use agent-os connect PROVIDER_ID from Agent OS Integrations');
  return {providerId,url,engine};
}
export function validateHostArgs(argv){
  const [cmd,...args]=argv;
  if(cmd==='connect'){parseConnectArgs(args);return;}
  if(['start','stop','restart','status','logs','models','disconnect','refresh-daemon'].includes(cmd)){
    if(args.length)throw Error('Usage: agent-os '+cmd+' (one host, no runtime or provider ID)');
    return;
  }
  if(!['enable','disable','login','update'].includes(cmd)||!runtimes.includes(args[0]))throw Error('Choose codex, claude or antigravity');
  if(cmd==='enable'){
    const models=args.slice(1);
    if(!models.length||models.length%2)throw Error('Use --model exact-model-id (repeatable)');
    for(let i=0;i<models.length;i+=2){if(models[i]!=='--model')throw Error('Use --model exact-model-id (repeatable)');validateModel(args[0],models[i+1]);}
  }else if(cmd==='login'&&args.length===3&&args[1]==='--profile'&&args[0]!=='claude'){validateProfile(args[2]);}
  else if(args.length!==1)throw Error('Usage: agent-os '+cmd+' <runtime>');
}
export async function hostMain(argv){
  validateHostArgs(argv);
  const [cmd,...args]=argv;
  if(process.getuid()===0)throw Error('Run as your regular host user');
  await mkdir(dirname(state()),{recursive:true,mode:0o700});
  const unlock=await acquireHostLock(join(dirname(state()),'agent-os-host-maintenance.guard'),'Another host configuration command is running');
  try{return await runHostCommand(cmd,args);}finally{await unlock();}
}
async function runHostCommand(cmd,args){
  if(cmd==='disconnect'||cmd==='refresh-daemon'){
    const settings=await readJson(settingsFile());
    const service=action=>manageService(action,'host');
    if(cmd==='disconnect'){
      const backup=await disconnectHost({config:config(),root:state(),settings,service});
      console.log(backup?'Disconnected locally. Private credentials and sessions archived at '+backup+'. Revoke the old provider in Agent OS if not already revoked.':'No local host registration.');return 0;
    }
    const supportsDrain=existsSync(join(serviceSpec('host').lib,'host/runtime/host-maintenance.mjs'));
    const previous=await currentInstallation().catch(()=>null);
    const rollbackService=previous&&previous.root!==source.replace(/\/$/,'')?action=>manageService(action,'host',undefined,{source:previous.root,node:previous.node}):undefined;
    if(await refreshDaemon({root:state(),settings,service,supportsDrain,rollbackService}))console.log('Host daemon updated; registration and sessions preserved.');
    return 0;
  }
  if(cmd==='connect'){
    await requireStopped();await privateDir(config());await privateDir(state());
    let {providerId,url,engine:requested}=parseConnectArgs(args);
    if(!providerId&&process.stdin.isTTY){const rl=createInterface({input:process.stdin,output:process.stderr});try{providerId=(await rl.question('Provider ID from Agent OS: ')).trim();}finally{rl.close();}}
    parseConnectArgs([providerId,url]);
    const existing=await readJson(settingsFile());
    if(existing&&existing.providerId!==providerId)throw Error('A different host is already registered; revoke it in Agent OS, stop the daemon and run agent-os disconnect before replacing');
    const engine=detectEngine(requested==='auto'&&existing?existing.engine:requested).name;
    if(existing&&existing.engine!==engine)throw Error('Existing host uses a different engine');
    manageService('check','host');
    if(!existing){
      const token=hidden('Agent OS provider token');if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw Error('Invalid provider token');
      await writeFile(join(config(),'provider-token'),token+'\n',{mode:0o600,flag:'wx'});
      await saveJson(settingsFile(),{providerId,url,engine,runtimes:{}});
    }else if(existing.url!==url){
      await saveJson(settingsFile(),{...existing,url});
    }
    manageService('install','host');
    console.log('Registered. Enable local runtimes, then agent-os start.');return 0;
  }
  const settings=await readJson(settingsFile());if(!settings)throw Error('Connect a host first: agent-os connect');
  if(['start','stop','restart','status','logs'].includes(cmd)){if(args.length)throw Error('Use host command without runtime');manageService(cmd,'host');return 0;}
  if(cmd==='models'){for(const runtime of runtimes)if(settings.runtimes[runtime]?.enabled)for(const model of settings.runtimes[runtime].models)console.log(validateModel(runtime,model));return 0;}
  const [runtime,...rest]=args;
  if(!runtimes.includes(runtime))throw Error('Choose codex, claude or antigravity');
  const current=settings.runtimes[runtime];
  if(cmd==='update'){if(!current?.enabled)throw Error('Enable runtime first');const latest=await refreshRuntimeImage({runtime,engine:settings.engine,root:join(state(),runtime),waitSeconds:2700});console.log('Ready: '+latest.runtimeVersion);return 0;}
  await requireStopped();
  if(cmd==='enable'){
    const models=[];for(let i=0;i<rest.length;i+=2){if(rest[i]!=='--model'||!rest[i+1])throw Error('Use --model exact-model-id (repeatable)');validateModel(runtime,rest[i+1]);models.push(rest[i+1]);}
    if(!models.length||models.length+Object.entries(settings.runtimes).filter(([r,c])=>r!==runtime&&c.enabled).reduce((n,[,c])=>n+c.models.length,0)>128||new Set(models).size!==models.length)throw Error('Supply one or more exact vendor model IDs using --model');
    const image=current?.image?current:await installImage(runtime,settings.engine);
    if(!current?.enabled)await signIn(runtime,settings,image.image);
    settings.runtimes[runtime]={...current,enabled:true,models,image:image.image,runtimeVersion:image.runtimeVersion};await saveJson(settingsFile(),settings);
    console.log('Enabled '+runtime+'. Start the host and allow its advertised models in Agent OS.');return 0;
  }
  if(cmd==='disable'){if(rest.length||!current)throw Error('Runtime not configured');current.enabled=false;await saveJson(settingsFile(),settings);return 0;}
  if(cmd==='login'){if(!current)throw Error('Runtime not configured');const profile=rest[1]??'default';await signIn(runtime,settings,current.image,true,profile);if(profile!=='default'){current.profiles=[...new Set([...(current.profiles??[]),profile])];await saveJson(settingsFile(),settings);}return 0;}
  throw Error('Unsupported host command');
}
