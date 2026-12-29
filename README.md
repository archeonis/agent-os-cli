# Agent OS CLI

One Linux host daemon per connected provider, with Codex or Claude Code running exclusively in task containers. The remote Agent OS service owns plans, assignments, events and MCP authorization. The local MCP proxy can also be started independently.

## Install

Node.js 22+, systemd user services, flock, Git and either rootless Podman or a local Docker Engine are required for agent execution. The MCP proxy only needs Node. Install directly from a checkout:

    npm install --global --prefix "$HOME/.local" .
    export PATH="$HOME/.local/bin:$PATH"

The public repository publishes source and container build recipes. Missing images are built on first use, requiring registry/package access. The CLI also supports a separately supplied image-bundled package with engine-loadable image archives and checksums; such a package does not pull agent images separately. npm dependency installation can still require network access. Images contain official runtime binaries and Agent OS bootstrap instructions. Public CI builds and verifies the images but does not redistribute the third-party binaries.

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
