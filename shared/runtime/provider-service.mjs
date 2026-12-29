import {syncDirectory} from './durable-directory.mjs';
import {mkdir,readFile,open,rename,rm} from 'node:fs/promises';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const maxFrame=32*1024;
async function save(path,data){await mkdir(dirname(path),{recursive:true,mode:0o700});const tmp=path+'.'+randomUUID();const f=await open(tmp,'wx',0o600);try{await f.writeFile(JSON.stringify(data));await f.sync();}finally{await f.close();}try{await rename(tmp,path);await syncDirectory(dirname(path));}finally{await rm(tmp,{force:true});}}
async function load(path){try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}

// Generic provider-side wire protocol. Agent OS sees an opaque environment ID,
// stable session ID, operations and normalized events, never backend thread IDs.
// A websocket is initiated by the host. Offers are pushed by the server, not
// discovered with periodic job polling. Only one operation is claimed per host
// in this implementation (managed auth may rotate). Other adapters can choose
// their own internal parallelism behind this protocol.
export class ProviderService {
  constructor({url,providerId,token,environmentId,adapter,journalPath,websocket=(u)=>new WebSocket(u,'agent-os-provider.v1'),heartbeatMs=30_000,onError=()=>{}}){
    const u=new URL(url);if(u.protocol!=='wss:'||u.username||u.password||u.search||u.hash)throw Error('secure WebSocket endpoint required');
    if(!uuid(providerId)||typeof token!=='string'||!/^[A-Za-z0-9_-]{32,128}$/.test(token)||typeof environmentId!=='string'||!environmentId||environmentId.length>128||!adapter||!journalPath)throw Error('invalid provider configuration');
    Object.assign(this,{url:u.href,providerId,token,environmentId,adapter,journalPath,websocket,heartbeatMs,onError});this.ws=null;this.journal=null;this.pendingOffer=null;this.running=false;this.stopping=false;this.authenticated=false;
  }
  async init(){
    this.journal=await load(this.journalPath);
    // Process died before recording an outcome: do not automatically run this
    // operation again even if a callback did not reach Agent OS.
    if(this.journal?.phase==='executing'){
      this.journal={operationId:this.journal.operationId,phase:'receipt',receipt:{status:'uncertain',code:'PROVIDER_RESTARTED'}};await save(this.journalPath,this.journal);
    }
  }
  send(message){if(this.ws?.readyState!==1)return false;const raw=JSON.stringify(message);if(Buffer.byteLength(raw)>maxFrame)throw Error('provider frame too large');try{this.ws.send(raw);return true;}catch{return false;}}
  async #ready(){if(!this.journal&&!this.running&&(!this.adapter.available||await this.adapter.available()))this.send({type:'ready'});}
  #receipt(){if(this.authenticated&&this.journal?.phase==='receipt')this.send({type:'receipt',operationId:this.journal.operationId,result:this.journal.receipt});}
  async #message(raw){
    if(typeof raw!=='string'||Buffer.byteLength(raw)>maxFrame)throw Error('invalid frame');const m=JSON.parse(raw);
    if(m.type==='rejected'){this.onError('PROVIDER_RECOVERY_REQUIRED');this.stop();return;}
    if(m.type==='welcome'){this.lastPong=Date.now();this.authenticated=true;this.pendingOffer=null;this.#receipt();await this.#ready();return;}
    if(!this.authenticated)throw Error('provider handshake incomplete');
    if(m.type==='ping'){this.send({type:'pong'});return;}
    if(m.type==='pong'){this.lastPong=Date.now();return;}
    if(m.type==='receipt_ack'&&this.journal?.phase==='receipt'&&m.operationId===this.journal.operationId){await rm(this.journalPath,{force:true});this.journal=null;await this.#ready();return;}
    if(m.type==='offer'){
      if(!uuid(m.operationId)||this.journal||this.running||this.pendingOffer)return;
      this.pendingOffer=m.operationId;this.send({type:'claim',operationId:m.operationId});return;
    }
    if(m.type==='claim_rejected'&&m.operationId===this.pendingOffer){this.pendingOffer=null;return;}
    if(m.type==='execute'){
      const job=m.job;
      if(!job||!uuid(job.operationId)||!uuid(job.sessionId)||job.operationId!==this.pendingOffer||job.environmentId!==this.environmentId||!['start','resume','stop'].includes(job.kind)||this.journal||this.running)throw Error('invalid or unclaimed operation');
      this.pendingOffer=null;this.running=true;this.journal={operationId:job.operationId,phase:'executing'};await save(this.journalPath,this.journal);
      void this.#execute(job);return;
    }
  }
  async #execute(job){
    let receipt;
    try{
      const result=await this.adapter.execute(job,{emit:event=>{if(this.authenticated)this.send({type:'event',operationId:job.operationId,event:{eventId:event.eventId,sessionId:event.sessionId,kind:event.kind,payload:event.payload}});}});
      if(!['completed','failed','interrupted','uncertain'].includes(result?.status))throw Error('invalid adapter outcome');
      // Do not leak backend thread IDs or arbitrary adapter output.
      receipt={status:result.status,...(typeof result.code==='string'&&/^[A-Z_]{1,60}$/.test(result.code)?{code:result.code}:{})};
    }catch{receipt={status:'uncertain',code:'EXECUTION_UNCERTAIN'};}
    try{this.journal={operationId:job.operationId,phase:'receipt',receipt};await save(this.journalPath,this.journal);this.running=false;this.#receipt();}
    catch{this.onError('JOURNAL_FAILED');this.stopping=true;this.ws?.close();}
  }
  async connectOnce(){
    if(this.stopping)return;
    const ws=this.websocket(this.url);this.ws=ws;this.authenticated=false;this.pendingOffer=null;
    await new Promise(resolve=>{
      let timer,chain=Promise.resolve(),connected=false;
      const safeClose=()=>{try{ws.close();}catch{}};
      const deadline=setTimeout(safeClose,15_000);
      ws.addEventListener('open',async()=>{
        connected=true;try{const models=this.environmentId==='host'?await this.adapter.models():undefined;this.send({type:'hello',protocol:1,providerId:this.providerId,environmentId:this.environmentId,token:this.token,pendingOperationId:this.journal?.operationId??null,...(models?{models}:{})});}catch{safeClose();return;}
        timer=setInterval(()=>{if(this.authenticated){if(Date.now()-this.lastPong>this.heartbeatMs*3)safeClose();else {this.send({type:'ping'});if(this.environmentId==='host'&&!this.pendingOffer)void this.#ready().catch(()=>safeClose());}}},this.heartbeatMs);timer.unref?.();
      },{once:true});
      ws.addEventListener('message',event=>{chain=chain.then(async()=>{await this.#message(event.data);if(this.authenticated)clearTimeout(deadline);}).catch(()=>{this.onError('INVALID_SERVER_FRAME');safeClose();});});
      const done=()=>{clearTimeout(deadline);clearInterval(timer);this.authenticated=false;this.pendingOffer=null;chain.finally(resolve);};
      ws.addEventListener('close',done,{once:true});ws.addEventListener('error',()=>{if(!connected)safeClose();});
    });
    if(this.ws===ws)this.ws=null;
  }
  async run(){await this.init();let wait=500;while(!this.stopping){try{await this.connectOnce();}catch{this.onError('CONNECTION_FAILED');}if(!this.stopping){await sleep(wait+Math.floor(Math.random()*250));wait=Math.min(wait*2,30_000);}}}
  stop(){this.stopping=true;this.ws?.close();}
}
