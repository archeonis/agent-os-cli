import {EventEmitter,once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const MAX_LINE=16*1024*1024;
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
export function claudeArgs({threadId,resume,mcp,native=false,model}){
  if(!uuid(threadId)||!mcp)throw Error('Claude session and scoped MCP configuration required');
  const config={mcpServers:{agent_os:{type:'http',url:mcp.url,alwaysLoad:false,headers:{Authorization:'Bearer ${AGENT_OS_MCP_TOKEN}'}}}};
  return ['-p','--verbose','--output-format','stream-json','--strict-mcp-config','--mcp-config',JSON.stringify(config),
    '--setting-sources','','--append-system-prompt-file','/opt/agent-os/system-prompt.txt', ...(native?['--settings',JSON.stringify({sandbox:{enabled:true,failIfUnavailable:true,allowUnsandboxedCommands:false}})]:[]), '--permission-mode','acceptEdits','--allowedTools','Bash,mcp__agent_os__*',
    ...(model?['--model',model]:[]),resume?'--resume':'--session-id',threadId];
}

// Adapt the official Claude CLI stream to the local provider's normalized
// notification vocabulary. Nothing from raw assistant text or tool results is sent.
export class ClaudeStream extends EventEmitter{
  constructor({launcher,mcp,native=false}){super();this.launcher=launcher;this.mcp=mcp;this.native=native;}
  async initialize(){}
  async openThread({threadId,model}){
    if(threadId!=null&&!uuid(threadId))throw Error('invalid Claude session identity');
    this.model=model;this.resume=!!threadId;this.threadId=threadId??randomUUID();return this.threadId;
  }
  async turn({threadId,input,timeoutMs=30*60_000}){
    if(threadId!==this.threadId||this.child)throw Error('invalid Claude session');
    const turnId=randomUUID(), items=new Map();
    const notify=(method,params)=>this.emit('notification',{method,params:{threadId,turnId,...params}});
    let initialized=false,terminal=null,buffer=Buffer.alloc(0),protocolError=false;
    const consume=m=>{
      if(!m||typeof m!=='object')throw Error('invalid event');
      if(m.session_id!==undefined&&m.session_id!==threadId)throw Error('Claude session identity mismatch');
      if(m.type==='system'&&m.subtype==='init'){
        if(initialized||m.session_id!==threadId||this.model&&m.model&&m.model!==this.model)throw Error('invalid Claude init');
        if(!Array.isArray(m.mcp_servers)||!m.mcp_servers.some(s=>s.name==='agent_os'&&s.status==='connected'))throw Error('Agent OS MCP not connected');
        this.actualModel=m.model;initialized=true;notify('turn/started',{turn:{id:turnId,status:'inProgress'}});
      }else if(m.type==='result'){
        if(!initialized||terminal||m.session_id!==threadId||typeof m.is_error!=='boolean')throw Error('invalid Claude result');
        if(m.subtype==='success'&&m.is_error===false)terminal='completed';
        else if(m.is_error===true)terminal='failed';
        else throw Error('unrecognized Claude result');
        if(m.usage){const u=m.usage;
          const valid=n=>Number.isSafeInteger(n)&&n>=0;
          const input=[u.input_tokens,u.cache_read_input_tokens??0,u.cache_creation_input_tokens??0];
          const inputTokens=input.every(valid)&&valid(input.reduce((a,b)=>a+b,0))?input.reduce((a,b)=>a+b,0):undefined;
          notify('thread/tokenUsage/updated',{model:this.actualModel,tokenUsage:{total:{inputTokens,cachedInputTokens:u.cache_read_input_tokens,cacheWriteInputTokens:u.cache_creation_input_tokens,outputTokens:u.output_tokens,totalTokens:valid(inputTokens)&&valid(u.output_tokens)?inputTokens+u.output_tokens:undefined}}});}
      }else if(initialized&&!terminal&&m.type==='assistant'){
        for(const c of m.message?.content??[]){
          if(c.type!=='tool_use'||typeof c.id!=='string'||items.has(c.id))continue;
          let item;
          if(c.name==='Bash')item={type:'commandExecution',command:c.input?.command};
          else if(['Write','Edit','MultiEdit','NotebookEdit'].includes(c.name))item={type:'fileChange',changes:[{}]};
          else if(typeof c.name==='string'&&c.name.startsWith('mcp__agent_os__'))item={type:'mcpToolCall',server:'agent-os',tool:c.name.slice('mcp__agent_os__'.length)};
          else item={type:'genericToolCall',name:c.name};
          if(item){item={...item,id:c.id};items.set(c.id,item);notify('item/started',{item:{...item,status:'inProgress'}});}
        }
      }else if(initialized&&!terminal&&m.type==='user'){
        for(const c of m.message?.content??[]){
          if(c.type!=='tool_result'||!items.has(c.tool_use_id))continue;
          const item=items.get(c.tool_use_id);items.delete(c.tool_use_id);notify('item/completed',{item:{...item,status:c.is_error?'failed':'completed'}});
        }
      }
    };
    const child=this.child=this.launcher(claudeArgs({threadId,resume:this.resume,mcp:this.mcp,native:this.native,model:this.model}));
    child.stderr.resume();child.stdin.on('error',()=>{protocolError=true;});
    child.stdout.on('data',chunk=>{
      if(protocolError)return;
      try{
        buffer=Buffer.concat([buffer,chunk]);let end;
        while((end=buffer.indexOf(10))>=0){
          if(end>MAX_LINE)throw Error('line limit');
          const line=buffer.subarray(0,end).toString('utf8');buffer=buffer.subarray(end+1);
          if(line.trim())consume(JSON.parse(line));
        }
        if(buffer.length>MAX_LINE)throw Error('line limit');
      }catch{protocolError=true;child.kill('SIGTERM');}
    });
    let timer;
    try{
      const closed=once(child,'close');closed.catch(()=>{});
      const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Claude turn timed out; completion uncertain')),timeoutMs);});
      child.stdin.end(input[0].text);
      const [code,signal]=await Promise.race([closed,deadline]);
      if(buffer.toString('utf8').trim()||protocolError||!terminal||signal||code!==0&&terminal==='completed')throw Error('Claude turn completion uncertain');
      notify('turn/completed',{turn:{id:turnId,status:terminal}});
      return {turnId,status:terminal};
    }finally{clearTimeout(timer);}
  }
  async close(){
    const child=this.child;if(!child||child.exitCode!==null||child.signalCode!==null)return;
    const exited=once(child,'exit').catch(()=>{});child.kill('SIGTERM');await Promise.race([exited,delay(1500)]);
    if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await Promise.race([exited,delay(1500)]);}
    if(child.exitCode===null&&child.signalCode===null)throw Error('Claude shutdown unconfirmed');
  }
}
