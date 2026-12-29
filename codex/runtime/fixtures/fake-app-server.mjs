import {createInterface} from 'node:readline';
import {writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
const dir=process.argv[2];
const file=join(dir,'fake-thread');
const send=m=>process.stdout.write(JSON.stringify(m)+'\n');
const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
rl.on('line',line=>{
 const m=JSON.parse(line),reply=result=>send({id:m.id,result});
 if(m.method==='initialize')reply({});
 else if(m.method==='thread/start'){writeFileSync(file,'thread-test-1');reply({thread:{id:'thread-test-1'}});}
 else if(m.method==='thread/resume'){
  let thread;try{thread=readFileSync(file,'utf8');}catch{}
  if(thread===m.params.threadId)reply({thread:{id:thread}});else send({id:m.id,error:{code:-32603,message:'not found'}});
 }else if(m.method==='turn/start'){
  if(m.params.input[0].text==='external sandbox test'&&(m.params.sandboxPolicy?.type!=='externalSandbox'||m.params.sandboxPolicy?.networkAccess!=='enabled'||m.params.approvalsReviewer!=='user'||m.params.approvalPolicy!=='on-request')){send({id:m.id,error:{code:-32603,message:'expected external sandbox with human review'}});return;}
  const threadId=m.params.threadId,turnId='turn-1';
  send({method:'item/started',params:{threadId,turnId,item:{type:'commandExecution',id:'cmd-1',command:'npm run typecheck',status:'inProgress'}}});
  send({method:'item/completed',params:{threadId,turnId,item:{type:'commandExecution',id:'cmd-1',command:'npm run typecheck',status:'completed',exitCode:0,durationMs:12,aggregatedOutput:'SECRET-output'}}});
  if(m.params.input[0].text==='disconnect'){process.exit(2);}
  // Deliberately send completion before the JSON-RPC response.
  send({method:'turn/completed',params:{threadId,turn:{id:'unrelated',status:'failed'}}});
  send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
  reply({turn:{id:turnId,status:'inProgress'}});
 }
});
