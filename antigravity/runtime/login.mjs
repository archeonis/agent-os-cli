import {execFileSync} from 'node:child_process';
import {mkdir,chmod,lstat,writeFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {join,resolve} from 'node:path';
import {detectEngine,engineEnv} from '../../shared/runtime/container-engine.mjs';
import {podmanArgs,selinuxEnabled,assertNoManagedContainers,containerName} from '../../shared/runtime/local-provider.mjs';
import {acquireHostLock} from '../../shared/runtime/host-lock.mjs';
const [rootArg,engine,image]=process.argv.slice(2);
if(!rootArg?.startsWith('/')||!['docker','podman'].includes(engine)||!/^(sha256:)?[a-f0-9]{64}$/.test(image??''))throw Error('Invalid managed login configuration');
const root=resolve(rootArg),authRoot=join(root,'auth'),profile=join(root,'login-profile'),workspace=join(root,'login-workspace');
for(const p of [root,authRoot,profile,workspace]){
  await mkdir(p,{recursive:true,mode:0o700});const st=await lstat(p);
  if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid())throw Error('Unsafe managed login directory');await chmod(p,0o700);
}
const pass=join(authRoot,'keyring-password');
try{await writeFile(pass,randomBytes(32).toString('hex')+'\n',{mode:0o600,flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
const st=await lstat(pass);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.nlink!==1)throw Error('Unsafe keyring password');
const lock=await acquireHostLock(join(root,'provider.guard'),'Stop the provider before login');
try{
  await assertNoManagedContainers([root],{podman:engine});
  const e=detectEngine(engine);
  const run=(cmd,interactive=false)=>execFileSync(engine,podmanArgs({engine,rootless:e.rootless,name:containerName('managed-login',root),workspace,codexHome:profile,authRoot,image,runtime:'antigravity',selinux:selinuxEnabled(),interactive},[cmd]),{env:engineEnv(),stdio:interactive?'inherit':['ignore','ignore','ignore'],timeout:interactive?20*60_000:60_000});
  // Refuse to start a provider if the dedicated keyring is not functional.
  run('keyring-test');
  try{run('status');console.log('Managed Antigravity account is signed in.');}
  catch{console.log('Sign in with your own Google AI account using the official Antigravity CLI.');run('login',true);run('status');}
  await mkdir(join(profile,'.gemini'),{recursive:true,mode:0o700});
}finally{await lock();}
