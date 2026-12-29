#!/bin/sh
set -eu
if [ "$(id -u)" = 0 ]; then echo 'Run as the non-root agent host user.' >&2; exit 1; fi

command -v node >/dev/null
command -v systemctl >/dev/null
command -v flock >/dev/null || { echo "Install util-linux (flock) first." >&2; exit 1; }
systemctl --user show-environment >/dev/null
state=$(systemctl --user is-active agent-os-provider.service 2>/dev/null || true)
case "$state" in inactive|failed|unknown) ;; *) echo "Stop the provider after any active task has finished before updating its files." >&2; exit 1 ;; esac
src=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
root="$HOME/.local/lib/agent-os-provider"
config="$HOME/.config/agent-os-provider"
install -d -m 700 "$root/codex/runtime" "$root/shared/runtime" "$config" "$HOME/.config/systemd/user"
install -m 644 "$src"/runtime/*.mjs "$root/codex/runtime/"
install -m 644 "$src"/../shared/runtime/*.mjs "$root/shared/runtime/"
install -m 644 "$src/systemd/agent-os-provider.service" "$HOME/.config/systemd/user/agent-os-provider.service"
systemctl --user daemon-reload
echo "Local provider files installed."
