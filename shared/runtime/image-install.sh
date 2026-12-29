# Source from provider installer after setting src, runtime and version.
# Only select a local engine; Docker context remote hosts are unsupported.
read -r engine rootless < <(node "$src/../shared/runtime/container-engine.mjs" "${AGENT_OS_CONTAINER_ENGINE:-auto}")
[[ $engine == docker || $engine == podman ]] || exit 1
export AGENT_OS_CONTAINER_ENGINE="$engine"
image="agent-os-$runtime:$version"
archive="$src/../images/agent-os-$runtime-$version-$(uname -m).tar"
if ! "$engine" image inspect "$image" >/dev/null 2>&1; then
  # Registry-first, with an offline bundle or source build as fallback.
  if downloaded=$(node "$src/../shared/runtime/image-updater.mjs" "$runtime" "$engine" "$version"); then
    read -r image version <<< "$downloaded"
    [[ $image =~ ^(sha256:)?[a-f0-9]{64}$ ]] || exit 1
  else
  if [[ -f "$archive" ]]; then
    (cd "$(dirname "$archive")" && if command -v sha256sum >/dev/null; then sha256sum -c "$(basename "$archive").sha256"; else shasum -a 256 -c "$(basename "$archive").sha256"; fi)
    "$engine" load -i "$archive"
  else
    echo "No bundled image for this architecture; building from the included recipe."
    "$engine" build --build-arg "CODEX_VERSION=$version" --build-arg "CLAUDE_VERSION=$version" -f "$src/$containerfile" -t "$image" "$src"
  fi
  fi
fi
image=$("$engine" image inspect --format '{{.Id}}' "$image")
[[ $image =~ ^(sha256:)?[a-f0-9]{64}$ ]] || exit 1

node "$src/../shared/runtime/mount-check.mjs" "$runtime" "$engine" "$image"
