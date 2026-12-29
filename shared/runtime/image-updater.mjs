import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rename,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {engineEnv,detectEngine} from './container-engine.mjs';
import {acquireHostLock} from './host-lock.mjs';

const versionPattern=/^\d+\.\d+\.\d+$/;
const imageId=/^(?:sha256:)?[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const registries={codex:'ghcr.io/archeonis/agent-os-codex',claude:'ghcr.io/archeonis/agent-os-claude-base',antigravity:'ghcr.io/archeonis/agent-os-antigravity-base'};
const execAsync=promisify(execFile);
const defaultExec=async (engine,args)=> (await execAsync(engine,args,{env:engineEnv(),timeout:20*60_000,maxBuffer:4*1024*1024,encoding:'utf8'})).stdout;
const inspect=async (engine,ref,exec)=>{
  const raw=JSON.parse(await exec(engine,['image','inspect',ref]));
  const item=raw[0],labels=item?.Config?.Labels??{};
  if(!imageId.test(item?.Id??''))throw Error('Invalid image ID');
  return {image:item.Id,labels};
};

export async function pullRuntimeImage({engine,runtime,channel='latest',exec=defaultExec}){
  if(!['docker','podman'].includes(engine)||!Object.hasOwn(registries,runtime)||!(channel==='latest'||versionPattern.test(channel)))throw Error('Invalid runtime image channel');
  const ref=registries[runtime]+':'+channel;
  await exec(engine,['pull',ref]);
  const remote=await inspect(engine,ref,exec);
  const version=remote.labels['org.opencontainers.image.version'];
  if(remote.labels['io.agent-os.runtime']!==runtime||remote.labels['io.agent-os.protocol']!=='1'||!versionPattern.test(version??'')||(channel!=='latest'&&version!==channel))throw Error('Incompatible registry image');
  if(runtime==='codex')return {image:remote.image,runtimeVersion:'codex-'+version};
  if(runtime==='antigravity')return installAntigravityRuntime({engine,baseImage:remote.image,exec});
  // GHCR publishes only the base; fetch the unmodified official Claude CLI
  // into a local image layer. No provider, GitHub or subscription token enters the build.
  const hash=remote.image.replace(/^sha256:/,'');
  const base='localhost/agent-os-claude-base:'+hash;
  const local='localhost/agent-os-claude:'+version+'-'+hash;
  try{
    const existing=await inspect(engine,local,exec);
    if(existing.labels['io.agent-os.base-id']===hash&&existing.labels['org.opencontainers.image.version']===version)return {image:existing.image,runtimeVersion:'claude-'+version};
  }catch{}
  await exec(engine,['tag',remote.image,base]);
  const dir=await mkdtemp(join(tmpdir(),'agent-os-runtime-'));
  try{
    await writeFile(join(dir,'Containerfile'),`FROM ${base}\nRUN npm install --global --no-audit --no-fund @anthropic-ai/claude-code@${version} && claude --version\nLABEL io.agent-os.base-id="${hash}"\nENTRYPOINT ["claude"]\n`,{mode:0o600});
    await exec(engine,['build','-f',join(dir,'Containerfile'),'-t',local,dir]);
    const image=await inspect(engine,local,exec);
    if(image.labels['io.agent-os.base-id']!==hash||image.labels['org.opencontainers.image.version']!==version)throw Error('Invalid local Claude image');
    return {image:image.image,runtimeVersion:'claude-'+version};
  }finally{await rm(dir,{recursive:true,force:true});}
}

// Build the vendor CLI locally from Google's official installer. The public
// image contains dependencies and Agent OS instructions only, never tokens.
export async function installAntigravityRuntime({engine,baseImage,exec=defaultExec}){
  if(!['docker','podman'].includes(engine)||!imageId.test(baseImage??''))throw Error('Invalid Antigravity base image');
  const hash=baseImage.replace(/^sha256:/,''),base='localhost/agent-os-antigravity-base:'+hash,local='localhost/agent-os-antigravity:'+hash;
  await exec(engine,['tag',baseImage,base]);
  const dir=await mkdtemp(join(tmpdir(),'agent-os-antigravity-'));
  try{
    await writeFile(join(dir,'Containerfile'),`FROM ${base}
RUN curl -fsSL https://antigravity.google/cli/install.sh -o /tmp/install-agy.sh && bash /tmp/install-agy.sh --skip-aliases --skip-path && install -m 755 /root/.local/bin/agy /usr/local/bin/agy && rm -rf /tmp/install-agy.sh /root/.local && agy --version
LABEL io.agent-os.base-id="${hash}"
`,{mode:0o600});
    await exec(engine,['build','--no-cache','-f',join(dir,'Containerfile'),'-t',local,dir]);
    const built=await inspect(engine,local,exec);
    if(built.labels['io.agent-os.base-id']!==hash)throw Error('Invalid local Antigravity image');
    const output=await exec(engine,['run','--rm','--entrypoint','agy',built.image,'--version']);
    const versions=output.match(/\b\d+\.\d+\.\d+\b/g);
    if(!versions||versions.length!==1)throw Error('Unable to verify Antigravity version');
    return {image:built.image,runtimeVersion:'antigravity-'+versions[0]};
  }finally{await rm(dir,{recursive:true,force:true});}
}

const validRuntime=(runtime,x)=>x&&imageId.test(x.image??'')&&new RegExp('^'+runtime+'-\\d+\\.\\d+\\.\\d+$').test(x.runtimeVersion??'');

// Shared synchronous-to-caller path for manual updates and daemon refreshes.
// Serialize writers across processes; the cache is visible only after a full pull.
export async function refreshRuntimeImage({root,runtime,engine,pull=pullRuntimeImage,waitSeconds=0}){
  if(!Object.hasOwn(registries,runtime))throw Error('Choose codex, claude or antigravity');
  await mkdir(root,{recursive:true,mode:0o700});
  const unlock=await acquireHostLock(join(root,'image-update.guard'),'Runtime image update already running',waitSeconds);
  try{
    const latest=await pull({engine,runtime});
    if(!validRuntime(runtime,latest))throw Error('Invalid downloaded runtime');
    const file=join(root,'image-update.json'),tmp=file+'.'+randomUUID();
    try{await writeFile(tmp,JSON.stringify(latest),{mode:0o600,flag:'wx'});await rename(tmp,file);}finally{await rm(tmp,{force:true});}
    return latest;
  }finally{await unlock();}
}

export function startImageUpdates({root,runtime,engine=process.env.AGENT_OS_CONTAINER_ENGINE??'podman',fallback,intervalMs=6*60*60_000,pull=pullRuntimeImage,log=console.error,enabled=process.env.AGENT_OS_IMAGE_UPDATES!=='0'}){
  const file=join(root,'image-update.json');
  let active=false,stopped=false;
  const valid=x=>validRuntime(runtime,x);
  async function refresh(){
    if(!enabled||active||stopped)return;
    active=true;
    try{
      const latest=await refreshRuntimeImage({root,runtime,engine,pull});
      log('Runtime image update available: '+latest.runtimeVersion);
    }catch{log('Runtime image refresh failed; retaining previous image');}finally{active=false;}
  }
  async function select(job){
    if(!uuid.test(job.sessionId??''))throw Error('Invalid session ID');
    // Keep an existing session on the exact image/version it began with.
    try{
      const state=JSON.parse(await readFile(join(root,job.sessionId,'state.json'),'utf8'));
      if(state.sessionId!==job.sessionId||(!valid(state)&&!(state.image===fallback.image&&state.runtimeVersion===fallback.runtimeVersion)))throw Error('Invalid pinned session image');
      return {image:state.image,runtimeVersion:state.runtimeVersion};
    }catch(e){if(e.code!=='ENOENT')throw e;}
    try{const cached=JSON.parse(await readFile(file,'utf8'));if(valid(cached))return cached;}catch{}
    return fallback;
  }
  const timer=enabled?setInterval(refresh,intervalMs):null;timer?.unref();
  if(enabled)void refresh();
  return {select,refresh,stop:()=>{stopped=true;if(timer)clearInterval(timer);}};
}

if(process.argv[1]?.endsWith('/image-updater.mjs')){
  try{
    const [runtime,requested,channel='latest']=process.argv.slice(2);
    const engine=detectEngine(requested).name;
    const r=runtime==='antigravity'&&channel.startsWith('local:')?await installAntigravityRuntime({engine,baseImage:channel.slice(6)}):await pullRuntimeImage({engine,runtime,channel});
    console.log(r.image+' '+r.runtimeVersion.slice(runtime.length+1));
  }catch{console.error('Registry image unavailable; use local build fallback');process.exitCode=1;}
}
