# Agent OS CLI

One Linux host daemon per connected provider, with Codex or Claude Code running exclusively in task containers. The remote Agent OS service owns plans, assignments, events and MCP authorization. The local MCP proxy can also be started independently.

## Install

Node.js 22+, systemd user services, flock, Git and either rootless Podman or a local Docker Engine are required for agent execution. The MCP proxy only needs Node. Install directly from a checkout:

    npm install --global --prefix "$HOME/.local" .
    export PATH="$HOME/.local/bin:$PATH"

Runtime images are distributed via GitHub Container Registry:

- `ghcr.io/archeonis/agent-os-codex:latest` contains the official Codex binary and Agent OS instructions.
- `ghcr.io/archeonis/agent-os-claude-base:latest` contains the Claude runtime base and instructions. The CLI installs the pinned, unmodified official Claude Code package into a local image layer automatically (no publicly redistributed Claude binary).

The daemon checks the latest compatible Agent OS registry channel on startup and every six hours, pulling missing layers in the background. New sessions use the downloaded immutable image ID; existing sessions retain the version and image ID stored in their state. The previous image is retained if a download fails. Do not prune images used by saved sessions. The registry publishes tested versions, not arbitrary upstream releases. To download the current registry image immediately and wait until it is ready, run:

```sh
agent-os update codex
agent-os update claude             # add provider UUID if multiple Claude registrations
```

The command uses the registered container engine, updates the shared image cache without restarting the daemon, and reports failure with a nonzero exit code. Disable automatic periodic updates (manual updates remain available) with `AGENT_OS_IMAGE_UPDATES=0` in the provider's environment file. Source recipes and existing image bundles remain fallback options. The release workflow currently builds Linux x86_64 images; other architectures may need a local build.

## Connect

Register a workstation in Agent OS Integrations; then run the generated command or use:

    agent-os connect codex
    agent-os connect claude --engine docker
    agent-os connect codex --engine podman

Default engine selection prefers rootless Podman, then local Docker. Remote Docker contexts and Docker user namespace remapping are rejected. The selected engine and immutable image are recorded in the user service configuration. Task execution never falls back to native host execution. A legacy native registration must be stopped manually before registering a separate container provider. Do not change engine/image while tasks are active; saved session state may require migration.

Codex: sign in with the official device login in a dedicated local container. The local account lock serializes managed credential use and allows Codex to refresh its own token. The user's ordinary ~/.codex is not mounted. Claude Code: generate a subscription setup token using the official Claude CLI on your host, or supply your existing setup token when prompted. The token stays local and is supplied only to the official Claude Code binary in the task container. This is for the consenting user's own subscription and personal automation, not a subscription broker for other users. No API key fallback is configured. A container process may be able to access its own credential; never run untrusted tasks with a personal subscription.

    agent-os list
    agent-os status codex
    agent-os start claude
    agent-os stop codex
    agent-os logs claude
    agent-os login codex

Codex login retries the existing registration; stop active work first. Claude token renewal can be performed by reconnecting its stopped provider. A task has persistent, private workspace and session state. The daemon keeps the control-plane registration key on the host. A task-scoped MCP grant is issued separately. Docker access is privileged on rootful hosts; rootless Docker uses UID 0 inside its user namespace, not host root. Use rootless Podman where available. Do not give the container a host runtime socket.

## MCP

    agent-os mcp

The command runs a stdio proxy with human OAuth to the remote Agent OS MCP endpoint. An explicit HTTPS /mcp URL may be supplied. No provider or subscription token is used.

## Tests

    npm ci
    npm run check
    npm test

Fixture tests exercise the local protocol, session recovery and engine arguments. Real engine and subscription tests require a consenting user's Linux workstation.
