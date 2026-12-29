import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,readlink,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compareVersions,parseLatestRelease,installationPaths,currentInstallation,activateRelease,updateCli,updateScheduleSpec} from '../runtime/cli-updater.mjs';
const a='a'.repeat(64),b='b'.repeat(64),lock=async()=>async()=>{};
async function sandbox(fn){const home=await mkdtemp(join(tmpdir(),'agent-os-update-'));try{const p=installationPaths(home);await mkdir(p.releases,{recursive:true,mode:0o700});await mkdir(join(home,'.local','bin'),{recursive:true});await fn(home,p);}finally{await rm(home,{recursive:true,force:true});}}
async function release(root,version){await mkdir(join(root,'bin'),{recursive:true,mode:0o700});await writeFile(join(root,'package.json'),JSON.stringify({version}));return join(root,'bin','agent-os');}
function latest(version='0.8.0',platform=process.platform,arch=process.arch){const name='agent-os-'+platform+'-'+(arch==='x64'?'amd64':arch)+'.tar.gz';return {tag_name:'v'+version,draft:false,prerelease:false,assets:[name,name+'.sha256'].map(name=>({name,state:'uploaded'}))};}
test('only newer stable semantic releases with both platform assets are accepted',()=>{
  assert.equal(compareVersions('0.10.0','0.9.9'),1);assert.equal(compareVersions('0.7.1','0.7.1'),0);assert.equal(compareVersions('0.7.0','0.7.1'),-1);
  assert.throws(()=>compareVersions('0.8.0-rc.1','0.7.1'));
  assert.deepEqual(parseLatestRelease(latest('0.8.0','linux','arm64'),'linux','arm64'),{tag:'v0.8.0',version:'0.8.0'});
  for(const item of [{...latest(),draft:true},{...latest(),prerelease:true},{...latest(),tag_name:'v0.8.0-rc.1'},{...latest(),assets:[]}])assert.throws(()=>parseLatestRelease(item));
});
test('update uses installed trusted installer with exact release tag and never downgrades',()=>sandbox(async(home,p)=>{
  const old=join(p.releases,a),bin=await release(old,'0.7.1');await symlink(bin,p.bin);
  const runs=[],run=async(...args)=>runs.push(args),fetcher=async()=>({ok:true,text:async()=>JSON.stringify(latest())});
  assert.equal(await updateCli({home,run,fetcher,log:()=>{}}),true);
  assert.deepEqual(runs,[['sh',[join(old,'scripts/install.sh'),'--tag','v0.8.0']]]);
  assert.equal(await updateCli({home,run,fetcher:async()=>({ok:true,text:async()=>JSON.stringify(latest('0.7.0'))}),log:()=>{}}),false);
  assert.equal(runs.length,1);
}));
test('release activation refreshes daemon before atomic link switch and retains prior install',()=>sandbox(async(home,p)=>{
  const old=join(p.releases,a),oldBin=await release(old,'0.7.1');await symlink(oldBin,p.bin);
  const stage=join(p.releases,'.install.TEST'),next=join(p.releases,b);await release(stage,'0.8.0');
  const called=[];
  const result=await activateRelease(b,{home,stage,lock,run:async(bin,args)=>{assert.equal(await readlink(p.bin),oldBin);called.push([bin,args]);},schedule:async()=>{assert.equal(await readlink(p.bin),join(next,'bin','agent-os'));called.push('schedule');},log:()=>{}});
  assert.equal(result.version,'0.8.0');assert.deepEqual(called,[[join(next,'bin','agent-os'),['refresh-daemon']],'schedule']);
  assert.equal((await currentInstallation(home)).root,next);
}));
test('failed daemon refresh keeps current executable unchanged; old staged release cannot overwrite new one',()=>sandbox(async(home,p)=>{
  const old=join(p.releases,a),bin=await release(old,'0.7.1');await symlink(bin,p.bin);
  const stage=join(p.releases,'.install.TEST');await release(stage,'0.8.0');
  await assert.rejects(activateRelease(b,{home,stage,lock,run:async()=>{throw Error('Host did not drain')},schedule:async()=>assert.fail(),log:()=>{}}),/did not drain/);
  assert.equal(await readlink(p.bin),bin);
  await release(stage,'0.7.0');await activateRelease(b,{home,stage,lock,run:async()=>assert.fail(),schedule:async()=>{},log:()=>{}});
  assert.equal(await readlink(p.bin),bin);
}));
test('update timer runs independently and keeps the stable executable path',()=>{
  const linux=updateScheduleSpec('/home/A B','linux','/usr/bin');
  assert.match(linux.service,/ExecStart="\/home\/A B\/\.local\/bin\/agent-os" update cli/);
  assert.match(linux.timer,/Persistent=true/);assert.match(linux.timer,/OnCalendar=hourly/);
  const mac=updateScheduleSpec('/Users/A & B','darwin','/opt/homebrew/bin:/usr/bin');
  assert.match(mac.plist,/A &amp; B\/\.local\/bin\/agent-os/);assert.match(mac.plist,/<integer>3600<\/integer>/);assert.doesNotMatch(mac.plist,/KeepAlive|RunAtLoad/);
});
