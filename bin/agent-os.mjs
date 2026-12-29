#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync,readdirSync,realpathSync,readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline/promises';

const VERSION=createRequire(import.meta.url)('../package.json').version;
const CLAUDE_VERSION='2.1.352';
import {refreshRuntimeImage} from '../shared/runtime/image-updater.mjs';
import {hostCommand,hostMain} from '../host/runtime/host-cli.mjs';
import {detectEngine} from '../shared/runtime/container-engine.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const runtimes=new Set(['codex','claude','antigravity']);
const defaultEnvironment=runtime=>runtime==='claude'?'claude-code':runtime==='antigravity'?'antigravity':'default';
const publicMcp='https://agent-os.archeonis.dev/mcp';
const configRoot=(runtime='claude',home=homedir())=>join(home,'.config',`agent-os-${runtime}-provider`);
export const help=()=>`Agent OS CLI ${VERSION}

  agent-os connect [PROVIDER_ID WSS_URL] [--engine auto|docker|podman]
  agent-os enable codex|claude|antigravity --model MODEL_ID [--model MODEL_ID ...]
  agent-os disable codex|claude|antigravity
  agent-os models
  agent-os start|stop|restart|status|logs

Legacy per-runtime registration (existing hosts): 
  agent-os connect codex [PROVIDER_ID WSS_URL ENVIRONMENT] [--engine auto|docker|podman]
  agent-os connect claude [PROVIDER_ID WSS_URL ENVIRONMENT] [--engine auto|docker|podman]
  agent-os connect antigravity [PROVIDER_ID WSS_URL ENVIRONMENT] [--engine auto|docker|podman]
  agent-os login codex|claude|antigravity [PROVIDER_ID]
  agent-os update codex
  agent-os update claude|antigravity [PROVIDER_ID]
  agent-os start|stop|restart|status|logs codex [PROVIDER_ID]
  agent-os start|stop|restart|status|logs claude|antigravity [PROVIDER_ID]
  agent-os doctor [--engine auto|docker|podman]
  agent-os list
  agent-os mcp [HTTPS_MCP_URL]
  agent-os --version

The daemon runs on the host. Tasks always run in isolated containers.
Auto selects rootless Podman first, otherwise local Docker. All three runtimes can coexist.
Wait for active work to finish before stopping or restarting a provider.
MCP runs a stdio proxy with human OAuth authorization, not a provider credential.`;

