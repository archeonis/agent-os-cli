import {LocalProvider as SharedProvider} from '../../shared/runtime/local-provider.mjs';
import {AntigravityStream} from './antigravity-stream.mjs';
export class LocalProvider extends SharedProvider {
  constructor(options){super({...options,runtime:'antigravity',createServer:({launcher})=>new AntigravityStream({launcher})});}
}
