#!/usr/bin/env bash
# Interactive local setup. The provider token is read from the TTY and never
# passed as an argument or written to shell history. Run as the desktop user.
set -euo pipefail
umask 077
if [[ $# != 3 || ! $1 =~ ^[0-9a-fA-F-]{36}$ || ! $2 =~ ^wss://[a-z0-9]+\.execute-api\.eu-north-1\.amazonaws\.com/provider$ || ! $3 =~ ^[a-zA-Z0-9._-]{1,80}$ ]]; then
  echo 'Usage: bash scripts/connect-local-provider.sh PROVIDER_ID WEBSOCKET_URL ENVIRONMENT_ID' >&2
  exit 2
fi
id=$1
url=$2
environment=$3
if [[ $(id -u) == 0 ]]; then echo 'Run as your regular Linux user, not root.' >&2; exit 1; fi
for command in node systemctl git flock; do
  command -v "$command" >/dev/null || { echo "Install $command before continuing." >&2; exit 1; }
done
node -e 'if (Number(process.versions.node.split(".")[0])<22 || typeof WebSocket!=="function") process.exit(1)' ||
  { echo 'Node.js 22+ with WebSocket support is required.' >&2; exit 1; }
systemctl --user show-environment >/dev/null
state=$(systemctl --user is-active agent-os-provider.service 2>/dev/null || true)
case "$state" in inactive|failed|unknown) ;; *) echo 'Wait for active work to finish and stop the provider before reconfiguring.' >&2; exit 1 ;; esac
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
config="$HOME/.config/agent-os-provider"
if [[ -f "$HOME/.config/agent-os-native-provider/codex-$id/provider.env" ]]; then echo "This registration belongs to native mode; register a separate container provider." >&2; exit 1; fi
src="$root"; runtime=codex; version=0.175.0; containerfile=Containerfile.local
source "$src/../shared/runtime/image-install.sh"
if [[ -f "$config/provider.env" ]]; then
  old_engine=$(sed -n 's/^AGENT_OS_CONTAINER_ENGINE=//p' "$config/provider.env")
  [[ ${old_engine:-podman} == "$engine" ]] || { echo 'Engine change requires a new registration or explicit migration.' >&2; exit 1; }
fi
install -d -m 700 "$config"
if [[ -f "$config/provider.env" ]]; then
  if ! grep -Fxq "AGENT_OS_PROVIDER_ID=$id" "$config/provider.env"; then
    echo 'A different provider is already configured for this Linux user. Stop and remove that configuration explicitly before replacing it.' >&2; exit 1
  fi
  if [[ -f "$config/provider-token" ]]; then
    echo 'Existing configuration found. To retry Codex sign-in without re-registering, run:'
    echo '  bash scripts/resume-local-provider.sh'
  fi
  printf 'Replace this provider configuration and token? [y/N] ' >/dev/tty
  read -r answer </dev/tty
  [[ $answer == y || $answer == Y ]] || exit 1
fi
printf '\nPaste the one-time provider token from Agent OS, then press Enter: ' >/dev/tty
IFS= read -rs provider_token </dev/tty
printf '\n' >/dev/tty
[[ $provider_token =~ ^[A-Za-z0-9_-]{43}$ ]] || { unset provider_token; echo 'Invalid provider token.' >&2; exit 1; }
# Atomically replace only the files for this confirmed provider registration.
token_file=$(mktemp "$config/.provider-token.XXXXXX")
env_file=$(mktemp "$config/.provider-env.XXXXXX")
trap 'rm -f -- "$token_file" "$env_file"' EXIT
printf '%s\n' "$provider_token" > "$token_file"
unset provider_token
printf 'AGENT_OS_PROVIDER_ID=%s\nAGENT_OS_PROVIDER_URL=%s\nAGENT_OS_ENVIRONMENT_ID=%s\nAGENT_OS_MCP_URL=https://agent-os.archeonis.dev/mcp\nAGENT_OS_CONTAINER_ENGINE=%s\nAGENT_OS_LOCAL_IMAGE=%s\nAGENT_OS_CODEX_VERSION=codex-%s\n' "$id" "$url" "$environment" "$engine" "$image" "$version" > "$env_file"
chmod 600 "$token_file" "$env_file"
state=$(systemctl --user is-active agent-os-provider.service 2>/dev/null || true)
case "$state" in inactive|failed|unknown) ;; *) echo 'Provider became active; existing configuration was not changed.' >&2; exit 1 ;; esac
mv -f -- "$token_file" "$config/provider-token"
mv -f -- "$env_file" "$config/provider.env"
bash "$root/scripts/resume-local-provider.sh"
