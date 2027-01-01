import {randomUUID} from 'node:crypto';

const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const url='https://agent-os.archeonis.dev/mcp';
const repo=s=>typeof s==='string'&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s);
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
const branch=s=>typeof s==='string'&&s.length>0&&s.length<=1024&&!/[\x00-\x20\x7f]/.test(s)&&!s.startsWith('-');

// Read only the control-plane startup envelope, not arbitrary task instructions.
// Legacy servers append the envelope as the final JSON line of the prompt.
export function handoffContext(job){
  const raw=job.bootstrap??JSON.parse(job.prompt.slice(job.prompt.lastIndexOf('\n')+1));
  // Keep the durable checkout binding compatible with existing sessions, while
  // accepting either startup-envelope vocabulary. Reject contradictory aliases.
  if((raw.goalId&&raw.planId&&raw.goalId!==raw.planId)||(raw.objectiveId&&raw.taskId&&raw.objectiveId!==raw.taskId))throw Error('Invalid bootstrap binding');
  const context={...raw,planId:raw.goalId??raw.planId,taskId:raw.objectiveId??raw.taskId};
  if(!uuid(context.delegationId)||context.delegationId!==job.assignmentId||context.sessionId!==job.sessionId||
    !uuid(context.planId)||!uuid(context.taskId)||!/^[a-f0-9]{64}$/.test(context.bootstrapToken??'')||
    !repo(context.repository)||!branch(context.branch))throw Error('Invalid bootstrap binding');
  return context;
}
export function scopedMcp(mcp,{fetcher=fetch}={}){
  if(mcp?.url!==url||!/^rp1_[A-Za-z0-9_-]{118}$/.test(mcp.token??''))throw Error('Invalid checkout grant');
  return async(name,args={})=>{
    const id=randomUUID();
    const response=await fetcher(url,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+mcp.token,'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}}),signal:AbortSignal.timeout(60000)});
    if(!response.ok)throw Error('Checkout MCP request failed');
    const r=await response.json();
    if(r.id!==id||r.error||r.result?.isError||r.result?.content?.length!==1||r.result.content[0]?.type!=='text')throw Error('Checkout MCP request rejected');
    return JSON.parse(r.result.content[0].text);
  };
}
export function checkoutOperation(job,mcp,{call=scopedMcp(mcp)}={}){
  let handoff;
  if(job.kind==='start')handoff=handoffContext(job);
  const publicPrompt=handoff? 'You are an Agent OS delegated worker. The provider has accepted this Objective and prepared its assigned branch using the native Git proxy. Do not accept or claim it again. Discover get_skill; load agentos-core and agentos-execution, and additional modules only as needed (legacy get_agent_os_skill if unavailable). Use the logical session UUID, and verify your assignment before work. Use the existing Git checkout; renew Git proxy access when needed.\n'+JSON.stringify({delegationId:handoff.delegationId,sessionId:job.sessionId,goalId:handoff.planId,objectiveId:handoff.taskId,repository:handoff.repository,branch:handoff.branch,title:handoff.title,instructions:handoff.instructions}):job.prompt;
  return {prompt:publicPrompt,async prepare(previous){
    let bound=previous;
    if(handoff){
      const a=await call('accept_delegated_objective',{delegationId:handoff.delegationId,sessionId:job.sessionId,bootstrapToken:handoff.bootstrapToken});
      if(a.delegationId!==handoff.delegationId||a.actor!==job.sessionId||a.goalId!==handoff.planId||a.objectiveId!==handoff.taskId||
        !uuid(a.assignmentId)||!repo(a.gitRepository)||!same(a.gitRepository,handoff.repository)||a.gitBranch!==handoff.branch)throw Error('Mismatched accepted assignment');
      bound={delegationId:a.delegationId,planId:a.goalId,taskId:a.objectiveId,actor:a.actor,assignmentId:a.assignmentId,gitRepository:a.gitRepository,gitBranch:a.gitBranch};
    }else{
      // A completed or revoked task can still receive an Inbox wake. Do not
      // refresh Git access after the original assignment has ended.
      if(!bound)return null;
      const d=await call('get_objective_delegation',{delegationId:job.assignmentId});
      if(d.status!=='accepted'||!d.leaseLive)return null;
      if(d.sessionId!==job.sessionId||d.goalId!==bound.planId||d.objectiveId!==bound.taskId)throw Error('Mismatched resumed assignment');
    }
    if(bound.delegationId!==job.assignmentId||bound.actor!==job.sessionId||!uuid(bound.assignmentId))throw Error('Mismatched checkout assignment');
    try{
      const {planId,taskId,actor,assignmentId}=bound;
      const access=await call('get_git_proxy_access',{planId,taskId,actor,assignmentId});
      if(access.planId!==planId||access.taskId!==taskId||access.actor!==actor||access.assignmentId!==assignmentId||
        !repo(access.gitRepository)||!same(access.gitRepository,bound.gitRepository)||access.gitBranch!==bound.gitBranch||access.transportVersion!==2||
        access.url!==`https://agent-os.archeonis.dev/api/agent-os/git/task/${planId}/${taskId}.git`||!branch(access.mergeTarget)||!access.gitAccessToken||!Number.isSafeInteger(access.expiresAt)||access.expiresAt<=Date.now())throw Error('Mismatched Git capability');
      let script;
      try {
        const reference=await call('get_skill_reference',{name:'agentos-git',path:'scripts/git-proxy-setup.mjs'});
        script=reference.content;
      } catch {
        const skill=await call('get_agent_os_skill');
        script=skill.files?.find(f=>f.path==='scripts/git-proxy-setup.mjs')?.content;
      }
      if(typeof script!=='string'||!script.startsWith('#!/usr/bin/env node')||script.length>250000)throw Error('Native proxy helper missing');
      return {bound,access,script,renew:!handoff,containerScript:checkoutScript};
    }catch(error){if(handoff)await this.failed(bound);throw error;}
  },async failed(bound){
    // Record a visible infrastructure blocker rather than starting an agent
    // against an empty directory or retrying under a different assignment.
    if(bound)await call('set_objective_status',{goalId:bound.planId,objectiveId:bound.taskId,actor:bound.actor,assignmentId:bound.assignmentId,status:'blocked',note:'Provider checkout preflight failed before the agent turn; inspect the provider setup and retry the delegation.'}).catch(()=>{});
  }};
}

// This body runs only in the same constrained container as the model, with the
// operation grant and helper source delivered on stdin, not via argv or logs.
export const checkoutScript = String.raw`
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const input=JSON.parse(fs.readFileSync(0,'utf8'));
const git=(args)=>cp.execFileSync('git',args,{cwd:'/workspace',encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:120000}).trim();
const home=process.env.HOME;
if(home!=='/codex-state/home')throw Error('Unexpected checkout home');
fs.mkdirSync(path.join(home,'.local/bin'),{recursive:true,mode:0o700});
const {access,script,renew}=input;
if(!renew){
  if(fs.readdirSync('/workspace').length)throw Error('Fresh checkout requires empty workspace');
  git(['init','--initial-branch',access.gitBranch==='agent-os-bootstrap'?'agent-os-bootstrap-empty':'agent-os-bootstrap']);
  git(['remote','add','origin','https://github.com/'+access.gitRepository+'.git']);
}else if(git(['symbolic-ref','--short','HEAD'])!==access.gitBranch)throw Error('Assigned branch changed');
const dir=fs.mkdtempSync('/tmp/agent-os-checkout-');
try{
 const helper=path.join(dir,'setup.mjs');fs.writeFileSync(helper,script,{mode:0o600,flag:'wx'});
 cp.execFileSync(process.execPath,[helper,...(renew?['--renew']:[])],{cwd:'/workspace',input:JSON.stringify(access),stdio:['pipe','ignore','pipe'],timeout:180000});
 if(git(['symbolic-ref','--short','HEAD'])!==access.gitBranch||git(['rev-parse','--symbolic-full-name','@{upstream}'])!=='refs/remotes/agent-os/'+access.gitBranch)throw Error('Checkout verification failed');
 if(!renew&&git(['status','--porcelain']))throw Error('Initial checkout not clean');
 git(['rev-parse','--verify','HEAD']);
}finally{fs.rmSync(dir,{recursive:true,force:true});}
`;
