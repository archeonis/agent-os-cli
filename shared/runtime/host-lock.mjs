import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

// Linux flock locks the open file description, not its pathname. The helper
// inherits fd 3, so after it exits the Node descriptor still owns the lock.
// Closing that descriptor (including on SIGKILL) releases the kernel lock.
// Never unlink guard files: doing so could introduce two independent inodes.
export async function acquireHostLock(path, busyMessage, waitSeconds=0) {
  const file=await open(path,constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
  try{
    const st=await file.stat();
    if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.nlink!==1)
      throw Error('Unsafe local lock file');
    const code=await new Promise((resolve,reject)=>{
      const mac=process.platform==='darwin';
      const helper=mac?fileURLToPath(new URL('./agent-os-flock',import.meta.url)):'flock';
      const args=mac?[String(waitSeconds)]:[...(waitSeconds>0?['--timeout',String(waitSeconds)]:['--nonblock']),'--exclusive','--conflict-exit-code','75','3'];
      const child=spawn(helper,args,{
        stdio:['ignore','ignore','ignore',file.fd],shell:false,
      });
      child.once('error',()=>reject(Error(mac?'Install the Agent OS macOS release (includes its native lock helper)':'Install util-linux (flock) to use the local provider')));
      child.once('close',resolve);
    });
    if(code===75)throw Error(busyMessage);
    if(code!==0)throw Error('Unable to verify local process lock');
    let released=false;
    return async()=>{if(!released){released=true;await file.close();}};
  }catch(error){await file.close();throw error;}
}
