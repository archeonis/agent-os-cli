import {mkdir,readFile,writeFile,lstat,chmod,rename,rm,mkdtemp} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {acquireHostLock} from '../../shared/runtime/host-lock.mjs';
import {assertNoManagedContainers} from '../../shared/runtime/local-provider.mjs';
import {profileRoot} from './host-models.mjs';

const requestPath=root=>join(root,'maintenance-request');
const ackPath=(root,id)=>join(root,'maintenance-ack-'+id);
const valid=id=>/^[a-f0-9-]{36}$/.test(id);
async function optionalRead(path){try{return await readFile(path,'utf8');}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function directory(path){try{const st=await lstat(path);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid())throw Error('Unsafe host directory');return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}

// No new claims once maintenance begins, including offers being checked asynchronously.
// Acknowledge only after all executions AND durable receipts have settled.
export async function watchMaintenance(root,service){
  let busy=false,closed=false;
  async function poll(){
    if(busy||closed)return;
    busy=true;
    try{
      const id=await optionalRead(requestPath(root));
      if(closed)return;
      if(id===null){if(service.draining)service.setDraining(false);return;}
      if(!valid(id))throw Error('Invalid maintenance request');
      service.setDraining(true);
      if(service.drained)await writeFile(ackPath(root,id),id,{mode:0o600});
    }catch{service.setDraining(true);}
    finally{busy=false;}
  }
  await poll();
  const timer=setInterval(()=>void poll(),250);timer.unref();
  return ()=>{closed=true;clearInterval(timer);};
}

export async function drainHost(root,stop,{timeout=30000,interval=250}={}){
  const id=randomUUID(),request=requestPath(root),ack=ackPath(root,id);
  // Caller owns the stable maintenance lock. A stale request can be replaced.
  await rm(request,{force:true});
  await writeFile(request,id,{mode:0o600,flag:'wx'});
  try{
    const deadline=Date.now()+timeout;
    do{
      if(await optionalRead(ack)===id){await stop();return;}
      await delay(interval);
    }while(Date.now()<deadline);
    throw Error('Host did not drain safely. The update can retry after active work finishes. No running work was stopped.');
  }finally{await rm(request,{force:true});await rm(ack,{force:true});}
}

export async function refreshDaemon({root,settings,service,supportsDrain,rollbackService,drainTimeout=10*60*1000,lock=acquireHostLock}){
  if(!settings)return false;
  const running=service('is-active');
  if(running){
    if(!supportsDrain)throw Error('This installed daemon predates safe automatic upgrades. Wait for active work, run agent-os stop, then rerun the installer and agent-os start. No service files were changed.');
    await drainHost(root,()=>service('stop'),{timeout:drainTimeout});
  }
  const install=async controller=>{
    const unlock=await lock(join(root,'host.guard'),'Host daemon still active');
    try{controller('install');}finally{await unlock();}
    if(running)controller('start');
  };
  try{await install(service);}
  catch(error){
    if(rollbackService){
      try{
        // Never interrupt a task if a partially started replacement became active.
        if(service('is-active'))await drainHost(root,()=>service('stop'),{timeout:drainTimeout});
        await install(rollbackService);
      }catch(rollback){throw new AggregateError([error,rollback],'Daemon refresh failed and automatic rollback could not finish');}
    }
    throw error;
  }
  return true;
}

export async function disconnectHost({config,root,settings,service,checkContainers=assertNoManagedContainers,lock=acquireHostLock}){
  const haveConfig=await directory(config),haveRoot=await directory(root);
  if(!haveConfig&&!haveRoot)return null;
  if(service('is-active'))throw Error('Revoke the provider in Agent OS, finish active work, then run agent-os stop before disconnecting');
  // Disable even a failed/inactive registered service so it cannot return on login.
  if(settings)service('stop');
  const unlock=haveRoot?await lock(join(root,'host.guard'),'Host daemon still active'):async()=>{};
  try{
    if(settings){
      const roots=[];
      for(const [runtime,c] of Object.entries(settings.runtimes??{})){
        for(const profile of ['default',...(c.profiles??[])]){
          const path=profileRoot(root,runtime,profile);
          roots.push(path);if(runtime==='codex')roots.push(join(path,'account'));
        }
      }
      if(roots.length)await checkContainers(roots,{podman:settings.engine});
    }
    const parent=join(dirname(root),'agent-os-disconnected');
    await mkdir(parent,{recursive:true,mode:0o700});await directory(parent);await chmod(parent,0o700);
    const backup=await mkdtemp(join(parent,'host-'));await chmod(backup,0o700);
    const moved=[];
    try{
      for(const [exists,from,name] of [[haveConfig,config,'config'],[haveRoot,root,'state']]){
        if(exists){const to=join(backup,name);await rename(from,to);moved.push([to,from]);}
      }
    }catch(e){for(const [to,from] of moved.reverse())await rename(to,from);await rm(backup,{recursive:true,force:true});throw e;}
    return backup;
  }finally{await unlock();}
}
