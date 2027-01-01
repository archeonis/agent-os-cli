import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {AppServer} from '../codex/runtime/app-server.mjs';
import {runtimeApprovalClient,approvalDescriptor} from '../codex/runtime/runtime-approval.mjs';

function runApproval({agentOsMcp=true, request={},reviewApproval}={}) {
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
    const server=new AppServer({launcher:()=>child,agentOsMcp,reviewApproval});
    assert.equal((await server.turn({threadId:currentThread,input:[{type:'text',text:'test'}],timeoutMs:1000})).status,'completed');
    assert.equal(sent.length,1);
    return sent[0];
  })();
}

test('authorized Agent OS skill and task MCP approvals use one-time acceptance',async()=>{
  for(const name of ['get_agent_os_skill','get_knowledge_graph_skill','accept_delegated_objective','set_success_criterion']){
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
    {request:{params:{_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'get_goal',codex_strict_auto_review:true}}}},
    {request:{params:{requestedSchema:{type:'object',properties:{password:{type:'string'}}}}}},
  ];
  for(const options of requests)assert.deepEqual((await runApproval(options)).result,{action:'decline',content:null});
});

test('shell and other unsupported server requests never auto-approve',async()=>{
  const result=await runApproval({request:{method:'item/commandExecution/requestApproval'}});
  assert.deepEqual(result.result,{decision:'decline'});
  assert.equal((await runApproval({request:{method:'item/tool/requestUserInput'}})).error.code,-32601);
});

test('other MCP, command, file and permission approvals wait for the Inbox decision',async()=>{
  const requests=[
    {params:{serverName:'other',_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'write',tool_params:{key:'value'}}}},
    {method:'item/commandExecution/requestApproval',params:{command:'npm run test',cwd:'/workspace',availableDecisions:['accept','decline']}},
    {method:'item/fileChange/requestApproval',params:{changes:[{path:'/workspace/test.txt',kind:{type:'add'},diff:'+abc'}]}},
    {method:'item/permissions/requestApproval',params:{permissions:{network:{enabled:true}}}},
  ];
  for(const request of requests){
    const inbox=[];
    const approve=await runApproval({request,reviewApproval:async descriptor=>{inbox.push(descriptor);return true;}});
    assert.equal(inbox.length,1);
    assert.ok(JSON.parse(inbox[0].details).threadId);
    if(request.method==='item/permissions/requestApproval')assert.deepEqual(approve.result,{permissions:request.params.permissions,scope:'turn'});
    else if(!request.method)assert.deepEqual(approve.result,{action:'accept',content:{}});
    else assert.deepEqual(approve.result,{decision:'accept'});
    const denied=await runApproval({request,reviewApproval:async()=>false});
    if(request.method==='item/permissions/requestApproval')assert.deepEqual(denied.result,{permissions:{},scope:'turn'});
    else if(!request.method)assert.deepEqual(denied.result,{action:'decline',content:null});
    else assert.deepEqual(denied.result,{decision:'decline'});
  }
});

test('missing file diff, secret-bearing details and persistent-only grants cannot be approved',async()=>{
  assert.equal(approvalDescriptor('item/fileChange/requestApproval',{grantRoot:'/workspace'}),null);
  assert.equal(approvalDescriptor('item/commandExecution/requestApproval',{command:'touch f',availableDecisions:['acceptForSession']}),null);
  assert.equal(approvalDescriptor('mcpServer/elicitation/request',{serverName:'third-party',mode:'form',requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'tool',tool_params:{password:'unsafe'}}}),null);
});
test('host polls the exact scoped approval receipt and fails closed on a mismatched receipt',async()=>{
  const calls=[],config={url:'https://agent-os.archeonis.dev/mcp',token:'rp1_'+'a'.repeat(118)};
  const expiry=Date.now()+60_000;
  const fetcher=async(url,options)=>{
    assert.equal(url,config.url);
    assert.equal(options.headers.Authorization,'Bearer '+config.token);
    const req=JSON.parse(options.body);calls.push(req);
    return {ok:true,json:async()=>({jsonrpc:'2.0',id:req.id,result:{requestId:req.params.requestId,status:calls.length===1?'pending':'approved',expiresAt:expiry}})};
  };
  const approve=runtimeApprovalClient(config,{fetcher,wait:async()=>{}});
  assert.equal(await approve({method:'item/commandExecution/requestApproval',details:'{}'},new AbortController().signal),true);
  assert.equal(calls[0].params.requestId,calls[1].params.requestId);
  assert.equal(calls[0].method,'agentos/runtimeApproval/request');
  assert.equal(calls[1].method,'agentos/runtimeApproval/status');
  const incorrect=runtimeApprovalClient(config,{fetcher:async()=>({ok:true,json:async()=>({id:'mismatch',result:{status:'approved',expiresAt:expiry}})})});
  assert.equal(await incorrect({method:'item/commandExecution/requestApproval',details:'{}'},new AbortController().signal),false);
  assert.equal(runtimeApprovalClient({...config,url:'https://untrusted.example/mcp'}),undefined);
});

test('command rejection uses cancel when decline is not an available decision',async()=>{
 const {approvalResponse}=await import('../codex/runtime/runtime-approval.mjs');
 assert.deepEqual(approvalResponse('item/commandExecution/requestApproval',false,{availableDecisions:['accept','cancel']}),{decision:'cancel'});
});
