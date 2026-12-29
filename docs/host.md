# Host registration and model policy

One authenticated connection per workstation, many locally enabled runtimes. Only the daemon runs on the host. Tasks continue to use Docker or Podman. Each runtime keeps its own managed subscription credentials and immutable per-session container image.

The host advertises exact runtime-qualified model IDs (e.g. `codex:<vendor-slug>`). Configure vendor model IDs using repeatable `--model` options. Model availability/entitlement must be checked against the vendor account; the advertised list is an operator-configured catalog, not proof of subscription access. No new model is implicitly approved. The server intersects the advertised catalog with the owner's explicit allowlist at claim, and the host independently checks it before launching. Auto-selection is deterministic in local runtime/model configuration order. A resumed conversation retains its original model and runtime; a removed model blocks the next turn rather than falling back.

This constrains the main model selected by Agent OS; vendor-internal evaluator, auxiliary and subagent models may be chosen by the vendor. The scope is not a network-level model firewall.

## Goals

Host wake operations include `goal: {action:"resume-existing"}`. Codex reads its existing native goal using the App Server goal API and reactivates a paused goal after starting the wake turn; old versions without goal reads fall back to ordinary session resume, never creating a new goal. Claude Code restores an active native goal from the resumed session (documented by the vendor). Antigravity resumes its exact conversation; native goal state and independent goal control in headless mode require live verification. Goal completion is not inferred from a turn receipt.

## Connection

Use `agent-os connect PROVIDER_ID` or the command provided by Agent OS Integrations. The CLI uses the public WebSocket domain by default; existing explicit AWS endpoints remain accepted during migration. To refresh the service files or switch an existing host to the public domain, wait for a safe boundary, stop it, reconnect using its existing provider ID and then start it. The daemon keeps the existing token, runtime settings and sessions.

## Migration

Existing runtime-specific registrations continue working with their original data and sessions; they are legacy and do not receive the new host allowlist. Finish their tasks, stop their old services with the OS service manager and revoke those registrations in Agent OS when safe. Create one new host registration and sign into enabled runtimes. Legacy runtime-specific CLI commands have been removed. Stop old systemd units or launchd agents using their original service names before installing or starting the host. No existing conversations or credentials are silently moved. To change runtime configuration, wait for current work, stop the host, enable or disable runtimes, then start it again. A disabled runtime keeps data for later use.
