import {LocalProvider} from './local-provider.mjs';
// Provider-neutral operation -> Codex App Server adapter. The prompt is built
// from authorized control-plane task context. Agent OS need not know thread IDs.
export class CodexAdapter {
  constructor({root,image,runtimeVersion='codex-0.175.0',selectImage,environmentId,knownMcpTools=[],prepare,available,createProvider=options=>new LocalProvider(options)}){Object.assign(this,{root,image,runtimeVersion,selectImage,environmentId,knownMcpTools,prepare,available,createProvider});}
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
      const input=[{type:'text',text:job.prompt}];
      const result=await provider.run({sessionId:job.sessionId,operationId:job.operationId,input,mcp:prepared.mcp,goal:job.goal});safe=true;return {status:result.status};
    }finally{await prepared.release?.({safe});}
  }
}
