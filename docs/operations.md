# Installation, operations and release reference

[Back to quick start](../README.md)

One Linux or macOS host daemon per workstation, with Codex, Claude Code or Antigravity running exclusively in task containers. The remote Agent OS service owns plans, assignments, events and MCP authorization. The local MCP proxy can also be started independently.

## Install

### Quick install (Linux or macOS)

Run this as your normal user. The installer picks your OS and CPU architecture, verifies the downloaded SHA-256 checksum, and installs the CLI under `~/.local` without sudo.

```sh
curl -fsSL https://raw.githubusercontent.com/archeonis/agent-os-cli/main/scripts/install.sh | sh
```

The installer runs `agent-os doctor` automatically. If your shell cannot find `agent-os` afterward, add `$HOME/.local/bin` to your PATH (for the current terminal: `export PATH="$HOME/.local/bin:$PATH"`). If preferred, download and review the script before running it. The [GitHub Releases page](https://github.com/archeonis/agent-os-cli/releases) contains four self-contained archives with the Node executable, CLI and dependencies; no separate Node installation is necessary:

| Host | Release asset |
| --- | --- |
| Linux AMD64 | `agent-os-linux-amd64.tar.gz` |
| Linux ARM64 | `agent-os-linux-arm64.tar.gz` |
| macOS Intel | `agent-os-darwin-amd64.tar.gz` |
| macOS Apple Silicon | `agent-os-darwin-arm64.tar.gz` |

For manual installation verify the corresponding `.sha256` file, unpack the archive and run `agent-os/bin/agent-os --help`. Keep the entire extracted directory. The macOS binary is distributed as a command-line archive, not a notarized app installer. The Linux release requires a compatible glibc-based distribution.

### Container engine prerequisites

The CLI never installs Docker or Podman on your behalf. If neither is running, `agent-os doctor` and `connect` print installation instructions.

- Linux: [Docker Engine](https://docs.docker.com/engine/install/) or [rootless Podman](https://podman.io/docs/installation); systemd user services and util-linux `flock` are needed. Git is required for Codex setup.
- macOS: [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/) or [Podman](https://podman.io/docs/installation). Start Docker Desktop, or initialize a Podman VM once with `podman machine init` and start it with `podman machine start`. Select the local rootless machine. macOS setup checks private file ownership and shared-home bind mounts inside a test container before accepting credentials. Docker Desktop may need home-directory file sharing enabled.
- Both platforms: `agent-os doctor` checks the local engine. The standalone MCP proxy does not require containers.

Developers can install from a checkout with Node.js 22+:

```sh
npm ci
# macOS source installs: requires Apple Command Line Tools (cc)
npm run build:lock
npm install --global --prefix "$HOME/.local" .
export PATH="$HOME/.local/bin:$PATH"
```

Runtime images are distributed via GitHub Container Registry:

- `ghcr.io/archeonis/agent-os-codex:latest` contains the official Codex binary and Agent OS instructions.
- `ghcr.io/archeonis/agent-os-claude-base:latest` contains the Claude runtime base and instructions. The CLI installs the pinned, unmodified official Claude Code package into a local image layer automatically (no publicly redistributed Claude binary).

The daemon checks the latest compatible Agent OS registry channel on startup and every six hours, pulling missing layers in the background. New sessions use the downloaded immutable image ID; existing sessions retain the version and image ID stored in their state. The previous image is retained if a download fails. Do not prune images used by saved sessions. The registry publishes tested versions, not arbitrary upstream releases. To download the current registry image immediately and wait until it is ready, run:

```sh
agent-os update codex
agent-os update claude
agent-os update antigravity
```

The command uses the registered container engine, updates the shared image cache without restarting the daemon, and reports failure with a nonzero exit code. Disable automatic periodic updates (manual updates remain available) with `AGENT_OS_IMAGE_UPDATES=0` in the provider's environment file. Source recipes and existing image bundles remain fallback options. The release workflow publishes AMD64 and ARM64 images under the same tags after both architectures are tested. The container selects its native architecture.

## Connect

Register a workstation in Agent OS Integrations; then run the generated command or use:

    agent-os connect PROVIDER_ID
    agent-os connect PROVIDER_ID --engine docker
    agent-os enable codex --model MODEL_ID
    agent-os enable claude --model MODEL_ID
    agent-os start

The CLI defaults to `wss://provider.agent-os.archeonis.dev/provider`; no URL is required. Default engine selection prefers rootless Podman, then local Docker. macOS Podman must use a local, running rootless Podman Machine. Remote Docker contexts and Docker user namespace remapping are rejected. The selected engine and immutable image are recorded in the user service configuration. Task execution never falls back to native host execution. A legacy native registration must be stopped manually before registering a separate container provider. Do not change engine/image while tasks are active; saved session state may require migration.

Codex: sign in with the official device login in a dedicated local container. The unified host provider shares access-only snapshots with separate Codex task App Servers using the experimental external-token protocol. The local account lock excludes other credential owners; the native refresh process runs only in the private account container and concurrent refresh requests are serialized and deduplicated. A failed or unconfirmed refresh retains the durable recovery marker; renew the login explicitly after stopping the host. The legacy standalone Codex provider still serializes credential use. The user's ordinary ~/.codex is not mounted. Claude Code: generate a subscription setup token using the official Claude CLI on your host, or supply your existing setup token when prompted. The token stays local and is supplied only to the official Claude Code binary in the task container. This is for the consenting user's own subscription and personal automation, not a subscription broker for other users. No API key fallback is configured. A container process may be able to access its own credential; never run untrusted tasks with a personal subscription.

    agent-os models
    agent-os status
    agent-os start
    agent-os stop
    agent-os logs
    agent-os login codex

The connected provider is installed as a systemd user unit on Linux and a launchd LaunchAgent on macOS, with automatic restart and start at user login. `start` enables the service and `stop` disables it until explicitly started again. On a headless Linux machine, configure user lingering with your administrator if it must remain active after logout. macOS LaunchAgents require a logged-in GUI user and a running container VM; they do not run before login. Docker Desktop and Podman Machine must be available after login. Neither the CLI nor the task containers need root privileges merely to run the service.

Stop active work before updating subscription login with `agent-os login <runtime>`. A task has persistent, private workspace and session state. The daemon keeps the control-plane registration key on the host. A task-scoped MCP grant is issued separately. Docker access is privileged on rootful hosts; rootless Docker uses UID 0 inside its user namespace, not host root. Use rootless Podman where available. Do not give the container a host runtime socket.

## MCP

    agent-os mcp

The command runs a stdio proxy with human OAuth to the remote Agent OS MCP endpoint. An explicit HTTPS /mcp URL may be supplied. No provider or subscription token is used.

## Tests

    npm ci
    npm run build:lock
    npm run check
    npm test

Fixture tests exercise the local protocol, session recovery and engine arguments. CI exercises fixtures on Linux and macOS, AMD64 and ARM64. End-to-end Docker Desktop/Podman Machine, launchd login persistence, and real subscription authentication must also be verified on a consenting user's workstation.

## Release process

CLI release versions are managed by [Release Please](https://github.com/googleapis/release-please-action). Use Conventional Commits (`fix:` for patch, `feat:` for minor, breaking-change markers for major). Release Please maintains a Release PR with the proposed version and changelog. Merge that PR when ready. The release workflow creates a draft, builds and tests the exact tagged commit on all four native runners, verifies each SHA-256 checksum, uploads all eight assets, and only then makes the release public and latest. A failed build never replaces the previous stable release. The CLI reports the version from package metadata, so its binary version and tag cannot drift.

Workflows:
- [CLI CI](../.github/workflows/bundle.yml): checks and packages code; never publishes.
- [Release Please and publish CLI](../.github/workflows/release.yml): versioning, Release PR and publication. Reuses the CI workflow, including validation of Release Please PRs within the same run (GitHub's built-in token does not generate a separate PR-trigger event).
- [Runtime container images](../.github/workflows/runtime-images.yml): independent image changes and weekly refresh, both architectures, public pulls.

A failed draft publication can be retried from Actions → Release Please and publish CLI → Run workflow with its existing `draft_tag`. It must be an existing draft tagged on main; published assets are never overwritten. The package is distributed as a GitHub Release, not to npm.
