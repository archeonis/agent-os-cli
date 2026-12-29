#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ $# != 3 || ! $1 =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ || ! $2 =~ ^wss://[a-z0-9]+\.execute-api\.eu-north-1\.amazonaws\.com/provider$ || $3 != antigravity ]]; then
  echo 'Usage: agent-os connect antigravity PROVIDER_ID WEBSOCKET_URL antigravity' >&2; exit 2
fi
id=$1; url=$2; environment=$3
[[ $(id -u) != 0 ]] || { echo 'Run as regular host user.' >&2; exit 1; }
src=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
manager="$src/../shared/runtime/service-manager.mjs"
node "$manager" check antigravity "$id"
[[ $(node "$manager" state antigravity "$id") == inactive ]] || { echo 'Stop active provider first.' >&2; exit 1; }
config="$HOME/.config/agent-os-antigravity-provider/$id"
root="$HOME/.local/share/agent-os-antigravity/$id"
install -d -m 700 "$config" "$root"
read -r engine rootless < <(node "$src/../shared/runtime/container-engine.mjs" "${AGENT_OS_CONTAINER_ENGINE:-auto}")
[[ $engine == docker || $engine == podman ]] || exit 1
if [[ -f "$config/provider.env" ]]; then
  old_engine=$(sed -n 's/^AGENT_OS_CONTAINER_ENGINE=//p' "$config/provider.env")
  [[ $old_engine == "$engine" ]] || { echo 'Engine change requires a new provider.' >&2; exit 1; }
fi
if ! downloaded=$(node "$src/../shared/runtime/image-updater.mjs" antigravity "$engine"); then
  echo 'Building the public base locally.'
  "$engine" build -f "$src/Containerfile.base" -t agent-os-antigravity-base:local "$src"
  base=$("$engine" image inspect --format '{{.Id}}' agent-os-antigravity-base:local)
  downloaded=$(node "$src/../shared/runtime/image-updater.mjs" antigravity "$engine" "local:$base")
fi
read -r image version <<< "$downloaded"
[[ $image =~ ^(sha256:)?[a-f0-9]{64}$ && $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
node "$src/runtime/login.mjs" "$root" "$engine" "$image"
if [[ ! -f "$config/provider-token" ]]; then
  printf 'Agent OS provider token: ' >/dev/tty; IFS= read -rs token </dev/tty; printf '\n' >/dev/tty
  [[ $token =~ ^[A-Za-z0-9_-]{43}$ ]] || exit 1
  printf '%s\n' "$token" > "$config/provider-token"; unset token
fi
printf 'AGENT_OS_PROVIDER_ID=%s\nAGENT_OS_PROVIDER_URL=%s\nAGENT_OS_ENVIRONMENT_ID=%s\nAGENT_OS_ANTIGRAVITY_IMAGE=%s\nAGENT_OS_ANTIGRAVITY_VERSION=antigravity-%s\nAGENT_OS_CONTAINER_ENGINE=%s\n' "$id" "$url" "$environment" "$image" "$version" "$engine" > "$config/provider.env"
node "$manager" install antigravity "$id"
node "$manager" enable antigravity "$id"
