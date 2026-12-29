import {LocalProvider as SharedProvider} from '../../shared/runtime/local-provider.mjs';
import {AppServer} from './app-server.mjs';
import {runtimeApprovalClient} from './runtime-approval.mjs';
export * from '../../shared/runtime/local-provider.mjs';
export class LocalProvider extends SharedProvider {
  constructor(options){super({...options,runtime:'codex',createServer:({config,launcher,mcp,accountAuth})=>{const reviewApproval=runtimeApprovalClient(mcp);return new AppServer({config,launcher,agentOsMcp:!!reviewApproval,reviewApproval,accountAuth});}});}
}
