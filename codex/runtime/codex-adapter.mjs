import {checkoutOperation} from './delegated-checkout.mjs';
import {LocalProvider} from './local-provider.mjs';
// Provider-neutral operation -> Codex App Server adapter. The prompt is built
// from authorized control-plane task context. Agent OS need not know thread IDs.
const approvedTools=[
  'get_workspace','get_agent_os_skill','get_knowledge_graph_skill','accept_delegated_task',
  'get_task_delegation','list_projects','get_project','list_plans','get_plan','ready_tasks',
  'check_assignment','check_lease','set_criterion','set_status','ask_question','request_intervention',
  'get_messages','ack_message','list_task_events','ack_task_event','wait_for_answer','wait_for_approval',
  'acknowledge_approval','set_task_wake_policy','unassign_task','release_task','get_git_proxy_access',
  'subscribe','query_knowledge','query_knowledge_cypher','list_knowledge_types','get_knowledge',
  'put_knowledge','archive_knowledge','list_acceptance_criteria','validate_cel',
].map(name=>'agent-os/'+name);

export class CodexAdapter {
  constructor({root,image,runtimeVersion='codex-0.175.0',selectImage,environmentId,knownMcpTools=approvedTools,prepare,available,parallelSafe=false,createCheckout=checkoutOperation,createProvider=options=>new LocalProvider(options)}){Object.assign(this,{root,image,runtimeVersion,selectImage,environmentId,knownMcpTools,prepare,available,parallelSafe,createCheckout,createProvider});}
  async execute(job,{emit}){
    if(job.environmentId!==this.environmentId)throw Error('environment mismatch');
    // Explicit, trusted bootstrap is required. Never run a model with a missing
    // task-scoped MCP grant or an unverified checkout. The adapter may be used
    // with an operator-prepared session while managed credential provisioning
    // is not available. No provider connection token enters the container.
    if(job.kind==='stop')return {status:'failed',code:'STOP_REQUIRES_SAFE_BOUNDARY'};
    if(!this.prepare) return {status:'failed',code:'BOOTSTRAP_NOT_CONFIGURED'};
    const selected=await this.selectImage?.(job)??{image:this.image,runtimeVersion:this.runtimeVersion};
    const provider=this.createProvider({root:this.root,image:selected.image,runtimeVersion:selected.runtimeVersion,model:job.model,knownMcpTools:this.knownMcpTools,onEvent:async event=>emit(event)});
    const prepared=await this.prepare(job);
    if(!prepared?.authorized)return {status:'failed',code:'BOOTSTRAP_NOT_AUTHORIZED'};
    let safe=false;
    try{
      // Legacy non-production adapter fixtures do not carry a delegation. The
      // managed host must never start a task without its checkout preparation.
      let checkout;
      try{if(job.assignmentId||job.environmentId==='host')checkout=this.createCheckout(job,prepared.mcp);}
      catch{safe=true;return {status:'failed',code:'BOOTSTRAP_NOT_AUTHORIZED'};}
      const input=[{type:'text',text:checkout?.prompt??job.prompt}];
      const result=await provider.run({sessionId:job.sessionId,operationId:job.operationId,input,mcp:prepared.mcp,goal:job.goal,checkout,accountAuth:prepared.accountAuth});safe=true;return {status:result.status,...(result.code?{code:result.code}:{})};
    }finally{await prepared.release?.({safe});}
  }
}
