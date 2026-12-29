#!/bin/sh
set -eu
if [ "$(id -u)" = 0 ]; then echo 'Run as the non-root agent host user.' >&2; exit 1; fi
src=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
node "$src/../shared/runtime/service-manager.mjs" check codex
node "$src/../shared/runtime/service-manager.mjs" install codex
echo "Local provider files installed."
