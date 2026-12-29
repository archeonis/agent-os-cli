import {LocalProvider as SharedProvider} from '../../shared/runtime/local-provider.mjs';
import {AppServer} from './app-server.mjs';
export * from '../../shared/runtime/local-provider.mjs';
export class LocalProvider extends SharedProvider {
  constructor(options){super({...options,runtime:'codex',createServer:({config,launcher,mcp})=>new AppServer({config,launcher,agentOsMcp:!!mcp})});}
}
