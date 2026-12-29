import {createInterface} from 'node:readline';
import {writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
const dir=process.argv[2];
const file=join(dir,'fake-thread');
const send=m=>process.stdout.write(JSON.stringify(m)+'\n');
let external=false,refreshTurn;
const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
rl.on('line',line=>{
 const m=JSON.parse(line),reply=result=>send({id:m.id,result});
 if(m.method==='initialize'){external=m.params.capabilities?.experimentalApi===true;reply({});}
 else if(m.method==='account/read'){
  if(!m.params.refreshToken){process.exit(3);return;}
  reply({account:{type:'chatgpt'}});
 }else if(m.method==='account/login/start'){
  if(!external||m.params.type!=='chatgptAuthTokens'||m.params.accessToken!=='access-before'||m.params.chatgptAccountId!=='fixture-account'||Object.hasOwn(m.params,'refreshToken')){process.exit(3);return;}
  send({method:'account/updated',params:{accessToken:'access-before'}});
  reply({type:'chatgptAuthTokens'});
 }else if(m.id==='refresh-1'||m.id==='refresh-2'){
  if(m.result?.accessToken!=='access-after'||m.result?.chatgptAccountId!=='fixture-account'||Object.hasOwn(m.result,'refreshToken')){process.exit(3);return;}
  if(++refreshTurn.count===2){send({method:'turn/completed',params:{threadId:refreshTurn.threadId,turn:{id:'turn-1',status:'completed'}}});}
 }else if(m.id==='wrong-account'){
  if(!m.error)process.exit(3);
 }
 else if(m.method==='thread/start'){writeFileSync(file,'thread-test-1');reply({thread:{id:'thread-test-1'}});}
 else if(m.method==='thread/resume'){
  let thread;try{thread=readFileSync(file,'utf8');}catch{}
  if(thread===m.params.threadId)reply({thread:{id:thread}});else send({id:m.id,error:{code:-32603,message:'not found'}});
 }else if(m.method==='turn/start'){
  if(m.params.input[0].text==='external sandbox test'&&(m.params.sandboxPolicy?.type!=='externalSandbox'||m.params.sandboxPolicy?.networkAccess!=='enabled'||m.params.approvalsReviewer!=='user'||m.params.approvalPolicy!=='on-request')){send({id:m.id,error:{code:-32603,message:'expected external sandbox with human review'}});return;}
  const threadId=m.params.threadId,turnId='turn-1';
  if(m.params.input[0].text==='external auth test'){
   if(!external){process.exit(3);return;}
   refreshTurn={threadId,count:0};
   send({id:'wrong-account',method:'account/chatgptAuthTokens/refresh',params:{reason:'unauthorized',previousAccountId:'wrong'}});
   for(const id of ['refresh-1','refresh-2'])send({id,method:'account/chatgptAuthTokens/refresh',params:{reason:'unauthorized',previousAccountId:'fixture-account'}});
   reply({turn:{id:turnId,status:'inProgress'}});return;
  }
  send({method:'item/started',params:{threadId,turnId,item:{type:'commandExecution',id:'cmd-1',command:'npm run typecheck',status:'inProgress'}}});
  send({method:'item/completed',params:{threadId,turnId,item:{type:'commandExecution',id:'cmd-1',command:'npm run typecheck',status:'completed',exitCode:0,durationMs:12,aggregatedOutput:'SECRET-output'}}});
  if(m.params.input[0].text==='disconnect'){process.exit(2);}
  // Deliberately send completion before the JSON-RPC response.
  send({method:'turn/completed',params:{threadId,turn:{id:'unrelated',status:'failed'}}});
  send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
  reply({turn:{id:turnId,status:'inProgress'}});
 }
});
