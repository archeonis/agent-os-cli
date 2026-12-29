#!/usr/bin/env bash
# Build a platform-specific archive carrying the official Node executable,
# runtime sources and production dependencies. Run on the target architecture.
set -euo pipefail
cd "$(dirname "$0")/.."
dest=${1:-dist}
case "$(uname -s)" in Linux) os=linux;; Darwin) os=darwin;; *) exit 2;; esac
case "$(uname -m)" in x86_64|amd64) arch=amd64;; arm64|aarch64) arch=arm64;; *) exit 2;; esac
node_bin=$(node -p 'process.execPath')
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
base="$work/agent-os"
mkdir -p "$base/bin" "$base/node" "$dest"
# npm pack selects only runtime deliverables. Preserve Node and dependency licenses.
tarball=$(npm pack --silent --pack-destination "$work")
tar -xzf "$work/$tarball" -C "$base" --strip-components=1
cp package-lock.json "$base/package-lock.json"
cp "$node_bin" "$base/node/node"
chmod 755 "$base/node/node"
node_license="$(dirname "$node_bin")/../LICENSE"
if [[ ! -f $node_license ]]; then echo "Missing Node distribution LICENSE" >&2; exit 1; fi
cp "$node_license" "$base/node/LICENSE"
(cd "$base" && npm ci --omit=dev --ignore-scripts)
if [[ $os == darwin ]]; then
  cc -O2 -Wall -Wextra shared/runtime/portable-flock.c -o "$base/shared/runtime/agent-os-flock"
fi
cat > "$base/bin/agent-os" <<'LAUNCHER'
#!/bin/sh
set -eu
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case "$link" in /*) self=$link;; *) self="$(dirname "$self")/$link";; esac
done
base=$(CDPATH= cd -- "$(dirname "$self")/.." && pwd)
PATH="$base/node:$PATH"
export PATH
exec "$base/node/node" "$base/bin/agent-os.mjs" "$@"
LAUNCHER
chmod 755 "$base/bin/agent-os"
[[ "$("$base/bin/agent-os" --version)" == "$(node -p 'require("./package.json").version')" ]]
"$base/bin/agent-os" --help >/dev/null
name="agent-os-$os-$arch.tar.gz"
tar -czf "$dest/$name" -C "$work" agent-os
(cd "$dest" && if command -v sha256sum >/dev/null; then sha256sum "$name" > "$name.sha256"; else shasum -a 256 "$name" > "$name.sha256"; fi)