export function claudeRegistrations(root=configRoot()){
  if(!existsSync(root))return [];
  return readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()&&idPattern.test(e.name)&&existsSync(join(root,e.name,'provider.env'))).map(e=>e.name).sort();
}
export function nativeRegistrations(runtime,root=join(homedir(),'.config','agent-os-native-provider')){
  if(!existsSync(root)||!runtimes.has(runtime))return [];
  return readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()&&e.name.startsWith(runtime+'-')&&idPattern.test(e.name.slice(runtime.length+1))&&existsSync(join(root,e.name,'provider.env'))).map(e=>e.name.slice(runtime.length+1)).sort();
}
export function serviceUnit(runtime,id,registered=claudeRegistrations(configRoot(runtime)),native=nativeRegistrations(runtime),mode){
  if(!runtimes.has(runtime))throw Error('Choose codex, claude or antigravity');
  if(runtime==='codex'){
    if(id)throw Error('Codex uses a single local registration');
    return 'agent-os-provider.service';
  }
  if(!id&&registered.length===1)id=registered[0];
  if(!idPattern.test(id??''))throw Error('Specify the provider UUID (agent-os list)');
  return `agent-os-${runtime}-provider@${id}.service`;
}
export function connectArgs(runtime,values){
  if(!runtimes.has(runtime))throw Error('Choose codex, claude or antigravity');
  const [id,url,environment=defaultEnvironment(runtime),version=CLAUDE_VERSION]=values;
  if(!idPattern.test(id??'')||!/^wss:\/\/[a-z0-9]+\.execute-api\.eu-north-1\.amazonaws\.com\/provider$/.test(url??'')||!/^[a-zA-Z0-9._-]{1,80}$/.test(environment))throw Error('Invalid public provider registration fields');
  if(runtime==='antigravity'&&environment!=='antigravity')throw Error('Use an Antigravity provider registration');
  if(values.length>(runtime==='claude'?4:3)||runtime==='claude'&&!/^\d+\.\d+\.\d+$/.test(version))throw Error('Invalid runtime version or argument count');
  return runtime==='claude'?[id,url,environment,version]:[id,url,environment];
}
export function mcpArguments(url=publicMcp){
  const u=new URL(url);
  if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname!=='/mcp')throw Error('MCP URL must be an HTTPS /mcp endpoint without credentials');
  // Agent OS DCR requires native public PKCE clients and its workspace scope.
  const metadata={client_name:'Agent OS CLI',application_type:'native',token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],scope:'agent-os:workspace'};
  return [u.href,'--transport','http-only','--static-oauth-client-metadata',JSON.stringify(metadata)];
}
function invoke(program,args,{env=process.env}={}){
  return new Promise((resolve,reject)=>{
    const child=spawn(program,args,{stdio:'inherit',env,shell:false});
    child.once('error',()=>reject(Error(`Unable to start ${program}`)));
    child.once('close',(code,signal)=>resolve(code??(signal?1:0)));
  });
}
async function promptRegistration(runtime){
  if(!process.stdin.isTTY)throw Error('Supply public registration fields in noninteractive mode');
  const rl=createInterface({input:process.stdin,output:process.stderr});
  try{
    const id=(await rl.question('Provider UUID from Agent OS: ')).trim();
    const url=(await rl.question('Provider WebSocket URL: ')).trim();
    const env=(await rl.question(`Environment [${defaultEnvironment(runtime)}]: `)).trim();
    return [id,url,env||undefined];
  }finally{rl.close();}
}
export function updateTarget(runtime,id,home=homedir()){
  if(!runtimes.has(runtime))throw Error('Choose codex, claude or antigravity');
  if(runtime==='codex'&&id)throw Error('Codex uses a single local registration');
  if(runtime!=='codex'){
    if(!id){const ids=claudeRegistrations(configRoot(runtime,home));if(ids.length===1)id=ids[0];}
    if(!idPattern.test(id??''))throw Error('Specify the provider UUID (agent-os list)');
  }
  const config=runtime==='codex'?join(home,'.config','agent-os-provider','provider.env'):join(configRoot(runtime,home),id,'provider.env');
  if(!existsSync(config))throw Error('Connect this provider before updating its image');
  // Read only generated environment fields. Do not source executable shell code.
  const values=Object.fromEntries(readFileSync(config,'utf8').split(/\r?\n/).flatMap(line=>{
    const m=/^\s*(AGENT_OS_CONTAINER_ENGINE|AGENT_OS_LOCAL_ROOT|AGENT_OS_CLAUDE_ROOT|AGENT_OS_ANTIGRAVITY_ROOT|AGENT_OS_ANTIGRAVITY_IMAGE)=(.*)$/.exec(line);
    if(!m)return [];
    let v=m[2].trim();if((v.startsWith('"')&&v.endsWith('"'))||(v.startsWith("'")&&v.endsWith("'")))v=v.slice(1,-1);
    return [[m[1],v]];
  }));
  const stateRoot=runtime==='codex'?(values.AGENT_OS_LOCAL_ROOT||join(home,'.local','share','agent-os-runtime')):(values[`AGENT_OS_${runtime.toUpperCase()}_ROOT`]||join(home,'.local','share',`agent-os-${runtime}`,id));
  if(!stateRoot.startsWith('/'))throw Error('Provider state root must be absolute');
  return {root:resolve(stateRoot),engine:values.AGENT_OS_CONTAINER_ENGINE||'podman',runtime,...(runtime==='antigravity'?{image:values.AGENT_OS_ANTIGRAVITY_IMAGE}: {})};
}
export async function main(argv,{run=invoke,write=console.log,info=console.error,resolveUpdate=updateTarget,detect=detectEngine,update=refreshRuntimeImage}={}){
  if(hostCommand(argv,existsSync(join(homedir(),'.config','agent-os-host-provider','settings.json'))))return hostMain(argv);
  const [command,runtime,...raw]=argv;
  if(raw.includes('--native'))throw Error('Native agent execution is no longer supported');
  let engine='auto';
  const rest=[];
  for(let i=0;i<raw.length;i++){
    if(raw[i]==='--engine'){engine=raw[++i];if(!['auto','podman','docker'].includes(engine))throw Error('Choose auto, podman or docker');}
    else if(raw[i]!=='--container')rest.push(raw[i]);
  }
  if(!command||command==='--help'||command==='help'){write(help());return 0;}
  if(command==='--version'){write(VERSION);return 0;}
  if(command==='doctor'){
    const selected=runtime==='--engine'?raw[0]:runtime??engine;
    const e=detect(selected);write('Container engine ready: '+e.name);
    write('Host service manager: '+(process.platform==='darwin'?'launchd':'systemd user'));
    return 0;
  }
  if(command==='list'){
    if(existsSync(join(homedir(),'.config','agent-os-provider','provider.env')))write('codex (container)');
    for(const kind of ['claude','antigravity'])for(const id of claudeRegistrations(configRoot(kind)))write(`${kind} ${id} (container)`);
    for(const kind of runtimes)for(const id of nativeRegistrations(kind))write(`${kind} ${id} (legacy native; stop manually and reconnect using a new container provider)`);
    return 0;
  }
  if(command==='update'){
    if(rest.length>1||raw.includes('--engine'))throw Error('Usage: agent-os update codex|claude|antigravity [PROVIDER_ID]; uses the registered engine');
    const target=resolveUpdate(runtime,rest[0]);
    const selected=detect(target.engine).name;
    info('Downloading '+runtime+' runtime image now ('+selected+')…');
    const latest=await update({...target,engine:selected,waitSeconds:45*60});
    write('Ready: '+latest.runtimeVersion+' ('+latest.image+'). New sessions will use this image.');
    return 0;
  }
  if(command==='login'){
    if(rest.length>(runtime==='antigravity'?1:0))throw Error('Invalid login arguments');
    if(runtime==='antigravity'){const t=resolveUpdate(runtime,rest[0]);return run(process.execPath,[join(root,'antigravity','runtime','login.mjs'),t.root,t.engine,t.image]);}
    if(runtime==='codex')return run('bash',[join(root,'codex','scripts','resume-local-provider.sh')],{env:{...process.env,PATH:dirname(process.execPath)+':'+process.env.PATH}});
    if(runtime==='claude')return run('claude',['setup-token']);
    throw Error('Choose codex, claude or antigravity');
  }
  if(command==='connect'){
    if(!runtimes.has(runtime))throw Error('Choose codex, claude or antigravity');
    const values=rest.length?rest:await promptRegistration(runtime);
    const args=connectArgs(runtime,values);
    const script=join(root,runtime,'scripts',runtime==='codex'?'connect-local-provider.sh':`connect-${runtime}-provider.sh`);
    return run('bash',[script,...args],{env:{...process.env,AGENT_OS_CONTAINER_ENGINE:engine,PATH:dirname(process.execPath)+':'+process.env.PATH}});
  }
  if(command==='mcp'){
    if(rest.length)throw Error('MCP accepts one optional HTTPS /mcp endpoint');
    const args=mcpArguments(runtime);
    // Resolve the installed, pinned adapter without network installation or
    // shell expansion. Its stdio is untouched so MCP JSON-RPC is not corrupted.
    const require=createRequire(import.meta.url);
    const packagePath=require.resolve('mcp-remote/package.json');
    const manifest=require(packagePath);
    const bin=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.['mcp-remote'];
    if(!bin)throw Error('MCP proxy executable not available');
    return run(process.execPath,[join(dirname(packagePath),bin),...args]);
  }
  if(['start','stop','restart','status','logs'].includes(command)){
    if(rest.length>1)throw Error('At most one provider ID is allowed');
    const unit=serviceUnit(runtime,rest[0],undefined,undefined,'container');
    const id=runtime!=='codex'?unit.slice(`agent-os-${runtime}-provider@`.length,-'.service'.length):undefined;
    if(command==='stop'||command==='restart')info('Ensure any active Agent OS task has reached a safe turn boundary.');
    return run(process.execPath,[join(root,'shared','runtime','service-manager.mjs'),command,runtime,...(id?[id]:[])]);
  }
  throw Error('Unknown command; use agent-os --help');
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
  try{process.exitCode=await main(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}
}
