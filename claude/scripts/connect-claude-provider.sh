#!/usr/bin/env bash
# Setup tokens remain local: no API key or Agent OS credential upload.
set -euo pipefail
umask 077
if [[ $# != 4 || ! $1 =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ || ! $2 =~ ^wss://[a-z0-9]+\.execute-api\.eu-north-1\.amazonaws\.com/provider$ || ! $3 =~ ^[a-zA-Z0-9._-]{1,80}$ || ! $4 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo 'Usage: bash scripts/connect-claude-provider.sh PROVIDER_ID WEBSOCKET_URL ENVIRONMENT_ID CLAUDE_VERSION' >&2; exit 2
fi
id=$1; url=$2; environment=$3; version=$4
[[ $(id -u) != 0 ]] || { echo 'Run as regular Linux user.' >&2; exit 1; }
for cmd in node systemctl flock; do command -v "$cmd" >/dev/null; done
node -e 'if(Number(process.versions.node.split(".")[0])<22||typeof WebSocket!=="function")process.exit(1)'
service="agent-os-claude-provider@$id.service"
state=$(systemctl --user is-active "$service" 2>/dev/null || true)
case "$state" in inactive|failed|unknown) ;; *) echo 'Finish active work and stop this service before changing configuration.' >&2; exit 1;; esac
src=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
config="$HOME/.config/agent-os-claude-provider/$id"
if [[ -f "$HOME/.config/agent-os-native-provider/claude-$id/provider.env" ]]; then echo "This registration belongs to native mode; register a separate container provider." >&2; exit 1; fi
root="$HOME/.local/lib/agent-os-claude-provider/$id"
install -d -m 700 "$config" "$root/claude/runtime" "$root/shared/runtime" "$HOME/.config/systemd/user"
runtime=claude; containerfile=Containerfile
source "$src/../shared/runtime/image-install.sh"
if [[ -f "$config/provider.env" ]]; then
  old_engine=$(sed -n 's/^AGENT_OS_CONTAINER_ENGINE=//p' "$config/provider.env")
  [[ ${old_engine:-podman} == "$engine" ]] || { echo 'Engine change requires a new registration or explicit migration.' >&2; exit 1; }
fi
if [[ ! -f "$config/provider-token" ]]; then
  printf 'Agent OS provider token: ' >/dev/tty; IFS= read -rs provider_token </dev/tty; printf '\n' >/dev/tty
  [[ $provider_token =~ ^[A-Za-z0-9_-]{43}$ ]] || exit 1
  printf '%s\n' "$provider_token" > "$config/provider-token"; unset provider_token
fi
echo 'Use a Claude subscription setup token (not an API key).'
printf 'Generate a new setup token using the official Claude CLI on the host? [y/N] ' >/dev/tty
IFS= read -r generate </dev/tty
if [[ $generate == y || $generate == Y ]]; then
  command -v claude >/dev/null || { echo "Install the official Claude CLI on the host for setup-token, or paste your existing token."; exit 1; }
  claude setup-token </dev/tty >/dev/tty
else
  echo 'If needed, generate a subscription setup token with the official Claude Code CLI: claude setup-token'
fi
printf 'Paste Claude setup token (not an API key): ' >/dev/tty
IFS= read -rs subscription_token </dev/tty; printf '\n' >/dev/tty
[[ $subscription_token =~ ^sk-ant-oat[0-9]+-[A-Za-z0-9_-]{20,}$ ]] || { echo 'Invalid setup token.' >&2; exit 1; }
tmp=$(mktemp "$config/.subscription.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
printf '%s\n' "$subscription_token" > "$tmp"; unset subscription_token
mv -f "$tmp" "$config/claude-subscription-token"
printf 'AGENT_OS_PROVIDER_ID=%s\nAGENT_OS_PROVIDER_URL=%s\nAGENT_OS_ENVIRONMENT_ID=%s\nAGENT_OS_CLAUDE_IMAGE=%s\nAGENT_OS_CLAUDE_VERSION=claude-%s\nAGENT_OS_CONTAINER_ENGINE=%s\n' "$id" "$url" "$environment" "$image" "$version" "$engine" > "$config/provider.env"
install -m 644 "$src"/runtime/*.mjs "$root/claude/runtime/"
install -m 644 "$src"/../shared/runtime/*.mjs "$root/shared/runtime/"
install -m 644 "$src/systemd/agent-os-claude-provider@.service" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now "$service"
