import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('../.github/scripts/merge-to-main.sh',import.meta.url));
const request='11111111-2222-3333-4444-555555555555';
const env={...process.env};for(const key of ['GITHUB_SHA','GITHUB_OUTPUT','GITHUB_STEP_SUMMARY','GIT_DIR','GIT_WORK_TREE'])delete env[key];
const run=(cwd,bin,args)=>execFileSync(bin,args,{cwd,env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const git=(cwd,...args)=>run(cwd,'git',args);
const merge=(cwd,...args)=>run(cwd,'bash',[script,...args]);
test('merge pipeline publishes only exact tested commit and deletes unchanged task ref, with stale requests rejected',async()=>{
 const root=await mkdtemp(join(tmpdir(),'agent-os-merge-'));
 try{
  const bare=join(root,'origin.git'),work=join(root,'work'),candidateDir=join(root,'candidate'),bundle=join(root,'candidate.bundle');
  git(root,'init','--bare',bare);git(root,'clone',bare,work);git(work,'switch','-c','main');
  git(work,'config','user.name','Test');git(work,'config','user.email','test@example.invalid');
  await writeFile(join(work,'main.txt'),'base\n');git(work,'add','.');git(work,'commit','-m','base');git(work,'push','origin','main');
  const base=git(work,'rev-parse','HEAD');git(work,'switch','-c','task/merge-fixture');
  await writeFile(join(work,'task.txt'),'verified\n');git(work,'add','.');git(work,'commit','-m','task');git(work,'push','origin','task/merge-fixture');
  const head=git(work,'rev-parse','HEAD');git(work,'switch','main');
  assert.throws(()=>merge(work,'prepare','task/merge-fixture','a'.repeat(40),request,bundle),/Task SHA no longer matches/);
  const out=merge(work,'prepare','task/merge-fixture',head,request,bundle);
  const candidate=out.match(/candidate=([0-9a-f]{40})/)[1];
  merge(work,'checkout-candidate',bundle,candidate,candidateDir);
  assert.equal(git(candidateDir,'rev-parse','HEAD'),candidate);
  assert.throws(()=>merge(work,'publish',bundle,base,head,'a'.repeat(40),'task/merge-fixture',request),/Bundle does not match/);
  assert.equal(git(work,'ls-remote','origin','refs/heads/main').split('\t')[0],base);
  merge(work,'publish',bundle,base,head,candidate,'task/merge-fixture',request);
  assert.equal(git(work,'ls-remote','origin','refs/heads/main').split('\t')[0],candidate);
  assert.equal(git(work,'ls-remote','origin','refs/heads/task/merge-fixture'),'');
 }finally{await rm(root,{recursive:true,force:true});}
});
