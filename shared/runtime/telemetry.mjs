import {createHash} from 'node:crypto';

const cleanId=s=>typeof s==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(s)?s:undefined;
const integer=n=>Number.isSafeInteger(n)&&n>=0?n:undefined;
const status=s=>['inProgress','completed','failed','interrupted','declined','cancelled','in_progress'].includes(s)?s:undefined;
// Exact, conservative descriptions; never include command arguments, output,
// MCP inputs/results, file contents, agent messages or reasoning. Anything
// outside recognized forms remains an opaque shell operation.
function commandLabel(command){
  if(typeof command!=='string'||command.length>256)return 'Shell command';
  const cmd=command.trim();
  if(/^(?:npm (?:test|ci|run (?:test|typecheck|lint|build|check))|pnpm (?:test|install|run (?:test|typecheck|lint|build|check))|git (?:status|diff|log|fetch|push|pull)|node --test|pytest|cargo (?:test|check|build))$/.test(cmd))return cmd;
  return 'Shell command';
}
const counters=['inputTokens','cachedInputTokens','cacheWriteInputTokens','outputTokens','reasoningOutputTokens','totalTokens'];
const counts=t=>Object.fromEntries(counters.flatMap(k=>integer(t?.[k])===undefined?[]:[[k,t[k]]]));
const toolLabels=new Set(['Read','Grep','Glob','WebSearch','WebFetch','Task','Agent','TodoWrite','Skill','ToolSearch','tool_search','call_mcp_tool','AskUserQuestion','view_file','list_dir','grep_search','find_by_name','search_web','read_url_content','browser_subagent','ask_permission']);
const nativeLabels={toolSearch:'Tool search',toolSearchCall:'Tool search',dynamicToolCall:'Dynamic tool',webSearch:'Web search',collabAgentToolCall:'Agent tool',imageView:'Image view',imageGeneration:'Image generation',contextCompaction:'Context compaction'};
export function telemetryNormalizer({sessionId,executionId,knownMcpTools=[],runtime='codex',model,previousUsage,resumed=false}){
  let sequence=0, baseline=previousUsage?.counts, baselineThread=previousUsage?.threadId;
  const known=new Set(knownMcpTools), seen=new Set();
  const normalize= ({method,params:p}={})=>{
    const threadId=cleanId(p?.threadId),turnId=cleanId(p?.turnId??p?.turn?.id);
    if(!threadId)return null;
    let kind,payload,itemId;
    if(method==='turn/started'||method==='turn/completed'){
      if(!turnId)return null;kind=method==='turn/started'?'runtime.turn.started':'runtime.turn.completed';payload={state:status(p.turn?.status)};
    }else if(method==='item/started'||method==='item/completed'){
      const i=p.item;itemId=cleanId(i?.id);if(!itemId||!turnId)return null;
      const suffix=method==='item/started'?'started':'completed';
      if(i.type==='commandExecution'){
        kind=`runtime.command.${suffix}`;payload={summary:commandLabel(i.command),state:status(i.status),durationMs:integer(i.durationMs),exitCode:Number.isSafeInteger(i.exitCode)?i.exitCode:undefined};
      }else if(i.type==='mcpToolCall'){
        kind=`runtime.tool.${suffix}`;const tool=`${i.server}/${i.tool}`;
        payload={summary:known.has(tool)?tool:'MCP tool',state:status(i.status),durationMs:integer(i.durationMs)};
      }else if(i.type==='fileChange'){
        kind=`runtime.file.${suffix}`;payload={state:status(i.status),fileCount:Array.isArray(i.changes)?i.changes.length:undefined};
      }else if(i.type==='genericToolCall'||Object.hasOwn(nativeLabels,i.type)){
        kind=`runtime.tool.${suffix}`;payload={summary:toolLabels.has(i.name)?i.name:nativeLabels[i.type]??'Tool',state:status(i.status),durationMs:integer(i.durationMs)};
      }else return null;
    }else if(method==='thread/tokenUsage/updated'){
      kind='runtime.usage.updated';if(!turnId)return null;
      const total=counts(p.tokenUsage?.total),last=counts(p.tokenUsage?.last);
      if(!Object.keys(total).length)return null;
      let delta;
      if(runtime==='codex'){
        const prior=baselineThread===threadId?baseline:undefined;
        if(prior&&Object.entries(total).every(([k,v])=>prior[k]===undefined||v>=prior[k])){
          delta=Object.fromEntries(Object.entries(total).flatMap(([k,v])=>prior[k]===undefined?(last[k]===undefined?[]:[[k,last[k]]]):[[k,v-prior[k]]]));
        }else delta=prior||resumed?last:total;
        baseline=total;baselineThread=threadId;
      }else delta=total;
      if(!Object.values(delta).some(v=>v>0))return null;
      const usageId=cleanId(p.usageId)??turnId;
      if(runtime!=='codex'&&seen.has(usageId))return null;
      seen.add(usageId);
      payload={...delta,runtime,model:cleanId(model??p.model)};
      
    }else return null;
    const clean=Object.fromEntries(Object.entries(payload).filter(([,v])=>v!==undefined));
    const key=kind==='runtime.usage.updated'?++sequence:'';
    const eventId=createHash('sha256').update(JSON.stringify([executionId,kind,threadId,turnId,itemId,key])).digest('hex');
    return {eventId,sessionId,executionId,threadId,turnId,itemId,kind,payload:clean};
  };
  normalize.usageSnapshot=()=>baselineThread?{threadId:baselineThread,counts:baseline}:undefined;
  return normalize;
}
