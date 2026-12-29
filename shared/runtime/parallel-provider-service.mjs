import {OperationJournal} from './operation-journal.mjs';
import {ProviderService} from './provider-service.mjs';
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const maxFrame=32*1024;
const capacity=v=>Number.isSafeInteger(v)&&v>=1&&v<=32;

// The host owns no task queue. The server offers one FIFO head at a time;
// operations already claimed remain durable locally until acknowledged.
export class ParallelProviderService extends ProviderService {
  constructor(options){
    super(options);
    if(this.environmentId!=='host')throw Error('Host required');
    this.operations=new OperationJournal(options.journalPath+'.d');
    this.draining=false;this.maxConcurrency=1;this.executions=new Set();this.eventSent=new Map();
  }
  async init(){await this.operations.init();await this.operations.importLegacy(this.journalPath);this.initialized=true;}
  ready(){
    if(this.authenticated&&!this.stopping&&!this.draining&&!this.pendingOffer)this.send({type:'ready'});
  }
  setDraining(value){this.draining=value;if(!value)this.ready();}
  get drained(){return this.initialized&&this.draining&&!this.pendingOffer&&!this.executions.size&&!this.operations.pendingIds.length;}
  receipts(){if(this.authenticated)for(const r of this.operations.records.values()){
    const event=r.events?.[0];
    if(event){const last=this.eventSent.get(r.operationId);if(last?.id!==event.eventId||Date.now()-last.at>=this.heartbeatMs){this.eventSent.set(r.operationId,{id:event.eventId,at:Date.now()});this.send({type:'event',operationId:r.operationId,event});}}
    else if(r.phase==='receipt')this.send({type:'receipt',operationId:r.operationId,result:r.receipt});
  }}
  async message(raw){
    if(typeof raw!=='string'||Buffer.byteLength(raw)>maxFrame)throw Error('invalid frame');
    const m=JSON.parse(raw);
    if(m.type==='rejected'){this.onError('PROVIDER_RECOVERY_REQUIRED');this.stop();return;}
    if(m.type==='welcome'){
      if(m.protocol!==2||!capacity(m.maxConcurrency))throw Error('Parallel provider protocol required');
      this.lastPong=Date.now();this.authenticated=true;this.maxConcurrency=m.maxConcurrency;this.pendingOffer=null;this.receipts();this.ready();return;
    }
    if(!this.authenticated)throw Error('provider handshake incomplete');
    if(m.type==='ping'){this.send({type:'pong'});return;}
    if(m.type==='pong'){this.lastPong=Date.now();return;}
    if(m.type==='capacity'){if(!capacity(m.maxConcurrency))throw Error('invalid capacity');this.maxConcurrency=m.maxConcurrency;return;}
    if(m.type==='event_ack'){if(await this.operations.acknowledgeEvent(m.operationId,m.eventId)){this.eventSent.delete(m.operationId);this.receipts();}return;}
    if(m.type==='receipt_ack'){if(await this.operations.acknowledge(m.operationId))this.ready();return;}
    if(m.type==='offer'){
      if(!uuid(m.operationId)||!uuid(m.sessionId)||this.pendingOffer||this.stopping||this.draining||this.operations.pendingIds.length>=this.maxConcurrency)return;
      if(this.operations.pendingIds.includes(m.operationId)||[...this.operations.records.values()].some(r=>r.sessionId===m.sessionId))return;
      // Do not reject a valid FIFO job just because a particular runtime is
      // temporarily busy. With policy metadata, it remains queued on server.
      if(this.adapter.canAcceptOffer&&!await this.adapter.canAcceptOffer(m))return;
      if(this.draining||this.stopping)return;
      this.pendingOffer={operationId:m.operationId,sessionId:m.sessionId};
      this.send({type:'claim',operationId:m.operationId});return;
    }
    if(m.type==='claim_rejected'&&m.operationId===this.pendingOffer?.operationId){this.pendingOffer=null;return;}
    if(m.type==='execute'){
      const job=m.job;
      if(!job||job.operationId!==this.pendingOffer?.operationId||job.sessionId!==this.pendingOffer?.sessionId||job.environmentId!=='host'||!['start','resume','stop'].includes(job.kind))throw Error('invalid claimed operation');
      // A lower limit may arrive after claim; honor the committed claim, then
      // stop accepting new work until the count drops below the new limit.
      await this.operations.begin(job.operationId,job.sessionId);this.pendingOffer=null;
      const execution=this.execute(job);this.executions.add(execution);
      void execution.finally(()=>this.executions.delete(execution));
      this.ready();return;
    }
  }
  async execute(job){
    let result;
    try{
      const r=await this.adapter.execute(job,{onRouted:()=>this.ready(),emit:async event=>{await this.operations.appendEvent(job.operationId,{eventId:event.eventId,sessionId:event.sessionId,kind:event.kind,payload:event.payload});this.receipts();}});
      if(!['completed','failed','interrupted','uncertain'].includes(r?.status))throw Error('invalid adapter outcome');
      result={status:r.status,...(typeof r.code==='string'&&/^[A-Z_]{1,60}$/.test(r.code)?{code:r.code}:{})};
    }catch{result={status:'uncertain',code:'EXECUTION_UNCERTAIN'};}
    try{await this.operations.complete(job.operationId,result);this.receipts();}
    catch{this.onError('JOURNAL_FAILED');this.stop();}
  }
  async connectOnce(){
    if(this.stopping)return;
    const ws=this.websocket(this.url);this.ws=ws;this.authenticated=false;this.pendingOffer=null;this.eventSent.clear();
    await new Promise(resolve=>{
      let timer,chain=Promise.resolve(),connected=false;
      const safeClose=()=>{try{ws.close();}catch{}};
      const deadline=setTimeout(safeClose,15_000);
      ws.addEventListener('open',async()=>{
        connected=true;
        try{this.send({type:'hello',protocol:2,providerId:this.providerId,environmentId:'host',token:this.token,pendingOperationIds:this.operations.pendingIds,models:await this.adapter.models()});}catch{safeClose();return;}
        timer=setInterval(()=>{if(this.authenticated){if(Date.now()-this.lastPong>this.heartbeatMs*3)safeClose();else{this.send({type:'ping'});this.receipts();this.ready();}}},this.heartbeatMs);timer.unref?.();
      },{once:true});
      ws.addEventListener('message',e=>{chain=chain.then(async()=>{await this.message(e.data);if(this.authenticated)clearTimeout(deadline);}).catch(()=>{this.onError('INVALID_SERVER_FRAME');safeClose();});});
      ws.addEventListener('close',()=>{clearTimeout(deadline);clearInterval(timer);this.authenticated=false;this.pendingOffer=null;chain.finally(resolve);},{once:true});
      ws.addEventListener('error',()=>{if(!connected)safeClose();});
    });
    if(this.ws===ws)this.ws=null;
  }
  async run(){
    await this.init();let wait=500;
    while(!this.stopping){try{await this.connectOnce();}catch{this.onError('CONNECTION_FAILED');}if(!this.stopping){await pause(wait);wait=Math.min(wait*2,30_000);}}
    await Promise.allSettled([...this.executions]);
  }
}
