import {LocalProvider as SharedProvider} from '../../shared/runtime/local-provider.mjs';
import {ClaudeStream} from './claude-stream.mjs';
export * from '../../shared/runtime/local-provider.mjs';
export class LocalProvider extends SharedProvider {
  constructor(options){super({...options,runtime:'claude',createServer:({launcher,mcp,native})=>new ClaudeStream({launcher,mcp,native})});}
}
