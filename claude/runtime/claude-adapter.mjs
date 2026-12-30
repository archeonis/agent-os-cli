import {readProviderToolNames} from "../../shared/runtime/mcp-catalog.mjs";
import {LocalProvider} from './local-provider.mjs';

// Explicit names from Agent OS provider MCP, not arbitrary event strings.

export class ClaudeAdapter{
  constructor({root,environmentId,image,runtimeVersion,selectImage,subscriptionToken,trustedMcpUrl,knownMcpTools=[],createProvider=options=>new LocalProvider(options)}){
    Object.assign(this,{root,environmentId,image,runtimeVersion,selectImage,subscriptionToken,trustedMcpUrl,knownMcpTools,createProvider});
  }
  async execute(job,{emit}){
    if(job.environmentId!==this.environmentId)throw Error('environment mismatch');
    if(job.kind==='stop')return {status:'failed',code:'STOP_REQUIRES_SAFE_BOUNDARY'};
    if(!['start','resume'].includes(job.kind)||!job.mcp||job.mcp.url!==this.trustedMcpUrl||!/^rp1_[A-Za-z0-9_-]{118}$/.test(job.mcp.token??''))return {status:'failed',code:'BOOTSTRAP_NOT_AUTHORIZED'};
    const selected=await this.selectImage?.(job)??{image:this.image,runtimeVersion:this.runtimeVersion};
    const provider=this.createProvider({root:this.root,image:selected.image,runtime:'claude',runtimeVersion:selected.runtimeVersion,model:job.model,subscriptionToken:this.subscriptionToken,knownMcpTools:this.knownMcpTools,loadMcpCatalog:readProviderToolNames,wakeTransport:'provider',onEvent:async event=>emit(event)});
    const result=await provider.run({kind:job.kind,sessionId:job.sessionId,operationId:job.operationId,input:[{type:'text',text:job.prompt}],mcp:job.mcp,goal:job.goal});
    return {status:result.status};
  }
}
