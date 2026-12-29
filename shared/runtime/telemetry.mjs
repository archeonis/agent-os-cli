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
export function telemetryNormalizer({sessionId,executionId,knownMcpTools=[]}){
  let sequence=0;const known=new Set(knownMcpTools);
  return ({method,params:p}={})=>{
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
      }else return null;
    }else if(method==='thread/tokenUsage/updated'){
      kind='runtime.usage.updated';const t=p.tokenUsage?.total;
      if(!t||!turnId)return null;payload=Object.fromEntries(['inputTokens','cachedInputTokens','outputTokens','totalTokens'].map(k=>[k,integer(t[k])]));
    }else return null;
    const clean=Object.fromEntries(Object.entries(payload).filter(([,v])=>v!==undefined));
    const key=kind==='runtime.usage.updated'?++sequence:'';
    const eventId=createHash('sha256').update(JSON.stringify([executionId,kind,threadId,turnId,itemId,key])).digest('hex');
    return {eventId,sessionId,executionId,threadId,turnId,itemId,kind,payload:clean};
  };
}
