import {LocalProvider} from './local-provider.mjs';
import {join} from 'node:path';
import {homedir} from 'node:os';

const [command,sessionId]=process.argv.slice(2);
const root=process.env.AGENT_OS_LOCAL_ROOT??join(homedir(),'.local','share','agent-os-runtime');
const image=process.env.AGENT_OS_LOCAL_IMAGE??'localhost/agent-os-codex:0.175.0';
const provider=new LocalProvider({root,image,onEvent:async event=>process.stdout.write(JSON.stringify({type:'telemetry',event})+'\n')});
try{
  if(command==='login'&&sessionId){await provider.login(sessionId);}
  else if(command==='status'&&sessionId){console.log(JSON.stringify({type:'status',state:await provider.status(sessionId)}));}
  else if(command==='run'&&!sessionId){
    let body=''; for await(const chunk of process.stdin){body+=chunk;if(Buffer.byteLength(body)>100_000)throw new Error('request too large');}
    const result=await provider.run(JSON.parse(body));console.log(JSON.stringify({type:'result',result}));
    if(result.status!=='completed')process.exitCode=2;
  }else throw new Error('usage: local-cli.mjs login SESSION | status SESSION | run (JSON stdin)');
}catch{console.error('Local runtime operation failed. Inspect session status before retrying.');process.exitCode=1;}
