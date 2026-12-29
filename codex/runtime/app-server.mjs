import {spawn} from 'node:child_process';
import {EventEmitter, once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

// A protocol client, not a public HTTP server. The child receives only explicitly
// selected environment variables. Never inherit the supervisor's AWS credentials.
export class AppServer extends EventEmitter {
  #child; #pending = new Map(); #next = 1; #closed = false;
  #buffer = Buffer.alloc(0); #maxLine; #timeout; #agentOsMcp; #activeThread;
  constructor({executable = 'codex', cwd, codexHome, home, env = {}, config = [], launcher, agentOsMcp = false, timeoutMs = 30_000, maxLineBytes = 16 * 1024 * 1024}) {
    super(); this.#maxLine = maxLineBytes; this.#timeout = timeoutMs; this.#agentOsMcp = agentOsMcp === true;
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
    this.#closed = true;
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
        // The Agent OS server was provisioned with the current operation's
        // scoped credential by the host. A tool-call approval is not an
        // arbitrary elicitation, permission escalation, or human approval.
        if (message.method==='mcpServer/elicitation/request') {
          const p=message.params, m=p?._meta, schema=p?.requestedSchema;
          const safeForm=schema?.type==='object' &&
            schema.properties && typeof schema.properties==='object' &&
            !Array.isArray(schema.properties) && Object.keys(schema.properties).length===0 &&
            (!schema.required || (Array.isArray(schema.required) && schema.required.length===0));
          const allowed=this.#agentOsMcp && !!this.#activeThread &&
            p?.threadId===this.#activeThread && p.serverName==='agent-os' &&
            p.mode==='form' && safeForm && m?.codex_approval_kind==='mcp_tool_call' &&
            typeof m.tool_name==='string' && m.tool_name.length>0 &&
            !m.codex_strict_auto_review && !m.codex_sensitive_action;
          this.#send({id:message.id,result:allowed?{action:'accept',content:{}}:{action:'decline',content:null}});
          this.emit('serverRequest',{method:message.method,disposition:allowed?'accepted':'declined'});
        } else {
          // Other requests remain fail-closed until a human approval adapter
          // is wired to the Inbox. Never replay approval IDs after restart.
          this.#send({id:message.id,error:{code:-32601,message:'Server request not supported by this runtime'}});
          this.emit('serverRequest',{method:message.method});
        }
      } else this.emit('notification',message);
      return;
    }
    const pending=this.#pending.get(message?.id);
    if (!pending) return;
    this.#pending.delete(message.id); clearTimeout(pending.timer);
    if (message.error!==undefined || !Object.hasOwn(message,'result')) pending.reject(new Error(`RPC failed: ${pending.method}`));
    else pending.resolve(message.result);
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
    const result=await this.request('initialize',{clientInfo:{name:'agent_os_codex_bridge',title:'Agent OS Runtime',version:'0.3.0'}});
    this.#send({method:'initialized',params:{}}); return result;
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
  async turn({threadId, input, timeoutMs=30*60_000,goal}) {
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
      const response=await this.request('turn/start',{threadId,input},{timeoutMs:Math.min(timeoutMs,this.#timeout)});
      turnId=response?.turn?.id;
      if(typeof turnId!=='string'||!turnId)throw new Error('turn identity missing');
      if(paused&&!completions.has(turnId))await this.request('thread/goal/set',{threadId,status:'active'});
      if(completions.has(turnId))finish(completions.get(turnId));
      const status=await waiting;
      if(!['completed','failed','interrupted'].includes(status))throw new Error('unknown terminal turn state');
      return {turnId,status};
    } finally {this.#activeThread=undefined;clearTimeout(timer);this.off('notification',onNotification);this.off('closed',onClose);}
  }
  async close() {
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
