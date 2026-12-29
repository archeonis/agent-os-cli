import { join,resolve } from 'node:path';
import { homedir } from 'node:os';
import { CodexAccount,DEFAULT_CODEX_IMAGE } from './codex-account.mjs';
import { selinuxEnabled } from './local-provider.mjs';
const root=resolve(process.env.AGENT_OS_LOCAL_ROOT??join(homedir(),'.local','share','agent-os-runtime'));
const providerId=process.env.AGENT_OS_PROVIDER_ID;
try{
  if(selinuxEnabled())console.log('SELinux detected; using private labels for the managed container mounts.');
  await new CodexAccount({root,providerId,image:process.env.AGENT_OS_LOCAL_IMAGE??DEFAULT_CODEX_IMAGE}).login();
  console.log('Codex subscription linked locally. No credentials were sent to Agent OS.');
}catch(error){
  // The login is interactive; Podman/Codex already prints its own diagnostics
  // locally. Never log raw exceptions from parsers or credential contents.
  const safe=/^(Codex account busy:|Codex device login exited with status |Codex credential recovery required:|A managed Podman container still exists;|Unable to verify (Podman|local process)|Unsafe (local lock file|account recovery marker|credential directory|managed credential file|legacy session lock)|Invalid (provider ID|managed Codex credential file)|Official managed ChatGPT login required|Install util-linux|session already active|session container already exists|Podman unavailable|unable to verify Podman container state|unsafe runtime directory)/;
  const message=typeof error?.message==='string'&&safe.test(error.message)?error.message:
    typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]{1,30}$/.test(error.code)?error.code:'Unexpected local runtime error';
  console.error('Codex login failed: '+message);
  console.error('After resolving the error, run scripts/resume-local-provider.sh; no new registration is needed.');
  process.exitCode=1;
}
