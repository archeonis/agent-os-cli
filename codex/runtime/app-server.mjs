import {spawn} from 'node:child_process';
import {EventEmitter, once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {approvalMethods,approvalDescriptor,approvalResponse,toolApproval} from './runtime-approval.mjs';

// Only the app-server stdin carries access tokens; never forward broker
// objects, refresh tokens, account notifications, or raw RPC error messages.
function accessOnly(value){
  if(typeof value?.accessToken!=='string'||!value.accessToken||typeof value.chatgptAccountId!=='string'||!value.chatgptAccountId)
    throw Error('Invalid Codex access authorization');
  return {accessToken:value.accessToken,chatgptAccountId:value.chatgptAccountId,chatgptPlanType:null};
}

// A protocol client, not a public HTTP server. The child receives only explicitly
// selected environment variables. Never inherit the supervisor's AWS credentials.
export class AppServer extends EventEmitter {
  #accountAuth; #accountId; #refreshing; #refreshIds=new Set();
  #child; #pending = new Map(); #next = 1; #closed = false;
  #buffer = Buffer.alloc(0); #maxLine; #timeout; #agentOsMcp; #activeThread; #activeTurn; #reviewApproval; #serverApprovals=new Map(); #fileChanges=new Map();
  constructor({executable = 'codex', cwd, codexHome, home, env = {}, config = [], launcher, agentOsMcp = false, reviewApproval, accountAuth, timeoutMs = 30_000, maxLineBytes = 16 * 1024 * 1024}) {
    super(); this.#maxLine = maxLineBytes; this.#timeout = timeoutMs; this.#agentOsMcp = agentOsMcp === true; this.#reviewApproval=reviewApproval; this.#accountAuth=accountAuth;
    if (!launcher && (!cwd || !codexHome || !home)) throw new Error('explicit runtime paths required');
    const inherited = Object.fromEntries(['PATH','LANG','LC_ALL','SSL_CERT_FILE','SSL_CERT_DIR','NODE_EXTRA_CA_CERTS'].filter(k => process.env[k]).map(k => [k,process.env[k]]));
    const args=['app-server','--listen','stdio://',...config.flatMap(v=>['-c',v])];
    this.#child = launcher ? launcher(args) : spawn(executable,args,{
      cwd, env: {...inherited,...env,HOME:home,CODEX_HOME:codexHome}, stdio:['pipe','pipe','pipe'], shell:false,
    });
    this.#child.stderr.resume(); // No raw provider diagnostics or credentials in logs.
    this.#child.stdin.on('error',()=>this.#fail('app-server stdin closed'));
    this.#child.once('error',()=>this.#fail('app-server spawn failed'));
    this.#child.once('exit',()=>this.#fail('app-server exited'));
    this.#child.stdout.on('data', chunk => {
      try { this.#consume(chunk); } catch { this.#fail('invalid app-server protocol'); this.#child.kill('SIGKILL'); }
    });
  }
  #fail(message) {
    if (this.#closed) return;
    this.#closed = true; this.#cancelApprovals();
    for (const {reject,timer} of this.#pending.values()) { clearTimeout(timer); reject(new Error(message)); }
    this.#pending.clear(); this.emit('closed',new Error(message));
  }
  #consume(chunk) {
    this.#buffer = Buffer.concat([this.#buffer,chunk]);
    let end;
    while ((end=this.#buffer.indexOf(10))>=0) {
      if (end>this.#maxLine) throw new Error('line limit');
      const line=this.#buffer.subarray(0,end).toString('utf8'); this.#buffer=this.#buffer.subarray(end+1);
      if (line.trim()) this.#receive(JSON.parse(line));
    }
    if (this.#buffer.length>this.#maxLine) throw new Error('line limit');
  }
  #send(message) { if (this.#closed) throw new Error('app-server closed'); this.#child.stdin.write(JSON.stringify(message)+'\n'); }
  #receive(message) {
    if (typeof message?.method==='string') {
      if (message.id!==undefined) {
        this.#handleServerRequest(message);
      } else {
        const p=message.params;
        if(p?.threadId===this.#activeThread&&(!this.#activeTurn||!p.turnId||p.turnId===this.#activeTurn)){
          if(message.method==='item/started'&&p.item?.type==='fileChange'&&typeof p.item.id==='string'&&this.#fileChanges.size<64)
            this.#fileChanges.set(p.item.id,p.item.changes);
          if(message.method==='serverRequest/resolved'){
            const approval=this.#serverApprovals.get(p.requestId);
            if(approval){approval.abort();this.#serverApprovals.delete(p.requestId);}
          }
          if(message.method==='turn/completed')this.#cancelApprovals();
        }
        if(!message.method.startsWith('account/'))this.emit('notification',message);
      }
      return;
    }
    const pending=this.#pending.get(message?.id);
    if (!pending) return;
    this.#pending.delete(message.id); clearTimeout(pending.timer);
    if (message.error!==undefined || !Object.hasOwn(message,'result')) pending.reject(new Error(`RPC failed: ${pending.method}`));
    else pending.resolve(message.result);
  }
  #cancelApprovals(){
    for(const controller of this.#serverApprovals.values())controller.abort();
    this.#serverApprovals.clear(); this.#fileChanges.clear();
  }
  #handleServerRequest(message){
    const {id,method,params:p}=message;
    if(method==='account/chatgptAuthTokens/refresh'){
      this.#handleRefresh(id,p);return;
    }
    if(!approvalMethods.has(method)){
      this.#send({id,error:{code:-32601,message:'Server request not supported by this runtime'}});
      this.emit('serverRequest',{method});return;
    }
    const matches=!!this.#activeThread&&p?.threadId===this.#activeThread&&(!this.#activeTurn||!p.turnId||this.#activeTurn===p.turnId);
    // Agent OS is the trusted, operation-scoped server. This grants no
    // permanent approval or additional sandbox permission.
    if(matches&&this.#agentOsMcp&&method==='mcpServer/elicitation/request'&&p.serverName==='agent-os'&&toolApproval(p)&&
       !p._meta.codex_strict_auto_review&&!p._meta.codex_sensitive_action){
      this.#send({id,result:approvalResponse(method,true,p)});
      this.emit('serverRequest',{method,disposition:'accepted'});return;
    }
    const descriptor=matches?approvalDescriptor(method,p,p?.changes??this.#fileChanges.get(p?.itemId)):null;
    if(!descriptor||!this.#reviewApproval||this.#serverApprovals.size>=16){
      this.#send({id,result:approvalResponse(method,false,p)});
      this.emit('serverRequest',{method,disposition:'declined'});return;
    }
    // A duplicated or cancelled server request never gets a second decision.
    if(this.#serverApprovals.has(id))return;
    const controller=new AbortController();this.#serverApprovals.set(id,controller);
    Promise.resolve().then(()=>this.#reviewApproval(descriptor,controller.signal)).catch(()=>false).then(approved=>{
      if(this.#closed||controller.signal.aborted||this.#serverApprovals.get(id)!==controller)return;
      this.#serverApprovals.delete(id);
      this.#send({id,result:approvalResponse(method,approved===true,p)});
      this.emit('serverRequest',{method,disposition:approved===true?'accepted':'declined'});
    }).catch(()=>this.#fail('Runtime approval response failed'));
  }
  #handleRefresh(id,params){
    const failure=()=>{if(!this.#closed)this.#send({id,error:{code:-32603,message:'Codex account refresh unavailable'}});};
    if(!this.#accountAuth||!this.#accountId||params?.reason!=='unauthorized'||
       (params.previousAccountId!=null&&params.previousAccountId!==this.#accountId)){
      failure();return;
    }
    if(this.#refreshIds.has(id))return;
    if(this.#refreshIds.size>=16){failure();return;}
    this.#refreshIds.add(id);
    if(!this.#refreshing){
      const refresh=Promise.resolve().then(()=>this.#accountAuth.refresh({reason:'unauthorized',previousAccountId:this.#accountId})).then(accessOnly).then(value=>{
        if(value.chatgptAccountId!==this.#accountId)throw Error('Codex account mismatch');
        return value;
      });
      this.#refreshing=refresh;
      refresh.finally(()=>{if(this.#refreshing===refresh)this.#refreshing=undefined;}).catch(()=>{});
    }
    this.#refreshing.then(result=>{if(!this.#closed)this.#send({id,result});},failure)
      .catch(()=>this.#fail('Codex account response failed')).finally(()=>this.#refreshIds.delete(id));
  }
  request(method, params={}, {timeoutMs=this.#timeout}={}) {
    if (this.#closed) return Promise.reject(new Error('app-server closed'));
    const id=this.#next++;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.#pending.delete(id); reject(new Error(`RPC timed out: ${method}`));},timeoutMs);
      this.#pending.set(id,{resolve,reject,timer,method});
      try { this.#send({id,method,params}); } catch (e) {clearTimeout(timer);this.#pending.delete(id);reject(e);}
    });
  }
  async initialize() {
    const result=await this.request('initialize',{clientInfo:{name:'agent_os_codex_bridge',title:'Agent OS Runtime',version:'0.3.0'},...(this.#accountAuth?{capabilities:{experimentalApi:true}}:{})});
    this.#send({method:'initialized',params:{}});
    if(this.#accountAuth){
      const access=accessOnly(await this.#accountAuth.credentials());
      this.#accountId=access.chatgptAccountId;
      const login=await this.request('account/login/start',{type:'chatgptAuthTokens',...access});
      if(login?.type!=='chatgptAuthTokens')throw Error('External Codex account login not confirmed');
    }
    return result;
  }
  async openThread({threadId, cwd, ...params}) {
    if ('ephemeral' in params || 'path' in params || 'history' in params) throw new Error('unsupported thread overrides');
    const result=await this.request(threadId?'thread/resume':'thread/start',threadId?{...params,threadId,cwd,excludeTurns:true}:{...params,cwd,ephemeral:false});
    const actual=result?.thread?.id;
    if(params.model&&result?.model&&result.model!==params.model)throw Error("Codex selected an unexpected model");
    if(typeof actual!=='string'||!actual||(threadId&&actual!==threadId)) throw new Error('thread identity mismatch');
    return actual;
  }
  /** Wait for a matching completion, including events that race the start RPC. */
  async turn({threadId, input, timeoutMs=30*60_000,goal,sandboxPolicy}) {
    if(this.#activeThread)throw Error('Concurrent App Server turns are not supported');
    this.#activeThread=threadId;
    const completions=new Map(); let turnId; let finish, fail; let timer;
    const waiting=new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
    // Avoid unhandled rejection while awaiting the initial RPC response.
    waiting.catch(()=>{});
    const onNotification=({method,params})=>{
      if(method!=='turn/completed'||params?.threadId!==threadId||typeof params.turn?.id!=='string')return;
      if(turnId===params.turn.id)finish(params.turn.status);
      else if(!turnId&&completions.size<64)completions.set(params.turn.id,params.turn.status);
    };
    const onClose=()=>fail(new Error('app-server closed during turn'));
    this.on('notification',onNotification); this.on('closed',onClose);
    timer=setTimeout(()=>fail(new Error('turn timed out; completion uncertain')),timeoutMs);
    try {
      // Query before the wake turn; activate only an existing paused goal
      // after the wake prompt is submitted, never create a new objective.
      let paused=false;
      if(goal?.action==='resume-existing'){
        try{const current=await this.request('thread/goal/get',{threadId});paused=current?.goal?.status==='paused';}catch{/* older runtime: ordinary session resume */}
      }
      const response=await this.request('turn/start',{threadId,input,...(sandboxPolicy?{sandboxPolicy,approvalsReviewer:'user',approvalPolicy:'on-request'}:{})},{timeoutMs:Math.min(timeoutMs,this.#timeout)});
      turnId=response?.turn?.id;this.#activeTurn=turnId;
      if(typeof turnId!=='string'||!turnId)throw new Error('turn identity missing');
      if(paused&&!completions.has(turnId))await this.request('thread/goal/set',{threadId,status:'active'});
      if(completions.has(turnId))finish(completions.get(turnId));
      const status=await waiting;
      if(!['completed','failed','interrupted'].includes(status))throw new Error('unknown terminal turn state');
      return {turnId,status};
    } finally {this.#cancelApprovals();this.#activeThread=undefined;this.#activeTurn=undefined;clearTimeout(timer);this.off('notification',onNotification);this.off('closed',onClose);}
  }
  async close() {
    this.#cancelApprovals();
    const p=this.#child;
    if(p.exitCode!==null||p.signalCode!==null)return;
    const exited=once(p,'exit').catch(()=>{});
    p.stdin.end();
    await Promise.race([exited,delay(1500)]);
    if(p.exitCode===null&&p.signalCode===null){p.kill('SIGTERM');await Promise.race([exited,delay(1500)]);}
    if(p.exitCode===null&&p.signalCode===null){p.kill('SIGKILL');await Promise.race([exited,delay(1500)]);}
    if(p.exitCode===null&&p.signalCode===null)throw new Error('app-server shutdown unconfirmed');
  }
}
