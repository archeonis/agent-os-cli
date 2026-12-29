import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {AppServer} from '../codex/runtime/app-server.mjs';

function runApproval({agentOsMcp=true, request={}}={}) {
  const child=new EventEmitter();
  Object.assign(child,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const sent=[];
  const send=message=>child.stdout.write(JSON.stringify(message)+'\n');
  const currentThread='thread-1',turnId='turn-1';
  const params={threadId:currentThread,turnId,serverName:'agent-os',mode:'form',
    requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'get_agent_os_skill'},
    ...request.params};
  return (async()=>{
    child.stdin.on('data',data=>{
      for(const line of data.toString().trim().split('\n')){
        const msg=JSON.parse(line);
        if(msg.method==='turn/start'){
          send({id:msg.id,result:{turn:{id:turnId}}});
          send({id:'approval-1',method:request.method??'mcpServer/elicitation/request',params});
        }else if(msg.id==='approval-1'){
          sent.push(msg);
          send({method:'turn/completed',params:{threadId:currentThread,turn:{id:turnId,status:'completed'}}});
        }
      }
    });
    const server=new AppServer({launcher:()=>child,agentOsMcp});
    assert.equal((await server.turn({threadId:currentThread,input:[{type:'text',text:'test'}],timeoutMs:1000})).status,'completed');
    assert.equal(sent.length,1);
    return sent[0];
  })();
}

test('authorized Agent OS skill and task MCP approvals use one-time acceptance',async()=>{
  for(const name of ['get_agent_os_skill','get_knowledge_graph_skill','accept_delegated_task','set_criterion']){
    const result=await runApproval({request:{params:{_meta:{codex_approval_kind:'mcp_tool_call',tool_name:name,persist:['session','always']}}}});
    assert.deepEqual(result,{id:'approval-1',result:{action:'accept',content:{}}});
  }
});

test('other MCP servers, unbound operations, wrong threads, arbitrary forms and URL elicitations are denied',async()=>{
  const requests=[
    {agentOsMcp:false},
    {request:{params:{serverName:'untrusted'}}},
    {request:{params:{threadId:'other-thread'}}},
    {request:{params:{mode:'url'}}},
    {request:{params:{_meta:{codex_approval_kind:'plugin_install',tool_name:'get_agent_os_skill'}}}},
    {request:{params:{_meta:{codex_approval_kind:'mcp_tool_call'}}}},
    {request:{params:{_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'get_plan',codex_strict_auto_review:true}}}},
    {request:{params:{requestedSchema:{type:'object',properties:{password:{type:'string'}}}}}},
  ];
  for(const options of requests)assert.deepEqual((await runApproval(options)).result,{action:'decline',content:null});
});

test('shell and other unsupported server requests never auto-approve',async()=>{
  const result=await runApproval({request:{method:'item/commandExecution/requestApproval'}});
  assert.equal(result.error.code,-32601);
});
