import {readProviderToolNames} from "../../shared/runtime/mcp-catalog.mjs";
import {checkoutOperation} from './delegated-checkout.mjs';
import {LocalProvider} from './local-provider.mjs';
// Provider-neutral operation -> Codex App Server adapter. The prompt is built
// from authorized control-plane task context. Agent OS need not know thread IDs.

export class CodexAdapter {
  constructor({root,image,runtimeVersion='codex-0.175.0',selectImage,environmentId,knownMcpTools=[],prepare,available,parallelSafe=false,createCheckout=checkoutOperation,createProvider=options=>new LocalProvider(options)}){Object.assign(this,{root,image,runtimeVersion,selectImage,environmentId,knownMcpTools,prepare,available,parallelSafe,createCheckout,createProvider});}
  async execute(job,{emit}){
    if(job.environmentId!==this.environmentId)throw Error('environment mismatch');
    // Explicit, trusted bootstrap is required. Never run a model with a missing
    // task-scoped MCP grant or an unverified checkout. The adapter may be used
    // with an operator-prepared session while managed credential provisioning
    // is not available. No provider connection token enters the container.
    if(job.kind==='stop')return {status:'failed',code:'STOP_REQUIRES_SAFE_BOUNDARY'};
    if(!this.prepare) return {status:'failed',code:'BOOTSTRAP_NOT_CONFIGURED'};
    const selected=await this.selectImage?.(job)??{image:this.image,runtimeVersion:this.runtimeVersion};
    const provider=this.createProvider({root:this.root,image:selected.image,runtimeVersion:selected.runtimeVersion,model:job.model,knownMcpTools:this.knownMcpTools,loadMcpCatalog:readProviderToolNames,wakeTransport:'provider',onEvent:async event=>emit(event)});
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
