import {EventEmitter,once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const maxLine=16*1024*1024;
// Only the vendor's explicit conversation ID is accepted, never --continue.
export function antigravityArgs(threadId,model){
  if(threadId!=null&&!uuid(threadId))throw Error('Invalid Antigravity conversation');
  return ['task','--input-format','stream-json','--output-format','stream-json','--mode','auto',...(model?['--model',model]:[]),...(threadId?['--conversation',threadId]:[])];
}
const mcpName=s=>typeof s==='string'?/^(?:mcp__agent_os__|mcp_agent_os_|agent_os\/|agent_os__)([a-z][a-z0-9_]*)$/.exec(s)?.[1]:undefined;
export class AntigravityStream extends EventEmitter{
  constructor({launcher}){super();this.launcher=launcher;}
  async initialize(){}
  async openThread({threadId,model}){if(threadId!=null&&!uuid(threadId))throw Error('Invalid Antigravity conversation');this.model=model;this.threadId=threadId??null;return this.threadId;}
  async turn({threadId,input,timeoutMs=30*60_000}){
    if(threadId!==this.threadId||this.child)throw Error('Invalid Antigravity turn');
    const turnId=randomUUID(),items=new Map(),finished=new Set();let actual,terminal,buffer=Buffer.alloc(0),protocolError=false,denied=false,usageSeen=false;
    const notify=(method,params)=>this.emit('notification',{method,params:{threadId:actual,turnId,...params}});
    const reportUsage=(u,usageId)=>{
      if(!u||!['input_tokens','output_tokens','total_tokens'].some(k=>Number.isSafeInteger(u[k])&&u[k]>0))return;
      usageSeen=true;notify('thread/tokenUsage/updated',{usageId,tokenUsage:{total:{inputTokens:u.input_tokens,outputTokens:u.output_tokens,totalTokens:u.total_tokens,reasoningOutputTokens:u.thinking_tokens,cachedInputTokens:u.cache_read_tokens}}});
    };
    const consume=m=>{
      if(!m||typeof m!=='object'||terminal)throw Error('Unexpected Antigravity event');
      if(m.event==='init'){
        if(actual||!uuid(m.conversation_id)||threadId&&threadId!==m.conversation_id||m.init?.cwd!=='/workspace'||!Array.isArray(m.init?.tools)||!m.init.tools.some(t=>['get_workspace','get_skill','get_agent_os_skill'].includes(mcpName(t))))throw Error('Antigravity init or MCP unavailable');
        actual=m.conversation_id;notify('turn/started',{turn:{id:turnId,status:'inProgress'}});
      }else if(m.event==='step_update'){
        const s=m.step_update;
        if(!actual||s?.conversation_id!==actual||!Number.isSafeInteger(s.step_index)||!['ACTIVE','DONE'].includes(s.state))throw Error('Invalid Antigravity step');
        if(s.state==='DONE')reportUsage(s.usage,'step-'+s.step_index);
        if(s.step_type!=='tool')return;
        const name=s.tool_name, key=String(s.step_index), tool=mcpName(name)??(name==='call_mcp_tool'&&s.tool_info?.parameters?.ServerName==='agent_os'&&/^[a-z][a-z0-9_]{0,100}$/.test(s.tool_info?.parameters?.ToolName??'')?s.tool_info.parameters.ToolName:undefined);
        if(finished.has(key))return;
        let item=items.get(key);
        if(!item){
          if(name==='run_command')item={type:'commandExecution',command:s.tool_info?.parameters?.CommandLine};
          else if(['write_to_file','replace_file_content','multi_replace_file_content'].includes(name))item={type:'fileChange',changes:[{}]};
          else if(tool)item={type:'mcpToolCall',server:'agent-os',tool};
          else {if(name==='ask_permission')denied=true;item={type:'genericToolCall',name};}
          item={...item,id:key};items.set(key,item);notify('item/started',{item:{...item,status:'inProgress'}});
        }
        if(s.state==='DONE'){
          items.delete(key);finished.add(key);if(s.tool_info?.error)denied=true;
          notify('item/completed',{item:{...item,status:s.tool_info?.error?'failed':'completed'}});
        }
      }else if(m.event==='result'){
        const r=m.result;
        if(!actual||r?.conversation_id!==actual||!['SUCCESS','ERROR','CANCELED','INTERRUPTED','INVALID','WAITING'].includes(r.status))throw Error('Invalid Antigravity result');
        terminal=r.status==='SUCCESS'&&!denied?'completed':'failed';
        // Result totals overlap per-step usage; resumed session totals may also include earlier turns.
        if(!usageSeen&&!threadId)reportUsage(r.usage,'result');
      }else throw Error('Unknown Antigravity event');
    };
    const child=this.child=this.launcher(antigravityArgs(threadId,this.model));let timer;
    child.stderr.on('data',chunk=>{if(/soft.denied|requires approval|permission denied/i.test(chunk.toString()))denied=true;});
    child.stdin.on('error',()=>{protocolError=true;});
    child.stdout.on('data',chunk=>{
      if(protocolError)return;
      try{
        buffer=Buffer.concat([buffer,chunk]);let end;
        while((end=buffer.indexOf(10))>=0){if(end>maxLine)throw Error('Line limit');const line=buffer.subarray(0,end).toString('utf8');buffer=buffer.subarray(end+1);if(line.trim())consume(JSON.parse(line));}
        if(buffer.length>maxLine)throw Error('Line limit');
      }catch{protocolError=true;child.kill('SIGTERM');}
    });
    try{
      const closed=once(child,'close');closed.catch(()=>{});
      const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Antigravity turn timed out')),timeoutMs);});
      child.stdin.end(JSON.stringify({event:'user',message:{content:input[0].text}})+'\n');
      const [code,signal]=await Promise.race([closed,deadline]);
      if(buffer.toString('utf8').trim()||protocolError||!terminal||signal||code!==0&&terminal==='completed'||items.size)throw Error('Antigravity turn completion uncertain');
      if(denied)terminal='failed';
      notify('turn/completed',{turn:{id:turnId,status:terminal}});
      return {turnId,threadId:actual,status:terminal};
    }finally{clearTimeout(timer);}
  }
  async close(){
    const child=this.child;if(!child||child.exitCode!==null||child.signalCode!==null)return;
    const exited=once(child,'exit').catch(()=>{});child.kill('SIGTERM');await Promise.race([exited,delay(1500)]);
    if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await Promise.race([exited,delay(1500)]);}
    if(child.exitCode===null&&child.signalCode===null)throw Error('Antigravity shutdown unconfirmed');
  }
}
