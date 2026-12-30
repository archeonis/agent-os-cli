import {syncDirectory} from './durable-directory.mjs';
import {spawn,execFile,execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir,readFile,rename,rm,rmdir,open,lstat,chmod,cp} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {telemetryNormalizer} from './telemetry.mjs';
import {detectEngine} from './container-engine.mjs';
import {acquireHostLock} from './host-lock.mjs';

// This is an on-host provider, not an API exposed to the Internet. The caller
// must authenticate Agent OS operations and resolve account/session ownership.
// A local provider is restricted to one consenting host user; multi-user
// credential brokerage and service registration belong to the control plane.
const id=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const imageRef=s=>typeof s==='string'&&s.length<=512&&/^[A-Za-z0-9][A-Za-z0-9./_:@-]*$/.test(s)&&!s.includes('..');
const hostEnv=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','XDG_RUNTIME_DIR','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','DBUS_SESSION_BUS_ADDRESS','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
function positive(v,min,max){if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)throw new Error('invalid resource limit');return v;}
async function dir(p){await mkdir(p,{recursive:true,mode:0o700});const st=await lstat(p);if(!st.isDirectory()||st.isSymbolicLink()||(typeof process.getuid==='function'&&st.uid!==process.getuid()))throw new Error('unsafe runtime directory');await chmod(p,0o700);}
async function readState(p){try{return JSON.parse(await readFile(p,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function writeState(p,state){
  const tmp=`${p}.${randomUUID()}.tmp`,f=await open(tmp,'wx',0o600);
  try{await f.writeFile(JSON.stringify(state)+'\n');await f.sync();}finally{await f.close();}
  try{await rename(tmp,p);await syncDirectory(resolve(p,'..'));}
  finally{await rm(tmp,{force:true});}
}
function runExit(program,args,stdio=['ignore','ignore','ignore']){
  return new Promise((resolve,reject)=>{const p=spawn(program,args,{env:hostEnv(),stdio,shell:false});p.once('error',()=>reject(new Error('Container engine unavailable')));p.once('close',code=>resolve(code));});
}
const operationDigest=input=>createHash('sha256').update(JSON.stringify(input)).digest('hex');
const containerPrefix=root=>`agent-os-${createHash('sha256').update(resolve(root)).digest('hex').slice(0,12)}-`;
export const containerName=(sessionId,root)=>containerPrefix(root)+sessionId;

// SELinux must stay enabled. Relabel only the two dedicated, private mounts,
// not the home directory, host credentials or Podman storage. Permissive
// hosts are labelled too so enabling enforcement later remains safe.
export function selinuxEnabled({hasEnforce=()=>existsSync('/sys/fs/selinux/enforce'),getEnforce=()=>execFileSync('getenforce',[],{encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore']})}={}){
  if(hasEnforce())return true;
  try{return /^(Enforcing|Permissive)$/i.test(getEnforce().trim());}catch{return false;}
}

// Recovery is a human-initiated login, never an attempt to kill an old
// container or reuse possibly rotated credentials. Include stopped containers
// because even they may be recoverable or still have a managed identity.
export async function assertNoManagedContainers(roots,{podman=process.env.AGENT_OS_CONTAINER_ENGINE??'podman',list=()=>new Promise((resolve,reject)=>{
  execFile(podman,['ps','--all','--format','{{.Names}}'],{env:hostEnv(),timeout:10000,maxBuffer:1024*1024},(err,out)=>err?reject(Error('Unable to verify Podman containers before recovery')):resolve(out));
})}={}){
  const prefixes=roots.map(containerPrefix);
  const names=(await list()).split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(names.some(name=>prefixes.some(prefix=>name.startsWith(prefix))))
    throw Error('A managed Podman container still exists; inspect and stop/remove it safely before recovery');
}

export function podmanArgs({engine='podman',rootless=false,name,workspace,codexHome,image,cpus=1,memoryMiB=4096,pidsLimit=512,uid=process.getuid?.(),gid=process.getgid?.(),selinux=false,interactive=false,agentOsMcp=false,runtime='codex',authRoot,managedCheckout=false,bootstrap=false},command){
  if(!imageRef(image)||!/^[a-z0-9-]+$/.test(name)||!Number.isInteger(uid)||!Number.isInteger(gid)||uid===0)throw new Error('valid image and non-root host identity required');
  if([workspace,codexHome].some(v=>typeof v!=='string'||!v.startsWith('/')||/[\x00-\x1f,:]/.test(v)))throw new Error('invalid mount path');
  positive(cpus,0.1,64); positive(memoryMiB,512,262144);positive(pidsLimit,64,8192);
  if(!['codex','claude','antigravity'].includes(runtime))throw Error('unknown runtime');
  if(runtime==='antigravity'&&(typeof authRoot!=='string'||!authRoot.startsWith('/')||/[\x00-\x1f,:]/.test(authRoot)))throw Error('invalid managed auth mount');
  if(!['podman','docker'].includes(engine))throw Error('Unknown container engine');
  if((managedCheckout||bootstrap)&&runtime!=='codex'||bootstrap&&!managedCheckout)throw Error('Invalid checkout container');
  const mount=(src,dst)=>`${src}:${dst}:rw${selinux?',Z':''}`;
  return ['run','--rm','--interactive',...(interactive?['--tty']:[]),'--name',name,
    '--pull=never','--log-driver=none',...(engine==='podman'?['--network=private','--pid=private','--userns=keep-id']:['--network=bridge']),'--ipc=private','--user',engine==='docker'&&rootless?'0:0':`${uid}:${gid}`,'--cap-drop=ALL','--security-opt=no-new-privileges',
    '--read-only','--tmpfs','/tmp:rw,nosuid,nodev,size=2g,mode=1777',
    '--cpus',String(cpus),'--memory',`${memoryMiB}m`,'--pids-limit',String(pidsLimit),
    '--volume',mount(workspace,'/workspace'),'--volume',mount(codexHome,runtime==='claude'?'/claude-state':runtime==='antigravity'?'/agy-state':'/codex-state'),
    ...(runtime==='antigravity'?['--volume',mount(authRoot,'/agy-auth')]:[]),
    '--workdir','/workspace',...(runtime==='antigravity'?['--env','HOME=/agy-state','--env','AGY_CLI_DISABLE_AUTO_UPDATE=true','--env','AGENT_OS_MCP_URL']:runtime==='claude'?['--env','HOME=/claude-state','--env','CLAUDE_CONFIG_DIR=/claude-state/.claude','--env','CLAUDE_CODE_OAUTH_TOKEN','--env','DISABLE_AUTOUPDATER=1','--env','ENABLE_TOOL_SEARCH=true','--env','CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1']:['--env',managedCheckout?'HOME=/codex-state/home':'HOME=/tmp','--env','CODEX_HOME=/codex-state',...(managedCheckout?['--env','PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/codex-state/home/.local/bin']:[])]),
    ...(agentOsMcp?['--env','AGENT_OS_MCP_TOKEN']:[]),
    '--entrypoint',bootstrap?'node':runtime==='antigravity'?'/opt/agent-os/agy-entrypoint':runtime==='claude'?'claude':'codex',image,...command];
}

export class LocalProvider {
  constructor({root,image,podman='podman',runtimeVersion='codex-0.175.0',model,runtime='codex',subscriptionToken,authRoot,loginProfile,createServer,engine=process.env.AGENT_OS_CONTAINER_ENGINE??'podman',resources={},selinux=selinuxEnabled(),spawnProcess=spawn,runPodman=runExit,onEvent=async()=>{},knownMcpTools=[],loadMcpCatalog,wakeTransport='provider'}){
    this.root=resolve(root);if(!imageRef(image))throw new Error('invalid image reference');
    if(!['codex','claude','antigravity'].includes(runtime)||runtime==='claude'&&(typeof subscriptionToken!=='string'||!/^sk-ant-oat[0-9]+-[A-Za-z0-9_-]{20,}$/.test(subscriptionToken)))throw Error('Claude subscription setup token required');
    if(runtime==='antigravity'&&(!authRoot||!loginProfile))throw Error('Managed Antigravity login required');
    if(typeof createServer!=='function')throw Error('runtime session factory required');
    if(wakeTransport!=='provider')throw Error('Managed provider requires a durable provider wake transport');
    if(!['podman','docker'].includes(engine))throw Error('Invalid configured engine');
    const engineInfo=engine==='docker'?detectEngine('docker'):(process.platform==='darwin'&&spawnProcess===spawn&&runPodman===runExit?detectEngine('podman'):{name:'podman',rootless:true});
    Object.assign(this,{image,model,podman:engine==='docker'?'docker':podman,engine,engineInfo,runtimeVersion,runtime,subscriptionToken,authRoot,loginProfile,createServer,resources,selinux,spawnProcess,runPodman,onEvent,knownMcpTools,loadMcpCatalog});
  }
  async #session(sessionId){
    if(!id(sessionId))throw new Error('invalid session ID');
    await dir(this.root);const base=join(this.root,sessionId);await dir(base);
    const workspace=join(base,'workspace'),codexHome=join(base,this.runtime);
    await dir(workspace);await dir(codexHome);
    return {base,workspace,codexHome,statePath:join(base,'state.json'),legacyLock:join(base,'execution.lock'),guard:join(base,'execution.guard'),name:containerName(sessionId,this.root)};
  }
  async #withLock(paths,fn){
    const release=await acquireHostLock(paths.guard,'session already active');
    try{
      // The old directory-based lock may survive a crash. Only retire it
      // after checking the actual container. Never recurse or remove other
      // files, and preserve the on-disk turn phase for the replay fence.
      try{
        const st=await lstat(paths.legacyLock);
        if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0)
          throw Error('Unsafe legacy session lock; operator recovery required');
        await this.#noContainer(paths.name);
        await rmdir(paths.legacyLock);
      }catch(e){if(e.code!=='ENOENT')throw e;}
      return await fn();
    }finally{await release();}
  }
  async #noContainer(name){
    if(this.engine==='docker'){
      const names=await new Promise((resolve,reject)=>execFile('docker',['ps','--all','--filter','name=^/'+name+'$','--format','{{.Names}}'],{env:hostEnv(),timeout:10000},(err,out)=>err?reject(Error('Unable to verify Docker container state')):resolve(out)));
      if(names.trim())throw Error('session container already exists');
      return;
    }
    const code=await this.runPodman(this.podman,['container','exists',name]);
    if(code===0)throw new Error('session container already exists');
    if(code!==1)throw new Error('unable to verify Podman container state');
  }
  #args(p,command,interactive=false,agentOsMcp=false,extra={}){return podmanArgs({...this.resources,engine:this.engine,rootless:this.engineInfo.rootless,name:p.name,workspace:p.workspace,codexHome:p.codexHome,image:this.image,selinux:this.selinux,interactive,agentOsMcp,runtime:this.runtime,authRoot:this.authRoot,...extra},command);}
  async login(sessionId){
    if(this.runtime!=='codex')throw Error('Use claude setup-token for Claude subscription authentication');
    const p=await this.#session(sessionId);
    return this.#withLock(p,async()=>{
      await this.#noContainer(p.name);
      // Explicit local human operation. Never read or copy the host ~/.codex.
      const code=await this.runPodman(this.podman,this.#args(p,['-c','cli_auth_credentials_store="file"','login','--device-auth'],true),'inherit');
      if(code!==0)throw new Error(`Codex device login exited with status ${code??'unknown'}; check the terminal output and ChatGPT device-code settings`);
    });
  }
  // Account-only process, with no task checkout, MCP grant or model turn.
  // Codex performs its native managed refresh inside the private account mount.
  async refreshAccount(sessionId){
    if(this.runtime!=='codex')throw Error('Codex account refresh required');
    const p=await this.#session(sessionId);
    return this.#withLock(p,async()=>{
      await this.#noContainer(p.name);
      const launcher=args=>this.spawnProcess(this.podman,this.#args(p,args),{stdio:['pipe','pipe','pipe'],env:hostEnv(),shell:false});
      const server=this.createServer({config:['cli_auth_credentials_store="file"'],launcher});
      try{
        await server.initialize();
        const result=await server.request('account/read',{refreshToken:true},{timeoutMs:60_000});
        if(result?.account?.type!=='chatgpt')throw Error('Managed Codex account refresh failed');
      }finally{
        await server.close();
        await this.#noContainer(p.name);
      }
    });
  }
  async run({sessionId,operationId,input,timeoutMs,mcp,kind,goal,checkout,accountAuth}){
    if(accountAuth&&this.runtime!=='codex')throw Error('Unexpected account authorization');
    if(mcp!==undefined){
      const u=new URL(mcp.url);
      if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname!=='/mcp'||!/^[A-Za-z0-9_-]{122}$/.test(mcp.token)||!mcp.token.startsWith('rp1_'))throw Error('invalid MCP operation credential');
    }
    if(timeoutMs!==undefined&&(!Number.isSafeInteger(timeoutMs)||timeoutMs<1000||timeoutMs>24*60*60_000))throw new Error('invalid turn timeout');
    if(!id(operationId)||!Array.isArray(input)||input.length!==1||input[0]?.type!=='text'||typeof input[0].text!=='string'||!input[0].text||Buffer.byteLength(input[0].text)>96_000)throw new Error('invalid local operation');
    const p=await this.#session(sessionId);const inputDigest=operationDigest((this.runtime!=='codex')?{input,kind}:input);
    return this.#withLock(p,async()=>{
      await this.#noContainer(p.name);
      if(accountAuth){
        // Never start an external-token worker with an old writable managed
        // credential store (including leftovers from interrupted legacy runs).
        try{await lstat(join(p.codexHome,'auth.json'));throw Error('Unexpected session credential file; local recovery required');}
        catch(error){if(error.code!=='ENOENT')throw error;}
      }
      const previous=await readState(p.statePath);
      if(previous&&(previous.sessionId!==sessionId||previous.runtimeVersion!==this.runtimeVersion||previous.image!==this.image))throw new Error('session runtime changed; explicit migration required');
      if(previous&&!['idle','new'].includes(previous.phase))throw new Error('previous operation uncertain; operator recovery required');
      const receipts=previous?.receipts??{};
      if(Object.hasOwn(receipts,operationId)){
        const receipt=receipts[operationId];if(receipt.inputDigest!==inputDigest)throw new Error('operation identity conflict');
        return {...receipt.result,replayed:true};
      }
      if((this.runtime!=='codex')&&((kind==='resume'&&!previous?.threadId)||(kind==='start'&&previous?.threadId)||!['start','resume'].includes(kind)))throw Error('Session lifecycle mismatch');
      if(Object.keys(receipts).length>=10000)throw new Error('session receipt capacity reached');
      if(this.runtime==='antigravity'&&!previous){
        // Seed only from the login-only profile, never from another task.
        await cp(join(this.loginProfile,'.gemini'),join(p.codexHome,'.gemini'),{recursive:true,force:false,errorOnExist:true});
      }
      const executionId=randomUUID();const state={sessionId,runtimeVersion:this.runtimeVersion,image:this.image,threadId:previous?.threadId??null,generation:(previous?.generation??0)+1,phase:'starting',operationId,executionId,receipts,...(previous?.checkout?{checkout:previous.checkout}:{})};
      await writeState(p.statePath,state);
      let server,deliveryFailure=false,turnIssued=false;let chain=Promise.resolve();
      const emit=event=>{chain=chain.then(()=>this.onEvent(event)).catch(()=>{deliveryFailure=true;});};
      const catalog=mcp&&this.loadMcpCatalog?await this.loadMcpCatalog(mcp).catch(()=>[]):[];
      const normalize=telemetryNormalizer({sessionId,executionId,knownMcpTools:catalog.length?catalog:this.knownMcpTools,runtime:this.runtime,model:this.model,previousUsage:previous?.usageBaseline,resumed:!!previous?.threadId});
      try{
        if(checkout){
          let preparation;
          try{
            preparation=await checkout.prepare(previous?.checkout);
            if(preparation){
              await dir(join(p.codexHome,'home'));
              const {containerScript,bound,...payload}=preparation;
              // Use the ordinary restricted container boundary, but not the
              // nested model shell sandbox. Secrets go only over stdin.
              const process=this.spawnProcess(this.podman,this.#args(p,['-e',containerScript],false,false,{managedCheckout:true,bootstrap:true}),{env:hostEnv(),stdio:['pipe','ignore','ignore'],shell:false});
              await new Promise((resolve,reject)=>{
                const timer=setTimeout(()=>{process.kill('SIGTERM');reject(Error('Checkout timed out'));},240000);
                process.once('error',()=>{clearTimeout(timer);reject(Error('Checkout container failed'));});
                process.stdin.on('error',()=>{});
                process.once('close',code=>{clearTimeout(timer);code===0?resolve():reject(Error('Checkout preflight failed'));});
                process.stdin.end(JSON.stringify(payload));
              });
              await this.#noContainer(p.name);
              state.checkout=bound;
            }
          }catch{
            // No model turn has run. Check the actual container before
            // declaring the operation failed and releasing the account.
            await this.#noContainer(p.name);
            if(preparation?.bound)await checkout.failed(preparation.bound);
            const receipt={status:'failed',code:'CHECKOUT_PREFLIGHT_FAILED',threadId:state.threadId,executionId,generation:state.generation};
            state.phase='idle';state.receipts[operationId]={inputDigest,result:receipt};
            await writeState(p.statePath,state);return receipt;
          }
        }
        const managedCheckout=this.runtime==='codex'&&!!state.checkout;
        const config=['cli_auth_credentials_store="file"','developer_instructions='+JSON.stringify("You are a task agent supervised by Agent OS. Use the Agent OS MCP tools as the authoritative source for task context, assignment, plan dependencies, acceptance criteria, project knowledge, communication and progress. Discover get_skill using native tool search; load agentos-core and agentos-execution, then the current task delegation. Load other module skills and references only when needed. If the registry is unavailable, fall back to get_agent_os_skill. Never invent completion evidence. Report progress and evidence through Agent OS and request human intervention when blocked or approval is needed. Use the Agent OS Git proxy when provided. Respect the assigned task and the container boundary; do not request host credentials or modify host configuration. Preserve session continuity and follow the current Agent OS skill over this general guidance. For wake subscriptions, follow agentos-automation. A delegated operation uses the durable AgentOS provider subscription and resumes the same logical session; never add a duplicate native MCP Events subscription or run your own poll loop for the same wake. Interactive hosts with native MCP Events support use their host subscription mechanism instead."),...(mcp?[
          'mcp_servers.agent-os.url='+JSON.stringify(mcp.url),
          'mcp_servers.agent-os.bearer_token_env_var="AGENT_OS_MCP_TOKEN"',
          'mcp_servers.agent-os.required=true',
          'shell_environment_policy.exclude=["AGENT_OS_MCP_TOKEN"]',
        ]:[])];
        const launcher=args=>this.spawnProcess(this.podman,this.#args(p,args,false,!!mcp,{managedCheckout}),{
          stdio:['pipe','pipe','pipe'],
          env:{...hostEnv(),...(mcp?{AGENT_OS_MCP_TOKEN:mcp.token,...(this.runtime==='antigravity'?{AGENT_OS_MCP_URL:mcp.url}:{})}:{}),
            ...(this.runtime==='claude'?{CLAUDE_CODE_OAUTH_TOKEN:this.subscriptionToken}:{})},shell:false});
        server=this.createServer({config,launcher,mcp,accountAuth});
        server.on('notification',message=>{if(!turnIssued&&message.method==='thread/tokenUsage/updated')return;const event=normalize(message);if(event)emit(event);});
        await server.initialize();
        state.threadId=await server.openThread({threadId:state.threadId,cwd:'/workspace',approvalPolicy:'on-request',sandbox:'workspace-write',...(this.model?{model:this.model}:{})});
        // Persist the provider-confirmed thread before issuing a turn. Never
        // replace a missing resumed thread with a newly created conversation.
        state.phase='running';await writeState(p.statePath,state);
        turnIssued=true;const result=await server.turn({threadId:state.threadId,input,timeoutMs,goal,...(managedCheckout?{sandboxPolicy:{type:'externalSandbox',networkAccess:'enabled'}}:{})});
        if(this.runtime==='antigravity'){if(!id(result.threadId)||state.threadId&&state.threadId!==result.threadId)throw Error('Antigravity conversation mismatch');state.threadId=result.threadId;}
        // Stop the actual container before marking the session reusable.
        await server.close();await this.#noContainer(p.name);await chain;
        if(deliveryFailure)throw new Error('telemetry delivery incomplete');
        const receipt={threadId:state.threadId,executionId,generation:state.generation,...result};
        state.usageBaseline=normalize.usageSnapshot();state.phase='idle';state.receipts[operationId]={inputDigest,result:receipt};
        await writeState(p.statePath,state);return receipt;
      }catch(e){
        await server?.close().catch(()=>{});await chain;
        // Even a lost response may have delivered the turn. No automatic replay.
        state.phase='uncertain';await writeState(p.statePath,state);throw e;
      }
    });
  }
  async status(sessionId){const p=await this.#session(sessionId);const state=await readState(p.statePath);return state?{sessionId,threadId:state.threadId,generation:state.generation,phase:state.phase,executionId:state.executionId}:null;}
}
