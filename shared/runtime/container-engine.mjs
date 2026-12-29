import {execFileSync} from 'node:child_process';
export const engineEnv=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','XDG_RUNTIME_DIR','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','DBUS_SESSION_BUS_ADDRESS','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
export function detectEngine(request='auto',{platform=process.platform,exec=(bin,args)=>execFileSync(bin,args,{env:engineEnv(),encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']})}={}){
  if(!['auto','podman','docker'].includes(request))throw Error('Choose auto, podman or docker');
  for(const name of request==='auto'?['podman','docker']:[request]){
    try{
      if(name==='podman'){
        if(platform==='darwin'){
          const connections=JSON.parse(exec(name,['system','connection','list','--format','json']));
          const selected=connections.find(c=>c.Default===true&&c.IsMachine===true);
          if(!selected)throw Error('Select a local Podman Machine connection');
          const uri=new URL(selected.URI);
          if(uri.protocol!=='ssh:'||!['127.0.0.1','localhost','[::1]'].includes(uri.hostname))throw Error('Remote Podman is unsupported');
          if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(selected.Name??''))throw Error('Invalid machine name');
          const machines=JSON.parse(exec(name,['machine','inspect',selected.Name]));
          if(!machines.some(m=>m.State==='running'&&m.Rootful===false&&String(m.SSHConfig?.Port)===uri.port&&m.SSHConfig?.RemoteUsername===uri.username&&m.SSHConfig?.IdentityPath===selected.Identity))throw Error('Start the matching rootless Podman Machine');
        }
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
  throw Error(platform==='darwin'?'No supported local container engine available. Install and start Docker Desktop (https://docs.docker.com/desktop/setup/install/mac-install/) or Podman (https://podman.io/docs/installation); for Podman run podman machine init (first time) and podman machine start. Select a local rootless machine.':'No supported local container engine available. Install and start Docker Engine (https://docs.docker.com/engine/install/) or rootless Podman (https://podman.io/docs/installation). Check your local socket permissions.');
}
if(process.argv[1]?.endsWith('/container-engine.mjs')){
  try{const e=detectEngine(process.argv[2]??'auto');console.log(e.name+' '+(e.rootless?'1':'0'));}
  catch(e){console.error(e.message);process.exitCode=1;}
}
