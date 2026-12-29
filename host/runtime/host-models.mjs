import {mkdir,readFile,open,rename,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {syncDirectory} from '../../shared/runtime/durable-directory.mjs';
export const runtimes=['codex','claude','antigravity'];
export const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
export const modelPattern=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export function validateModel(runtime,model){
  if(!runtimes.includes(runtime)||typeof model!=='string'||!modelPattern.test(model)||['auto','default','sonnet','opus','haiku','latest'].includes(model.toLowerCase()))throw Error('Use an exact vendor model ID, not an alias');
  return runtime+':'+model;
}
export async function readJson(path,fallback=null){try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}}
export async function saveJson(path,data){
  await mkdir(dirname(path),{recursive:true,mode:0o700});
  const tmp=path+'.'+randomUUID(),file=await open(tmp,'wx',0o600);
  try{await file.writeFile(JSON.stringify(data));await file.sync();}finally{await file.close();}
  try{await rename(tmp,path);await syncDirectory(dirname(path));}finally{await rm(tmp,{force:true});}
}
// Choose only from the intersection of host configuration and server policy.
// The persisted route is immutable for the logical session, even on restart.
export class HostAdapter {
  constructor({root,adapters}){Object.assign(this,{root,adapters});this.activeSessions=new Set();this.activeRuntimes=new Map();}
  async models(){
    const out=[];
    for(const entry of this.adapters)out.push(...entry.models.map(model=>validateModel(entry.runtime,model)));
    return out;
  }
  async available(){return true;} // even with no models, receive policy/receipt and advertise
  async execute(job,context){
    if(job.environmentId!=='host'||!uuid(job.sessionId)||!Array.isArray(job.allowedModels)||job.allowedModels.length>128||job.allowedModels.some(id=>typeof id!=='string')||new Set(job.allowedModels).size!==job.allowedModels.length)throw Error('Invalid host operation');
    if(this.activeSessions.has(job.sessionId))return {status:'failed',code:'SESSION_BUSY'};
    this.activeSessions.add(job.sessionId);
    try{return await this.#execute(job,context);}finally{this.activeSessions.delete(job.sessionId);}
  }
  async #execute(job,context){
    const allowed=new Set(job.allowedModels),path=join(this.root,'routes',job.sessionId+'.json');
    const prior=await readJson(path);
    if(job.kind==='stop')return {status:'failed',code:'STOP_REQUIRES_SAFE_BOUNDARY'};
    let selected=prior, fresh=false;
    if(job.kind==='start'&&!prior){
      let blocked=false;
      for(const entry of this.adapters){
        const model=entry.models.find(m=>allowed.has(validateModel(entry.runtime,m)));
        if(!model)continue;
        if(this.#busy(entry.runtime)||entry.adapter.available&&!await entry.adapter.available()){blocked=true;continue;}
        selected={runtime:entry.runtime,model};break;
      }
      if(!selected)return {status:'failed',code:blocked?'RUNTIME_UNAVAILABLE':'MODEL_NOT_ALLOWED'};
      fresh=true;
    }else if(job.kind!=='resume'||!prior)return {status:'failed',code:'SESSION_ROUTE_MISSING'};
    const entry=this.adapters.find(e=>e.runtime===selected.runtime&&e.models.includes(selected.model));
    if(!entry||!allowed.has(validateModel(selected.runtime,selected.model)))return {status:'failed',code:'MODEL_NOT_ALLOWED'};
    // Codex refresh and Antigravity's writable auth mount are shared mutable
    // state: do not run two consumers on one managed credential store.
    // Claude's setup token is immutable; its session storage is isolated.
    if(this.#busy(entry.runtime))return {status:'failed',code:'RUNTIME_BUSY'};
    this.activeRuntimes.set(entry.runtime,(this.activeRuntimes.get(entry.runtime)??0)+1);
    try {
      if(entry.adapter.available&&!await entry.adapter.available())return {status:'failed',code:'RUNTIME_UNAVAILABLE'};
      if(fresh)await saveJson(path,selected);
      // Never fallback to another runtime for wakeups or a failed turn.
      return await entry.adapter.execute({...job,environmentId:'host',model:selected.model},context);
    } finally {this.activeRuntimes.set(entry.runtime,this.activeRuntimes.get(entry.runtime)-1);}
  }
  #busy(runtime){return runtime!=='claude'&&(this.activeRuntimes.get(runtime)??0)>0;
  }
}
