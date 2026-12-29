#!/usr/bin/env bash
# Resume an existing registration after an interrupted Codex login.
# Never source the env file, print the provider token, or remove credentials.
set -euo pipefail
umask 077
if [[ $(id -u) == 0 ]]; then echo 'Run as your regular host user, not root.' >&2; exit 1; fi
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
config="$HOME/.config/agent-os-provider"
for command in node; do
  command -v "$command" >/dev/null || { echo "Install $command before continuing." >&2; exit 1; }
done
manager="$root/../shared/runtime/service-manager.mjs"
node "$manager" check codex
state=$(node "$manager" state codex)
case "$state" in
  inactive|failed|unknown) ;;
  *) echo 'Wait for any active tasks to finish, then stop agent-os-provider.service before signing in again.' >&2; exit 1 ;;
esac
for file in "$config/provider.env" "$config/provider-token"; do
  if [[ ! -f $file || -L $file || $(node -e 'const s=require("fs").lstatSync(process.argv[1]);console.log((s.mode&511).toString(8)+":"+s.uid)' "$file") != "600:$(id -u)" ]]; then
    echo 'The existing private provider configuration is missing or unsafe. Run the initial setup first.' >&2; exit 1
  fi
done
id=$(sed -n 's/^AGENT_OS_PROVIDER_ID=//p' "$config/provider.env")
url=$(sed -n 's/^AGENT_OS_PROVIDER_URL=//p' "$config/provider.env")
environment=$(sed -n 's/^AGENT_OS_ENVIRONMENT_ID=//p' "$config/provider.env")
if [[ ! $id =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ||
      ! $url =~ ^wss://[a-z0-9]+\.execute-api\.eu-north-1\.amazonaws\.com/provider$ ||
      ! $environment =~ ^[a-zA-Z0-9._-]{1,80}$ ]] ||
   ! grep -qxE '[A-Za-z0-9_-]{43}' "$config/provider-token" ||
   [[ $(wc -l < "$config/provider-token") != 1 ]]; then
  echo 'Invalid existing registration; check the provider configuration without sharing its token.' >&2; exit 1
fi
# The optional entries are simple unquoted values (same format as the supplied
# installer). Apply the same root/image as the systemd user service; never eval.
custom_root=$(sed -n 's/^AGENT_OS_LOCAL_ROOT=//p' "$config/provider.env")
custom_image=$(sed -n 's/^AGENT_OS_LOCAL_IMAGE=//p' "$config/provider.env")
if [[ -n $custom_root ]]; then
  [[ $custom_root == /* && $custom_root != *$'\n'* ]] || { echo 'Invalid runtime root.' >&2; exit 1; }
  export AGENT_OS_LOCAL_ROOT="$custom_root"
fi
if [[ -n $custom_image ]]; then
  [[ $custom_image =~ ^[A-Za-z0-9][A-Za-z0-9./_:@-]*$ ]] || { echo 'Invalid runtime image.' >&2; exit 1; }
  export AGENT_OS_LOCAL_IMAGE="$custom_image"
fi
engine=$(sed -n 's/^AGENT_OS_CONTAINER_ENGINE=//p' "$config/provider.env")
export AGENT_OS_CONTAINER_ENGINE="${engine:-podman}"
node "$root/../shared/runtime/container-engine.mjs" "$AGENT_OS_CONTAINER_ENGINE" >/dev/null
if [[ -n $custom_image ]]; then node "$root/../shared/runtime/mount-check.mjs" codex "$AGENT_OS_CONTAINER_ENGINE" "$custom_image"; fi
sh "$root/scripts/install-local-provider.sh"
echo 'Sign in to your Codex subscription using the official device login.'
echo 'If prompted, enable device code authentication in ChatGPT Settings > Security.'
AGENT_OS_PROVIDER_ID="$id" node "$HOME/.local/lib/agent-os-provider/codex/runtime/provider-login-entry.mjs"
node "$manager" enable codex
echo 'Provider started. Return to Agent OS and check its connection status.'
node "$manager" status codex || true
