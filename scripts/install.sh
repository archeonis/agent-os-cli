#!/bin/sh
# Install the public, self-contained Agent OS CLI release without sudo.
set -eu
umask 077
if [ "$(id -u)" = 0 ]; then echo "Run as your regular user, not root." >&2; exit 1; fi
base_url=https://github.com/archeonis/agent-os-cli/releases/latest/download
case "$(uname -s)" in Linux) os=linux;; Darwin) os=darwin;; *) echo "Agent OS supports Linux and macOS." >&2; exit 1;; esac
case "$(uname -m)" in x86_64|amd64) arch=amd64;; aarch64|arm64) arch=arm64;; *) echo "Unsupported CPU architecture." >&2; exit 1;; esac
for cmd in curl tar; do command -v "$cmd" >/dev/null || { echo "Install $cmd first." >&2; exit 1; }; done
if command -v sha256sum >/dev/null; then check=sha256sum; elif command -v shasum >/dev/null; then check=shasum; else echo "Install sha256sum or shasum first." >&2; exit 1; fi
name="agent-os-$os-$arch.tar.gz"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM
curl -fLSs --proto '=https' --tlsv1.2 --retry 3 "$base_url/$name" -o "$work/$name"
curl -fLSs --proto '=https' --tlsv1.2 --retry 3 "$base_url/$name.sha256" -o "$work/$name.sha256"
# Compare the single expected artifact, not arbitrary paths from the checksum file.
expected=$(awk 'NR==1 {print $1}' "$work/$name.sha256")
[ "$(printf '%s' "$expected" | wc -c | tr -d ' ')" = 64 ] || exit 1
case "$expected" in *[!0-9a-f]*) exit 1;; esac
if [ "$check" = sha256sum ]; then actual=$(sha256sum "$work/$name" | awk '{print $1}'); else actual=$(shasum -a 256 "$work/$name" | awk '{print $1}'); fi
[ "$actual" = "$expected" ] || { echo "Release checksum mismatch." >&2; exit 1; }
mkdir -p "$HOME/.local/lib/agent-os-cli/releases" "$HOME/.local/bin"
target="$HOME/.local/lib/agent-os-cli/releases/$actual"
bin="$HOME/.local/bin/agent-os"
if [ -e "$bin" ] || [ -L "$bin" ]; then
  if [ ! -L "$bin" ]; then echo "$bin already exists and is not an Agent OS release symlink; move it first." >&2; exit 1; fi
  case "$(readlink "$bin")" in "$HOME/.local/lib/agent-os-cli/releases/"*/bin/agent-os) ;; *) echo "$bin belongs to an existing installation; move it first." >&2; exit 1;; esac
fi
stage=$(mktemp -d "$HOME/.local/lib/agent-os-cli/releases/.install.XXXXXXXX")
trap 'rm -rf "$work" "$stage"' EXIT HUP INT TERM
tar -xzf "$work/$name" -C "$stage" --strip-components=1
"$stage/bin/agent-os" --version
if [ ! -d "$target" ]; then mv "$stage" "$target"; fi
# Refresh the registered service before switching the public CLI symlink.
# During rollout main may be newer than the latest published release.
if [ -f "$target/host/runtime/host-maintenance.mjs" ]; then
  "$target/bin/agent-os" refresh-daemon
elif [ -f "$HOME/.config/agent-os-host-provider/settings.json" ]; then
  echo "The latest release does not support automatic daemon updates yet." >&2
  exit 1
fi
# A symlink to a regular executable can be replaced atomically by mv.
link="$HOME/.local/bin/.agent-os-$$"
ln -s "$target/bin/agent-os" "$link"
mv -f "$link" "$bin"
printf '\nInstalled %s\nAdd to PATH if needed: export PATH="$HOME/.local/bin:$PATH"\n' "$bin"
if "$bin" doctor; then echo "Connect a provider from Agent OS Integrations."; else echo "Install/start a supported container engine before connecting. The CLI itself is installed."; fi
