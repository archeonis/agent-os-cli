import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {serviceSpec,launchAgentPlist,linuxUnit,manageService} from '../shared/runtime/service-manager.mjs';
const id='00000000-0000-4000-8000-000000000001';
test('launchd uses host Node, private config directory, login behavior and escaped XML',()=>{
 const s=serviceSpec('claude',id,{platform:'darwin',home:'/Users/A & B',uid:501});
 const p=launchAgentPlist(s,'/Users/A & B/node','/opt/homebrew/bin:/usr/bin');
 assert.equal(s.target,'gui/501/dev.archeonis.agent-os.claude.'+id);
 assert.match(p,/RunAtLoad<\/key><true\/>/);assert.match(p,/KeepAlive<\/key><true\/>/);
 assert.match(p,/A &amp; B\/node/);assert.match(p,/provider-launch.mjs/);assert.doesNotMatch(p,/subscription-token/);
});
test('systemd unit uses the bundled Node and preserves user credential directives',()=>{
 const result=linuxUnit('[Service]\nExecStart=/usr/bin/env node %h/.local/lib/provider.mjs\nLoadCredential=provider-token:%h/.config/token\n','/home/a space/node','/usr/bin');
 assert.match(result,/ExecStart="\/home\/a space\/node" "%h\/\.local\/lib\/provider\.mjs"/);
 assert.match(result,/LoadCredential=provider-token/);
});
test('launchd start/stop calls target only registered user agent, with persistent opt-in/out',()=>{
 const home=mkdtempSync(join(tmpdir(),'agent-os-service-'));const opts={platform:'darwin',home,uid:501};const s=serviceSpec('codex',undefined,opts);
 mkdirSync(dirname(s.plist),{recursive:true});writeFileSync(s.plist,'x');
 const calls=[];let active=false;
 const run=(bin,args)=>{calls.push([bin,args]);if(args[0]==='print'&&!active)throw Error('not loaded');if(args[0]==='bootstrap')active=true;if(args[0]==='bootout')active=false;};
 try{
  manageService('start','codex',undefined,{...opts,run});
  assert.ok(calls.some(([bin,a])=>bin==='launchctl'&&a[0]==='bootstrap'&&a[1]===s.domain&&a[2]===s.plist));
  manageService('stop','codex',undefined,{...opts,run});
  assert.ok(calls.some(([,a])=>a[0]==='disable'&&a[1]===s.target));
  assert.ok(calls.some(([,a])=>a[0]==='bootout'&&a[1]===s.target));
 }finally{rmSync(home,{recursive:true,force:true});}
});
