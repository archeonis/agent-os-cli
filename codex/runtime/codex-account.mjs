import {syncDirectory} from '../../shared/runtime/durable-directory.mjs';
import { constants } from 'node:fs';
import { mkdir,lstat,open,rename,rm,rmdir } from 'node:fs/promises';
import { join,resolve,dirname } from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
import { LocalProvider,assertNoManagedContainers } from './local-provider.mjs';
import { acquireHostLock } from './host-lock.mjs';

export const DEFAULT_CODEX_IMAGE='agent-os-codex:0.175.0';
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
async function privateDir(p){
  await mkdir(p,{recursive:true,mode:0o700});
  const st=await lstat(p);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0)throw Error('Unsafe credential directory');
}
async function authFile(p,{durable=false}={}){
  const f=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const st=await f.stat();if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.nlink!==1||st.size>128*1024)throw Error('Unsafe managed credential file');
    const data=await f.readFile();let value;
    try{value=JSON.parse(data.toString('utf8'));}catch{throw Error('Invalid managed Codex credential file');}
    if(value.auth_mode!==undefined&&value.auth_mode!=='chatgpt'||!value.tokens||
      typeof value.tokens.access_token!=='string'||!value.tokens.access_token||
      typeof value.tokens.refresh_token!=='string'||!value.tokens.refresh_token||
      value.OPENAI_API_KEY)throw Error('Official managed ChatGPT login required');
    if(durable)await f.sync();
    return {data,accountId:value.tokens.account_id??null,accessToken:value.tokens.access_token,refreshFingerprint:createHash("sha256").update(value.tokens.refresh_token).digest("hex")};
  }finally{await f.close();}
}
async function atomicSave(path,data){
  const tmp=join(dirname(path),'.auth-'+randomUUID());
  try{
    const f=await open(tmp,'wx',0o600);try{await f.writeFile(data);await f.sync();}finally{await f.close();}
    await rename(tmp,path);await syncDirectory(dirname(path));
  }finally{await rm(tmp,{force:true});}
}
// One consenting host user and one native managed Codex login per profile.
// Host workers use the pinned App Server's external-token protocol: the broker
// retains the refresh token exclusively, and hands out access-only snapshots.
// Legacy standalone providers retain the original one-consumer staging path.
// Never read the user's ~/.codex or send credentials to Agent OS.
// The kernel guard expires on process death. The recovery marker is durable:
// an ambiguous operation requires explicit fresh login, not credential replay.
export class CodexAccount {
  #tail=Promise.resolve(); #borrowers=0; #unlock;
  #serial(fn){
    const next=this.#tail.then(fn);
    this.#tail=next.catch(()=>{});
    return next;
  }
  constructor({root,providerId,image=DEFAULT_CODEX_IMAGE,createProvider=options=>new LocalProvider(options),checkRecovery=assertNoManagedContainers}){
    if(!uuid(providerId))throw Error('Invalid provider ID');
    this.root=resolve(root);this.providerId=providerId;this.image=image;this.createProvider=createProvider;this.checkRecovery=checkRecovery;
    this.accountRoot=join(this.root,'account');this.accountPath=join(this.accountRoot,providerId,'codex','auth.json');this.lock=join(this.root,'account.lock');this.guard=join(this.root,'account.guard');
  }
  async #acquire(){
    await privateDir(this.root);await privateDir(this.accountRoot);
    return acquireHostLock(this.guard,'Codex account busy: another local process owns the credential lock');
  }
  async #markerExists(){
    try{
      const st=await lstat(this.lock);
      if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0)
        throw Error('Unsafe account recovery marker');
      return true;
    }catch(e){if(e.code==='ENOENT')return false;throw e;}
  }
  async #syncRoot(){await syncDirectory(this.root);}
  async #mark(){await mkdir(this.lock,{mode:0o700});await this.#syncRoot();}
  async #clear(){await rmdir(this.lock);await this.#syncRoot();}
  async credentialFingerprint(){return (await authFile(this.accountPath)).refreshFingerprint;}
  async available(){
    let release;
    try{
      release=await this.#acquire();
      if(await this.#markerExists())return false;
      await authFile(this.accountPath);return true;
    }catch{return false;}finally{await release?.();}
  }
  async #external(){
    if(await this.#markerExists())throw Error('Codex credential recovery required: sign in again locally');
    await privateDir(join(this.accountRoot,this.providerId));
    await privateDir(dirname(this.accountPath));
    const {accountId,accessToken}=await authFile(this.accountPath);
    if(typeof accountId!=='string'||!accountId)throw Error('Managed Codex account ID required; sign in again locally');
    return {accessToken,chatgptAccountId:accountId,chatgptPlanType:null};
  }
  async availableParallel(){
    return this.#serial(async()=>{
      let release;
      try{
        if(!this.#borrowers)release=await this.#acquire();
        await this.#external();return true;
      }catch{return false;}finally{await release?.();}
    });
  }
  // The host guard stays held through the last consumer, blocking another
  // process's login/staging. Only the broker launches native token refresh.
  // A concurrent 401 uses the token already refreshed by a different worker.
  async borrow(){
    return this.#serial(async()=>{
      if(!this.#borrowers)this.#unlock=await this.#acquire();
      let snapshot;
      try{snapshot=await this.#external();}
      catch(error){if(!this.#borrowers){const release=this.#unlock;this.#unlock=undefined;await release();}throw error;}
      this.#borrowers++;
      const accountId=snapshot.chatgptAccountId;
      let released=false;
      const assertBound=current=>{
        if(released)throw Error('Codex authorization released');
        if(current.chatgptAccountId!==accountId)throw Error('Codex account changed; local sign-in required');
      };
      return {
        accountAuth:{
          credentials:()=>this.#serial(async()=>{
            const current=await this.#external();assertBound(current);
            snapshot=current;return {...current};
          }),
          refresh:params=>this.#serial(async()=>{
            if(released||params?.reason!=='unauthorized'||(params.previousAccountId!=null&&params.previousAccountId!==accountId))
              throw Error('Invalid Codex token refresh request');
            let current=await this.#external();assertBound(current);
            if(current.accessToken===snapshot.accessToken){
              // A crash between the native refresh and its confirmed durable
              // result must never cause us to replay a possibly rotated token.
              await this.#mark();
              const provider=this.createProvider({root:this.accountRoot,image:this.image});
              await provider.refreshAccount(this.providerId);
              const fresh=await authFile(this.accountPath,{durable:true});
              if(fresh.accountId!==accountId||fresh.accessToken===current.accessToken)
                throw Error('Codex credential refresh unconfirmed; local sign-in required');
              // Persist the native file's directory entry before clearing the fence.
              await syncDirectory(dirname(this.accountPath));
              await this.#clear();
              current=await this.#external();assertBound(current);
            }
            snapshot=current;return {...current};
          }),
        },
        release:()=>this.#serial(async()=>{
          if(released)return;
          released=true;snapshot=null;
          if(--this.#borrowers===0){const release=this.#unlock;this.#unlock=undefined;await release();}
        }),
      };
    });
  }
  async login(){
    const release=await this.#acquire();
    try{
      if(await this.#markerExists()){
        // Old empty lock directories and interrupted operations are treated
        // alike. The exclusive kernel guard proves no new-version process is
        // using these credentials; Podman must also have no managed container.
        await this.checkRecovery([this.root,this.accountRoot]);
      }else await this.#mark();
      const provider=this.createProvider({root:this.accountRoot,image:this.image});
      await provider.login(this.providerId);
      // Do not trust a failed or partial login, and never copy or print tokens.
      // Only a confirmed fresh official login clears the recovery marker.
      await authFile(this.accountPath);
      await this.#clear();
    }finally{await release();}
  }
  async stage(sessionId){
    if(!uuid(sessionId))throw Error('Invalid session ID');
    const unlock=await this.#acquire();
    let copied=false,marked=false;
    const base=join(this.root,sessionId),dir=join(base,'codex'),path=join(dir,'auth.json');
    try{
      if(await this.#markerExists())throw Error('Codex credential recovery required: sign in again locally');
      await this.#mark();marked=true;
      await privateDir(join(this.accountRoot,this.providerId));
      await privateDir(dirname(this.accountPath));
      const source=await authFile(this.accountPath);
      await privateDir(base);await privateDir(dir);
      // No inherited or independently managed session credential is overwritten.
      const f=await open(path,'wx',0o600);copied=true;
      try{await f.writeFile(source.data);await f.sync();}finally{await f.close();}
      let released=false;
      return async ({safe}={})=>{
        if(released)return;released=true;
        try{
          if(!safe)throw Error('Codex credential outcome uncertain; local sign-in required');
          const refreshed=await authFile(path);
          if(source.accountId!==refreshed.accountId)throw Error('Codex account changed; local sign-in required');
          await atomicSave(this.accountPath,refreshed.data);
          await rm(path);await this.#clear();
        }finally{await unlock();}
      };
    }catch(error){
      try{
        if(copied)throw Error('Credential staging uncertain; local sign-in required');
        if(marked)await this.#clear();
        throw error;
      }finally{await unlock();}
    }
  }
}
