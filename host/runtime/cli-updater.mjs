import {spawn} from 'node:child_process';
import {lstat,mkdir,readFile,readlink,rename,symlink,rm,writeFile} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {acquireHostLock} from '../../shared/runtime/host-lock.mjs';

const source=fileURLToPath(new URL('../../',import.meta.url));
const releasesApi='https://api.github.com/repos/archeonis/agent-os-cli/releases/latest';
const digestPattern=/^[0-9a-f]{64}$/;
const versionPattern=/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
export function compareVersions(a,b){
  if(!versionPattern.test(a)||!versionPattern.test(b))throw Error('Stable semantic versions required');
  const x=a.split('.').map(BigInt),y=b.split('.').map(BigInt);
  for(let i=0;i<3;i++){if(x[i]>y[i])return 1;if(x[i]<y[i])return -1;}return 0;
}
export function installationPaths(home=homedir()){
  const base=join(home,'.local','lib','agent-os-cli');
  return {base,releases:join(base,'releases'),bin:join(home,'.local','bin','agent-os')};
}
async function privateDir(path){
  await mkdir(path,{recursive:true,mode:0o700});
  const st=await lstat(path);
  if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o022))throw Error('Unsafe CLI installation directory');
}
async function releaseAt(root){
  const st=await lstat(root);
  if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o022))throw Error('Unsafe CLI release directory');
  const version=JSON.parse(await readFile(join(root,'package.json'),'utf8')).version;
  if(!versionPattern.test(version))throw Error('Invalid installed CLI version');
  return {root,version,bin:join(root,'bin','agent-os'),node:join(root,'node','node')};
}
export async function currentInstallation(home=homedir()){
  const {bin,releases}=installationPaths(home);
  let link;
  try{const st=await lstat(bin);if(!st.isSymbolicLink()||st.uid!==process.getuid())throw Error('CLI path is not a managed release symlink');link=await readlink(bin);}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
  const root=dirname(dirname(link));
  if(dirname(root)!==releases||!digestPattern.test(root.split('/').at(-1))||link!==join(root,'bin','agent-os'))throw Error('CLI symlink is outside managed releases');
  return releaseAt(root);
}
export function parseLatestRelease(data,platform=process.platform,arch=process.arch){
  if(!['linux','darwin'].includes(platform)||!['x64','arm64'].includes(arch))throw Error('Unsupported CLI update platform');
  if(!data||data.draft!==false||data.prerelease!==false||typeof data.tag_name!=='string'||!data.tag_name.startsWith('v')||!versionPattern.test(data.tag_name.slice(1)))throw Error('Invalid stable release metadata');
  const name='agent-os-'+platform+'-'+(arch==='x64'?'amd64':arch)+'.tar.gz';
  for(const expected of [name,name+'.sha256']){
    if(!Array.isArray(data.assets)||data.assets.filter(a=>a.name===expected&&a.state==='uploaded').length!==1)throw Error('Incomplete stable CLI release');
  }
  return {tag:data.tag_name,version:data.tag_name.slice(1)};
}
function invoke(program,args){
  return new Promise((ok,fail)=>{
    const child=spawn(program,args,{stdio:'inherit',shell:false});
    child.once('error',fail);child.once('close',(code,signal)=>code===0?ok():fail(Error('CLI update command failed: '+(signal??code))));
  });
}
export async function updateCli({home=homedir(),fetcher=fetch,run=invoke,log=console.log}={}){
  const current=await currentInstallation(home);
  if(!current)throw Error('Install the official Agent OS binary release before enabling updates');
  const response=await fetcher(releasesApi,{redirect:'error',headers:{Accept:'application/vnd.github+json','User-Agent':'AgentOS-CLI-Updater'},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('Stable release lookup unavailable ('+response.status+')');
  const raw=await response.text();if(raw.length>1024*1024)throw Error('Invalid release metadata size');
  const latest=parseLatestRelease(JSON.parse(raw));
  if(compareVersions(latest.version,current.version)<=0){log('Agent OS CLI '+current.version+' is current.');return false;}
  // Use the installer shipped in the currently trusted release, not a mutable
  // script downloaded from main. The exact stable tag pins both asset URLs.
  await run('sh',[join(current.root,'scripts/install.sh'),'--tag',latest.tag]);
  return true;
}
const xml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const quote=s=>'"'+s.replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/%/g,'%%').replace(/\$/g,'$$$$')+'"';
export function updateScheduleSpec(home=homedir(),platform=process.platform,path=process.env.PATH??'/usr/bin:/bin'){
  const p=installationPaths(home),bin=p.bin;
  path=[...new Set((path+':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(Boolean))].join(':');
  if(platform==='linux')return {
    service:'[Unit]\nDescription=Update Agent OS CLI from the stable release\n[Service]\nType=oneshot\nUMask=0077\nTimeoutStartSec=25min\nEnvironment='+quote('PATH='+path)+'\nExecStart='+quote(bin)+' update cli\n',
    timer:'[Unit]\nDescription=Check Agent OS CLI for stable releases\n[Timer]\nOnCalendar=hourly\nRandomizedDelaySec=600\nPersistent=true\n[Install]\nWantedBy=timers.target\n',
  };
  if(platform==='darwin')return {plist:'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>dev.archeonis.agent-os.cli-update</string><key>ProgramArguments</key><array><string>'+xml(bin)+'</string><string>update</string><string>cli</string></array><key>EnvironmentVariables</key><dict><key>PATH</key><string>'+xml(path)+'</string></dict><key>StartInterval</key><integer>3600</integer><key>Umask</key><integer>63</integer><key>StandardOutPath</key><string>'+xml(join(p.base,'update.log'))+'</string><key>StandardErrorPath</key><string>'+xml(join(p.base,'update.log'))+'</string></dict></plist>\n'};
  throw Error('Unsupported CLI update platform');
}
async function atomicWrite(file,data){
  const temporary=file+'.'+randomUUID();
  try{await writeFile(temporary,data,{mode:0o600,flag:'wx'});await rename(temporary,file);}finally{await rm(temporary,{force:true});}
}
export async function installUpdateSchedule({home=homedir(),platform=process.platform,uid=process.getuid(),run=invoke}={}){
  const spec=updateScheduleSpec(home,platform);
  if(platform==='linux'){
    const dir=join(home,'.config','systemd','user');await mkdir(dir,{recursive:true,mode:0o700});
    await atomicWrite(join(dir,'agent-os-cli-update.service'),spec.service);
    await atomicWrite(join(dir,'agent-os-cli-update.timer'),spec.timer);
    await run('systemctl',['--user','daemon-reload']);
    await run('systemctl',['--user','enable','--now','agent-os-cli-update.timer']);
  }else{
    const p=installationPaths(home);await privateDir(p.base);
    const dir=join(home,'Library','LaunchAgents');await mkdir(dir,{recursive:true,mode:0o700});
    const label='dev.archeonis.agent-os.cli-update',target='gui/'+uid+'/'+label,file=join(dir,label+'.plist');
    const log=join(p.base,'update.log');try{await writeFile(log,'',{mode:0o600,flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
    const stat=await lstat(log);if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==uid||(stat.mode&0o077)!==0)throw Error('Unsafe update log');
    await atomicWrite(file,spec.plist);
    await run('plutil',['-lint',file]);
    await run('launchctl',['enable',target]);
    // Do not boot out the updater while it is installing its own successor.
    let loaded=true;try{await run('launchctl',['print',target]);}catch{loaded=false;}
    if(!loaded)await run('launchctl',['bootstrap','gui/'+uid,file]);
  }
}
// Called only by the verified installer from its private staging directory.
// The process lock covers promotion, daemon refresh and symlink publication.
export async function activateRelease(digest,{home=homedir(),stage=source,run=invoke,schedule=installUpdateSchedule,lock=acquireHostLock,log=console.log}={}){
  if(!digestPattern.test(digest))throw Error('Invalid verified release digest');
  const paths=installationPaths(home);stage=resolve(stage);
  if(dirname(stage)!==paths.releases||!/^\.install\.[A-Za-z0-9]+$/.test(stage.split('/').at(-1)))throw Error('Activation requires a managed staging directory');
  await privateDir(paths.base);await privateDir(paths.releases);await mkdir(dirname(paths.bin),{recursive:true,mode:0o700});
  const unlock=await lock(join(paths.base,'update.guard'),'Another CLI update is already running');
  const link=join(dirname(paths.bin),'.agent-os-'+randomUUID());
  try{
    const proposed=await releaseAt(stage),previous=await currentInstallation(home);
    if(previous&&compareVersions(proposed.version,previous.version)<=0){
      await schedule({home});log('Agent OS CLI '+previous.version+' is already installed.');return previous;
    }
    const target=join(paths.releases,digest);
    let next;
    try{next=await releaseAt(target);if(next.version!==proposed.version)throw Error('Release cache version mismatch');}
    catch(e){if(e.code!=='ENOENT')throw e;await rename(stage,target);next=await releaseAt(target);}
    await symlink(next.bin,link); // Prepare publication before stopping a host.
    await run(next.bin,['refresh-daemon']);
    try{await rename(link,paths.bin);}
    catch(e){
      // A rare filesystem failure after refresh must not leave the old symlink
      // pointing at a different daemon version. Refresh safely back if possible.
      if(previous)await run(previous.bin,['refresh-daemon']);
      throw e;
    }
    await schedule({home});
    log('Installed Agent OS CLI '+next.version+'; automatic stable updates enabled.');
    return next;
  }finally{await rm(link,{force:true});await unlock();}
}
