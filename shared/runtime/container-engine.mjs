import {execFileSync} from 'node:child_process';
export const engineEnv=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','XDG_RUNTIME_DIR','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','DBUS_SESSION_BUS_ADDRESS'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
export function detectEngine(request='auto',{exec=(bin,args)=>execFileSync(bin,args,{env:engineEnv(),encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']})}={}){
  if(!['auto','podman','docker'].includes(request))throw Error('Choose auto, podman or docker');
  for(const name of request==='auto'?['podman','docker']:[request]){
    try{
      if(name==='podman'){
        if(exec(name,['info','--format','{{.Host.Security.Rootless}}']).trim()!=='true')throw Error('Rootless Podman required');
        return {name,rootless:true};
      }
      const endpoint=exec(name,['context','inspect','--format','{{.Endpoints.docker.Host}}']).trim();
      if(!endpoint.startsWith('unix:///'))throw Error('Local Docker Unix socket required');
      const security=JSON.parse(exec(name,['info','--format','{{json .SecurityOptions}}']));
      if(!Array.isArray(security)||security.some(s=>s.includes('name=userns')))throw Error('Docker userns-remap unsupported');
      return {name,rootless:security.some(s=>s.includes('name=rootless'))};
    }catch{}
  }
  throw Error('No supported local container engine available; install rootless Podman or local Docker');
}
if(process.argv[1]?.endsWith('/container-engine.mjs')){
  try{const e=detectEngine(process.argv[2]??'auto');console.log(e.name+' '+(e.rootless?'1':'0'));}
  catch(e){console.error(e.message);process.exitCode=1;}
}
