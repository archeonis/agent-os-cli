import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,writeFile,readFile,lstat,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {podmanArgs} from './local-provider.mjs';
import {detectEngine,engineEnv} from './container-engine.mjs';
const [runtime,engine,image]=process.argv.slice(2);
if(process.platform==='darwin'){
  const base=join(homedir(),'.local','share');
  await mkdir(base,{recursive:true});
  const dir=await mkdtemp(join(base,'agent-os-mount-check-'));
  try{
    const workspace=join(dir,'workspace'),state=join(dir,'state');
    await mkdir(workspace,{mode:0o700});await mkdir(state,{mode:0o700});
    await writeFile(join(state,'input'),'test',{mode:0o600});
    const info=detectEngine(engine);
    const args=podmanArgs({engine,rootless:info.rootless,name:'agent-os-mount-check-'+process.pid,workspace,codexHome:state,image,runtime},[]);
    const i=args.indexOf('--entrypoint');
    args.splice(i+1,1,'node');
    args.push('-e',`const fs=require('fs');const dir=${JSON.stringify(runtime==='claude'?'/claude-state':'/codex-state')};if(fs.readFileSync(dir+'/input','utf8')!=='test')process.exit(1);fs.writeFileSync(dir+'/output','ok',{mode:0o600});fs.writeFileSync('/workspace/output','ok',{mode:0o600});`);
    execFileSync(engine,args,{env:engineEnv(),timeout:120000,stdio:'ignore'});
    for(const f of [join(state,'output'),join(workspace,'output')]){
      const st=await lstat(f);if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)!==0||await readFile(f,'utf8')!=='ok')throw Error('Unsafe VM file ownership');
    }
  }catch{throw Error('Container bind-mount permission check failed. Share your home directory with Docker Desktop or Podman Machine, ensure rootless Podman, and retry. No subscription credential was used.');}
  finally{await rm(dir,{recursive:true,force:true});}
}
