// launchd has no systemd EnvironmentFile or LoadCredential. Read the private
// registration on the host without shell evaluation or token arguments.
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const [runtime,config,entry]=process.argv.slice(2);
if(!['codex','claude','antigravity','host'].includes(runtime))throw Error('Invalid provider runtime');
const readPrivate=async name=>{
  const f=await open(join(config,name),constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const st=await f.stat();if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.nlink!==1||st.size>65536)throw Error('Unsafe private provider configuration');return (await f.readFile('utf8'));}finally{await f.close();}
};
for(const name of ['provider-token',...(runtime==='claude'?['claude-subscription-token']:[])])await readPrivate(name);
const allowed=new Set(['AGENT_OS_PROVIDER_ID','AGENT_OS_PROVIDER_URL','AGENT_OS_ENVIRONMENT_ID','AGENT_OS_MCP_URL','AGENT_OS_CONTAINER_ENGINE','AGENT_OS_LOCAL_IMAGE','AGENT_OS_CODEX_VERSION','AGENT_OS_CLAUDE_IMAGE','AGENT_OS_CLAUDE_VERSION','AGENT_OS_LOCAL_ROOT','AGENT_OS_CLAUDE_ROOT','AGENT_OS_IMAGE_UPDATES','AGENT_OS_ANTIGRAVITY_IMAGE','AGENT_OS_ANTIGRAVITY_VERSION','AGENT_OS_ANTIGRAVITY_ROOT']);
for(const line of (runtime==='host'?'':await readPrivate('provider.env')).split(/\r?\n/)){
  const i=line.indexOf('=');if(i<1)continue;const key=line.slice(0,i);if(!allowed.has(key))continue;
  let value=line.slice(i+1);if((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'")))value=value.slice(1,-1);
  process.env[key]=value;
}
process.env.CREDENTIALS_DIRECTORY=config;
await import(pathToFileURL(entry).href);
