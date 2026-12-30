// Runs inside the task container only; never writes via host paths.
import {mkdir,readFile,writeFile,rm,symlink} from 'node:fs/promises';
const home='/agy-state', config=home+'/.gemini/config';
await mkdir(config,{recursive:true,mode:0o700});
await mkdir(home+'/.gemini/antigravity-cli',{recursive:true,mode:0o700});
const settings=home+'/.gemini/antigravity-cli/settings.json';
let data={};try{data=JSON.parse(await readFile(settings,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
delete data.modelProvider;
data.useG1Credits=false;
data.permissions={allow:['mcp(agent_os/*)','command(git)','command(npm)','command(node)','command(python3)','command(make)'],deny:['read_file(/agy-auth)','write_file(/agy-auth)']};
await writeFile(settings,JSON.stringify(data),{mode:0o600});
const url=new URL(process.env.AGENT_OS_MCP_URL);
if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/mcp'||!/^rp1_[A-Za-z0-9_-]{118}$/.test(process.env.AGENT_OS_MCP_TOKEN??''))throw Error('Missing scoped MCP credential');
await writeFile('/tmp/agent-os-mcp.json',JSON.stringify({mcpServers:{agent_os:{serverUrl:url.href,tools:{get_workspace:{eager:true}},headers:{Authorization:'Bearer '+process.env.AGENT_OS_MCP_TOKEN}}}}),{mode:0o600});
await rm(config+'/mcp_config.json',{force:true});
await symlink('/tmp/agent-os-mcp.json',config+'/mcp_config.json');
await writeFile(home+'/.gemini/AGENTS.md',await readFile('/opt/agent-os/system-prompt.txt'),{mode:0o600});
