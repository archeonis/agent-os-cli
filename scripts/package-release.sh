#!/usr/bin/env bash
# Build a platform-specific archive carrying the official Node executable,
# runtime sources and production dependencies. Native by default; macOS ARM64
# can be cross-built on an Intel Mac to avoid unavailable hosted arm64 runners.
set -euo pipefail
cd "$(dirname "$0")/.."
dest=${1:-dist}
case "$(uname -s)" in Linux) os=linux;; Darwin) os=darwin;; *) exit 2;; esac
case "$(uname -m)" in x86_64|amd64) arch=amd64;; arm64|aarch64) arch=arm64;; *) exit 2;; esac
host_arch=$arch
cross=false
target=${AGENT_OS_TARGET_PLATFORM:-$os-$arch}
if [[ "$target" == "$os-$arch" ]]; then
  :
elif [[ "$os-$arch" == darwin-amd64 && "$target" == darwin-arm64 ]]; then
  arch=arm64
  cross=true
else
  echo "Unsupported cross-build: $os-$host_arch -> $target" >&2; exit 2
fi
node_bin=$(node -p 'process.execPath')
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
base="$work/agent-os"
mkdir -p "$base/bin" "$base/node" "$dest"
# npm pack selects only runtime deliverables. Preserve Node and dependency licenses.
tarball=$(npm pack --silent --pack-destination "$work")
tar -xzf "$work/$tarball" -C "$base" --strip-components=1
cp package-lock.json "$base/package-lock.json"
if [[ "$cross" == true ]]; then
  # The exact same Node release as the tested host node, in its official
  # Darwin ARM64 distribution. Authenticate transport and verify its SHA256.
  version=$(node --version)
  [[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
  node_archive="node-$version-darwin-arm64.tar.gz"
  node_url="https://nodejs.org/dist/$version"
  curl -fLSs --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 3 "$node_url/SHASUMS256.txt" -o "$work/SHASUMS256.txt"
  curl -fLSs --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 3 "$node_url/$node_archive" -o "$work/$node_archive"
  expected=$(awk -v file="$node_archive" '$2==file {print $1}' "$work/SHASUMS256.txt")
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]]
  [[ "$(shasum -a 256 "$work/$node_archive" | awk '{print $1}')" == "$expected" ]]
  tar -xzf "$work/$node_archive" -C "$work"
  node_dist="$work/node-$version-darwin-arm64"
  node_bin="$node_dist/bin/node"
fi
cp "$node_bin" "$base/node/node"
chmod 755 "$base/node/node"
node_license="$(dirname "$node_bin")/../LICENSE"
if [[ ! -f $node_license ]]; then echo "Missing Node distribution LICENSE" >&2; exit 1; fi
cp "$node_license" "$base/node/LICENSE"
if [[ "$cross" == true ]]; then
  (cd "$base" && npm ci --omit=dev --ignore-scripts --os=darwin --cpu=arm64)
  # Host-compiled addons must not leak into an ARM archive. Fail closed if
  # a future dependency introduces native code requiring its own cross build.
  [[ -z "$(find "$base/node_modules" -name '*.node' -print -quit)" ]]
else
  (cd "$base" && npm ci --omit=dev --ignore-scripts)
fi
if [[ $os == darwin ]]; then
  if [[ "$cross" == true ]]; then
    xcrun clang -arch arm64 -O2 -Wall -Wextra shared/runtime/portable-flock.c -o "$base/shared/runtime/agent-os-flock"
    [[ "$(lipo -archs "$base/node/node")" == arm64 ]]
    [[ "$(lipo -archs "$base/shared/runtime/agent-os-flock")" == arm64 ]]
  else
    cc -O2 -Wall -Wextra shared/runtime/portable-flock.c -o "$base/shared/runtime/agent-os-flock"
  fi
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
if [[ "$cross" == true ]]; then
  # Execute the packaged JS with the matching host Node; Mach-O architecture
  # was verified above. Native ARM execution requires an Apple Silicon host.
  [[ "$(node "$base/bin/agent-os.mjs" --version)" == "$(node -p 'require("./package.json").version')" ]]
  node "$base/bin/agent-os.mjs" --help >/dev/null
else
  [[ "$("$base/bin/agent-os" --version)" == "$(node -p 'require("./package.json").version')" ]]
  "$base/bin/agent-os" --help >/dev/null
fi
name="agent-os-$os-$arch.tar.gz"
tar -czf "$dest/$name" -C "$work" agent-os
(cd "$dest" && if command -v sha256sum >/dev/null; then sha256sum "$name" > "$name.sha256"; else shasum -a 256 "$name" > "$name.sha256"; fi)
