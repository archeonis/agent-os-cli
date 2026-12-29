#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hostCommands,hostMain,validateHostArgs} from '../host/runtime/host-cli.mjs';
import {detectEngine} from '../shared/runtime/container-engine.mjs';
import {updateCli,activateRelease} from '../host/runtime/cli-updater.mjs';

const VERSION=createRequire(import.meta.url)('../package.json').version;
const publicMcp='https://agent-os.archeonis.dev/mcp';
export const help=()=>`Agent OS CLI ${VERSION}

  agent-os connect [PROVIDER_ID] [--engine auto|docker|podman]
  agent-os disconnect
  agent-os enable codex|claude|antigravity --model MODEL_ID [--model MODEL_ID ...]
  agent-os disable codex|claude|antigravity
  agent-os models
  agent-os login codex|claude|antigravity
  agent-os login codex|antigravity --profile NAME
  agent-os update [cli|codex|claude|antigravity]
  agent-os start|stop|restart|status|logs
  agent-os refresh-daemon
  agent-os doctor [--engine auto|docker|podman]
  agent-os mcp [HTTPS_MCP_URL]
  agent-os --version

Copy the generated connect command from Agent OS Integrations.
One host daemon; tasks run in isolated containers using Docker or Podman.
Stable CLI releases and runtime images update automatically.
Wait for active work to finish before stopping or restarting the host.
MCP runs a stdio proxy with human OAuth authorization, not a provider credential.`;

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
export async function main(argv,{run=invoke,write=console.log,detect=detectEngine,runHost=hostMain,runUpdate=updateCli,activate=activateRelease}={}){
  const [command,...args]=argv;
  if(!command||command==='--help'||command==='help'){write(help());return 0;}
  if(command==='--version'){if(args.length)throw Error('Usage: agent-os --version');write(VERSION);return 0;}
  if(command==='update'&&(args.length===0||(args.length===1&&args[0]==='cli'))){await runUpdate();return 0;}
  if(command==='activate-release'){if(args.length!==1)throw Error('Internal installer activation');await activate(args[0]);return 0;}
  if(command==='doctor'){
    if(args.length!==0&&(args.length!==2||args[0]!=='--engine'||!['auto','podman','docker'].includes(args[1])))throw Error('Usage: agent-os doctor [--engine auto|docker|podman]');
    const e=detect(args[1]??'auto');write('Container engine ready: '+e.name);
    write('Host service manager: '+(process.platform==='darwin'?'launchd':'systemd user'));
    return 0;
  }
  if(command==='mcp'){
    if(args.length>1)throw Error('MCP accepts one optional HTTPS /mcp endpoint');
    const remoteArgs=mcpArguments(args[0]);
    const require=createRequire(import.meta.url);
    const packagePath=require.resolve('mcp-remote/package.json');
    const manifest=require(packagePath);
    const bin=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.['mcp-remote'];
    if(!bin)throw Error('MCP proxy executable not available');
    return run(process.execPath,[join(dirname(packagePath),bin),...remoteArgs]);
  }
  if(hostCommands.has(command)){validateHostArgs(argv);return runHost(argv);}
  throw Error('Unknown command; use agent-os --help');
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
  try{process.exitCode=await main(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}
}
