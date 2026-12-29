import {mkdir,readFile,open,rename,rm,readdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {syncDirectory} from './durable-directory.mjs';

const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const phases=new Set(['completed','failed','interrupted','uncertain']);
function valid(record,id) {
  return record&&record.operationId===id&&uuid(id)&&
    (record.sessionId===undefined||uuid(record.sessionId))&&
    (record.phase==='executing'||record.phase==='receipt'&&phases.has(record.receipt?.status));
}

// One immutable operation identity per file. Independent receipt ACKs never
// overwrite unrelated execution records. All methods require a single host
// owner (the existing kernel-backed host guard).
export class OperationJournal {
  constructor(root){this.root=root;this.records=new Map();this.chain=Promise.resolve();}
  async #save(record){
    if(!valid(record,record.operationId))throw Error('Invalid operation journal record');
    const file=join(this.root,record.operationId+'.json'),tmp=join(this.root,'.'+randomUUID());
    try {
      const handle=await open(tmp,'wx',0o600);
      try{await handle.writeFile(JSON.stringify(record));await handle.sync();}finally{await handle.close();}
      await rename(tmp,file);await syncDirectory(this.root);
      this.records.set(record.operationId,record);
    } finally {await rm(tmp,{force:true});}
  }
  async init(){
    await mkdir(this.root,{recursive:true,mode:0o700});
    for(const entry of await readdir(this.root,{withFileTypes:true})){
      if(entry.name.startsWith('.'))continue;
      const id=entry.name.slice(0,-5);
      if(!entry.isFile()||!entry.name.endsWith('.json')||!uuid(id))throw Error('Invalid journal entry');
      const record=JSON.parse(await readFile(join(this.root,entry.name),'utf8'));
      if(!valid(record,id))throw Error('Invalid operation journal record');
      this.records.set(id,record);
    }
    for(const record of this.records.values())if(record.phase==='executing')
      await this.#save({...record,phase:'receipt',receipt:{status:'uncertain',code:'PROVIDER_RESTARTED'}});
  }
  async importLegacy(path){
    let record;try{record=JSON.parse(await readFile(path,"utf8"));}catch(e){if(e.code==="ENOENT")return;throw e;}
    if(!valid(record,record.operationId))throw Error("Invalid legacy journal");
    if(!this.records.has(record.operationId))await this.#save(record.phase==="executing"?{...record,phase:"receipt",receipt:{status:"uncertain",code:"PROVIDER_RESTARTED"}}:record);
    await rm(path);await syncDirectory(dirname(path));
  }
  get pendingIds(){return [...this.records.keys()];}
  get receipts(){return [...this.records.values()].filter(r=>r.phase==='receipt');}
  #serialize(fn){const result=this.chain.then(fn);this.chain=result.catch(()=>{});return result;}
  begin(operationId,sessionId){return this.#serialize(async()=>{
    if(!uuid(operationId)||!uuid(sessionId)||this.records.has(operationId)||
      [...this.records.values()].some(r=>r.sessionId===sessionId))throw Error('Duplicate operation or session');
    await this.#save({operationId,sessionId,phase:'executing'});
  });}
  appendEvent(operationId,event){return this.#serialize(async()=>{
    const r=this.records.get(operationId);
    if(r?.phase!=='executing')throw Error('Operation not executing');
    const events=r.events??[];
    if(events.some(e=>e.eventId===event.eventId))return;
    if(events.length>=10000)throw Error('Telemetry journal capacity reached');
    await this.#save({...r,events:[...events,event]});
  });}
  acknowledgeEvent(operationId,eventId){return this.#serialize(async()=>{
    const r=this.records.get(operationId);
    if(!r?.events?.some(e=>e.eventId===eventId))return false;
    await this.#save({...r,events:r.events.filter(e=>e.eventId!==eventId)});return true;
  });}
  complete(operationId,receipt){return this.#serialize(async()=>{
    const current=this.records.get(operationId);
    if(current?.phase!=='executing')throw Error('Operation not executing');
    await this.#save({...current,phase:'receipt',receipt});
  });}
  acknowledge(operationId){return this.#serialize(async()=>{
    if(this.records.get(operationId)?.phase!=='receipt'||this.records.get(operationId)?.events?.length)return false;
    await rm(join(this.root,operationId+'.json'));await syncDirectory(this.root);
    this.records.delete(operationId);return true;
  });}
}
