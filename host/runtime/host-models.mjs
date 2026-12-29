import {mkdir,readFile,open,rename,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {syncDirectory} from '../../shared/runtime/durable-directory.mjs';
export const runtimes=['codex','claude','antigravity'];
export const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
export const profilePattern=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
export function validateProfile(v){if(typeof v!=='string'||!profilePattern.test(v))throw Error('Invalid login profile');return v;}
export function profileRoot(root,runtime,profile='default'){validateProfile(profile);return profile==='default'?join(root,runtime):join(root,runtime,'profiles',profile);}
const entryKey=e=>e.runtime+':'+(e.profile??'default');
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
  constructor({root,adapters}){Object.assign(this,{root,adapters});this.activeSessions=new Set();this.activeRuntimes=new Map();this.routing=0;}
  async models(){
    const out=[];
    for(const entry of this.adapters)out.push(...entry.models.map(model=>validateModel(entry.runtime,model)));
    return [...new Set(out)];
  }
  async available(){return true;} // even with no models, receive policy/receipt and advertise
  async canAcceptOffer(job){
    if(this.routing||this.activeSessions.has(job.sessionId))return false;
    const prior=await readJson(join(this.root,'routes',job.sessionId+'.json'));
    const allowed=new Set(job.allowedModels??[]);
    const entries=this.adapters.filter(e=>prior?e.runtime===prior.runtime&&(e.profile??'default')===(prior.profile??'default')&&e.models.includes(prior.model)&&allowed.has(validateModel(e.runtime,prior.model)):e.models.some(m=>allowed.has(validateModel(e.runtime,m))));
    // An invalid or disallowed operation must reach normal rejection, rather
    // than permanently wedging the FIFO queue. A busy valid profile waits.
    if(!entries.length)return true;
    return entries.some(e=>!this.#busy(e));
  }
  async execute(job,context){
    if(job.environmentId!=='host'||!uuid(job.sessionId)||!Array.isArray(job.allowedModels)||job.allowedModels.length>128||job.allowedModels.some(id=>typeof id!=='string')||new Set(job.allowedModels).size!==job.allowedModels.length)throw Error('Invalid host operation');
    if(this.activeSessions.has(job.sessionId))return {status:'failed',code:'SESSION_BUSY'};
    this.activeSessions.add(job.sessionId);this.routing++;
    let routed=false;const releaseRouting=()=>{if(!routed){routed=true;this.routing--;context.onRouted?.();}};
    try{return await this.#execute(job,context,releaseRouting);}finally{releaseRouting();this.activeSessions.delete(job.sessionId);}
  }
  async #execute(job,context,releaseRouting){
    const allowed=new Set(job.allowedModels),path=join(this.root,'routes',job.sessionId+'.json');
    const prior=await readJson(path);
    if(job.kind==='stop')return {status:'failed',code:'STOP_REQUIRES_SAFE_BOUNDARY'};
    let selected=prior, fresh=false;
    if(job.kind==='start'&&!prior){
      let blocked=false;
      for(const entry of this.adapters){
        const model=entry.models.find(m=>allowed.has(validateModel(entry.runtime,m)));
        if(!model)continue;
        if(this.#busy(entry)||entry.adapter.available&&!await entry.adapter.available()){blocked=true;continue;}
        selected={runtime:entry.runtime,model,...(entry.profile&&entry.profile!=='default'?{profile:entry.profile}:{})};break;
      }
      if(!selected)return {status:'failed',code:blocked?'RUNTIME_UNAVAILABLE':'MODEL_NOT_ALLOWED'};
      fresh=true;
    }else if(job.kind!=='resume'||!prior)return {status:'failed',code:'SESSION_ROUTE_MISSING'};
    const entry=this.adapters.find(e=>e.runtime===selected.runtime&&(e.profile??"default")===(selected.profile??"default")&&e.models.includes(selected.model));
    if(!entry||!allowed.has(validateModel(selected.runtime,selected.model)))return {status:'failed',code:'MODEL_NOT_ALLOWED'};
    // Codex refresh and Antigravity's writable auth mount are shared mutable
    // state: do not run two consumers on one managed credential store.
    // Claude's setup token is immutable; its session storage is isolated.
    if(this.#busy(entry))return {status:'failed',code:'RUNTIME_BUSY'};
    const key=entryKey(entry);this.activeRuntimes.set(key,(this.activeRuntimes.get(key)??0)+1);
    try {
      if(entry.adapter.available&&!await entry.adapter.available())return {status:'failed',code:'RUNTIME_UNAVAILABLE'};
      if(fresh)await saveJson(path,selected);
      releaseRouting();
      // Never fallback to another runtime for wakeups or a failed turn.
      return await entry.adapter.execute({...job,environmentId:'host',model:selected.model},context);
    } finally {this.activeRuntimes.set(key,this.activeRuntimes.get(key)-1);}
  }
  #busy(entry){return entry.runtime!=='claude'&&(this.activeRuntimes.get(entryKey(entry))??0)>0;
  }
}
