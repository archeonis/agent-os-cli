import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,copyFileSync,chmodSync,readdirSync,readFileSync,writeFileSync,lstatSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';

const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const root=fileURLToPath(new URL('../../',import.meta.url));
export function serviceSpec(runtime,id,{home=homedir(),uid=process.getuid(),platform=process.platform}={}){
  if(!['linux','darwin'].includes(platform))throw Error('Agent OS requires Linux or macOS');
  if(!['codex','host'].includes(runtime)&&(!['claude','antigravity'].includes(runtime)||!idPattern.test(id??'')))throw Error('Invalid provider');
  const codex=runtime==='codex',host=runtime==='host',single=codex||host;
  const unit=host?'agent-os-host-provider.service':codex?'agent-os-provider.service':`agent-os-${runtime}-provider@${id}.service`;
  const label=host?'dev.archeonis.agent-os.host':codex?'dev.archeonis.agent-os.codex':`dev.archeonis.agent-os.${runtime}.${id}`;
  const config=join(home,'.config',codex?'agent-os-provider':`agent-os-${runtime}-provider`,...(single?[]:[id]));
  const lib=join(home,'.local','lib',codex?'agent-os-provider':`agent-os-${runtime}-provider`,...(single?[]:[id]));
  const log=join(config,'provider.log');
  const plist=join(home,'Library','LaunchAgents',label+'.plist');
  return {runtime,id,platform,unit,label,config,lib,log,plist,domain:`gui/${uid}`,target:`gui/${uid}/${label}`,entry:join(lib,runtime,'runtime',codex?'provider-service-entry.mjs':`${runtime}-service-entry.mjs`)};
}
const xml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const str=s=>'<string>'+xml(s)+'</string>';
export function launchAgentPlist(s,node,path){
  const argv=[node,join(s.lib,'shared','runtime','provider-launch.mjs'),s.runtime,s.config,s.entry];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>
  <key>Label</key>${str(s.label)}
  <key>ProgramArguments</key><array>${argv.map(str).join('')}</array>
  <key>WorkingDirectory</key>${str(s.lib)}
  <key>EnvironmentVariables</key><dict><key>PATH</key>${str(path)}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key>${str(s.log)}
  <key>StandardErrorPath</key>${str(s.log)}
</dict></plist>\n`;
}
const systemdQuote=value=>'"'+value.replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/%/g,'%%').replace(/\$/g,'$$$$')+'"';
export function linuxUnit(template,node,path){
  return template.replace(/^ExecStart=.*$/m,()=> 'ExecStart='+systemdQuote(node)+' "'+template.match(/^ExecStart=(?:\/usr\/bin\/env node) (.+)$/m)[1]+'"')
    .replace('[Service]',()=> '[Service]\nEnvironment='+systemdQuote('PATH='+path));
}
const execute=(bin,args,inherit=false)=>execFileSync(bin,args,{encoding:'utf8',stdio:inherit?'inherit':['ignore','pipe','pipe']});
function succeeds(run,bin,args){try{run(bin,args);return true;}catch{return false;}}
function privateDirectory(path){mkdirSync(path,{recursive:true,mode:0o700});const st=lstatSync(path);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid())throw Error('Unsafe provider directory');chmodSync(path,0o700);}
export function manageService(action,runtime,id,{platform=process.platform,home=homedir(),uid=process.getuid(),run=execute,source=root,node=process.execPath,path=process.env.PATH??'/usr/bin:/bin'}={}){
  const s=serviceSpec(runtime,id,{platform,home,uid});
  const linux=platform==='linux';
  const ctl=(args,inherit=false)=>run(linux?'systemctl':'launchctl',linux?['--user',...args]:args,inherit);
  const loaded=()=>linux?!['inactive','failed','unknown'].includes(String(ctl(['is-active',s.unit])).trim()):succeeds(run,'launchctl',['print',s.target]);
  const active=()=>{if(!linux)return loaded();try{return loaded();}catch(e){const state=String(e.stdout??'').trim();if(['inactive','failed','unknown'].includes(state)||e.status===3||e.status===4)return false;throw e;}};
  if(action==='check'){
    ctl(linux?['show-environment']:['print',s.domain]);
    if(linux&&!succeeds(run,'flock',['--version']))throw Error('Install util-linux (flock) first');
    if(!linux&&!existsSync(join(source,'shared','runtime','agent-os-flock')))throw Error('Install the macOS binary release, or run npm run build:lock');
    return 0;
  }
  if(action==='is-active')return active();
  if(action==='state'){console.log(active()?'active':'inactive');return 0;}
  if(action==='install'){
    if(active())throw Error('Finish active tasks and stop the provider before replacing service files');
    privateDirectory(s.config);privateDirectory(s.lib);
    for(const relative of [...(runtime==='host'?['host/runtime','codex/runtime','claude/runtime','antigravity/runtime']:[s.runtime+'/runtime']),'shared/runtime']){
      const from=join(source,relative),to=join(s.lib,relative);privateDirectory(to);
      for(const name of readdirSync(from).filter(n=>n.endsWith('.mjs')||n==='agent-os-flock')){
        const f=join(to,name);copyFileSync(join(from,name),f);chmodSync(f,name==='agent-os-flock'?0o755:0o644);
      }
    }
    if(runtime==='host'){
      // Bind the running daemon version to the release actually copied, not
      // the current symlink (which may change while this daemon is draining).
      const version=JSON.parse(readFileSync(join(source,'package.json'),'utf8')).version;
      if(typeof version!=='string'||!/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version))throw Error('Invalid CLI version');
      writeFileSync(join(s.lib,'cli-version.json'),JSON.stringify({version}),{mode:0o600});
    }
    if(linux){
      const units=join(home,'.config','systemd','user');mkdirSync(units,{recursive:true,mode:0o700});
      const name=['codex','host'].includes(runtime)?s.unit:`agent-os-${runtime}-provider@.service`;
      writeFileSync(join(units,name),linuxUnit(readFileSync(join(source,runtime,'systemd',name),'utf8'),node,path),{mode:0o644});
      ctl(['daemon-reload']);
    }else{
      mkdirSync(dirname(s.plist),{recursive:true,mode:0o700});
      if(!existsSync(s.log))writeFileSync(s.log,'',{mode:0o600,flag:'wx'});
      const log=lstatSync(s.log);if(!log.isFile()||log.isSymbolicLink()||log.uid!==uid||(log.mode&0o077)!==0)throw Error('Unsafe local service log');
      writeFileSync(s.plist,launchAgentPlist(s,node,path),{mode:0o600});
      run('plutil',['-lint',s.plist]);
    }
    return 0;
  }
  if(linux){
    if(action==='start'||action==='enable')ctl(['enable','--now',s.unit],true);
    else if(action==='stop')ctl(['disable','--now',s.unit],true);
    else if(action==='restart')ctl(['restart',s.unit],true);
    else if(action==='status')ctl(['status',s.unit,'--no-pager'],true);
    else if(action==='logs')run('journalctl',['--user','-u',s.unit,'-n','100','--no-pager'],true);
    else throw Error('Unsupported service action');
  }else{
    if(action==='start'||action==='enable'){
      if(!existsSync(s.plist))throw Error('Connect this provider first');
      ctl(['enable',s.target]);if(!active())ctl(['bootstrap',s.domain,s.plist]);else ctl(['kickstart',s.target]);
    }else if(action==='stop'){
      // Explicit disable persists across login; bootout terminates the registered process.
      ctl(['disable',s.target]);if(active())ctl(['bootout',s.target]);
    }else if(action==='restart'){
      if(active())ctl(['kickstart','-k',s.target]);else{ctl(['enable',s.target]);ctl(['bootstrap',s.domain,s.plist]);}
    }else if(action==='status')ctl(['print',s.target],true);
    else if(action==='logs')run('tail',['-n','100',s.log],true);
    else throw Error('Unsupported service action');
  }
  return 0;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{process.exitCode=manageService(...process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}
}
