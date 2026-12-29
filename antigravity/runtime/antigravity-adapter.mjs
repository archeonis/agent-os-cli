import {LocalProvider} from './local-provider.mjs';

// Explicit names from Agent OS provider MCP, not arbitrary event strings.
const approvedTools=[
  'get_workspace','get_agent_os_skill','get_knowledge_graph_skill','accept_delegated_task',
  'get_task_delegation','list_projects','get_project','list_plans','get_plan','ready_tasks',
  'check_assignment','check_lease','set_criterion','set_status','ask_question','request_intervention',
  'get_messages','ack_message','list_task_events','ack_task_event','wait_for_answer','wait_for_approval',
  'acknowledge_approval','set_task_wake_policy','unassign_task','release_task','get_git_proxy_access',
  'subscribe','query_knowledge','query_knowledge_cypher','list_knowledge_types','get_knowledge',
  'put_knowledge','archive_knowledge','list_acceptance_criteria','validate_cel',
].map(name=>'agent-os/'+name);

export class AntigravityAdapter{
  constructor({root,environmentId,image,runtimeVersion,selectImage,authRoot,loginProfile,trustedMcpUrl,knownMcpTools=approvedTools,createProvider=options=>new LocalProvider(options)}){
    Object.assign(this,{root,environmentId,image,runtimeVersion,selectImage,authRoot,loginProfile,trustedMcpUrl,knownMcpTools,createProvider});
  }
  async execute(job,{emit}){
    if(job.environmentId!==this.environmentId)throw Error('environment mismatch');
    if(job.kind==='stop')return {status:'failed',code:'STOP_REQUIRES_SAFE_BOUNDARY'};
    if(!['start','resume'].includes(job.kind)||!job.mcp||job.mcp.url!==this.trustedMcpUrl||!/^rp1_[A-Za-z0-9_-]{118}$/.test(job.mcp.token??''))return {status:'failed',code:'BOOTSTRAP_NOT_AUTHORIZED'};
    const selected=await this.selectImage?.(job)??{image:this.image,runtimeVersion:this.runtimeVersion};
    const provider=this.createProvider({root:this.root,image:selected.image,runtime:'antigravity',runtimeVersion:selected.runtimeVersion,model:job.model,authRoot:this.authRoot,loginProfile:this.loginProfile,knownMcpTools:this.knownMcpTools,onEvent:async event=>emit(event)});
    const result=await provider.run({kind:job.kind,sessionId:job.sessionId,operationId:job.operationId,input:[{type:'text',text:job.prompt}],mcp:job.mcp,goal:job.goal});
    return {status:result.status};
  }
}
