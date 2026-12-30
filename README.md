# Agent OS CLI

Connect a workstation to [Agent OS](https://agent-os.archeonis.dev). One host daemon routes agent tasks to Codex, Claude Code or Antigravity containers using your subscriptions.

## Install

Linux and macOS · AMD64 and ARM64 · Docker or Podman

```sh
curl -fsSL https://raw.githubusercontent.com/archeonis/agent-os-cli/main/scripts/install.sh | sh
```

The installer registers a user-level update timer (systemd on Linux, launchd on macOS). Stable CLI versions and runtime images update automatically, without sudo. A full CLI update pins the exact stable tag, verifies the platform archive checksum, drains existing tasks and durable receipts before restarting a registered running daemon, and never downgrades. If the host stays busy or the release cannot be fetched, the next scheduled check retries without stopping work. A stopped provider remains stopped. Existing registration and session data are preserved. Install once from a version that predates the timer; from v0.6.0 or earlier, stop the old daemon after active work has finished before installing.

[Download binaries](https://github.com/archeonis/agent-os-cli/releases) · [Prerequisites](docs/operations.md#container-engine-prerequisites)

## Connect

Register a workstation in Agent OS → Integrations. Run its generated command (or `agent-os connect PROVIDER_ID`). The WebSocket endpoint is selected automatically. Enable the runtimes and exact model IDs you want to advertise, then start the host.

```sh
agent-os enable codex --model MODEL_ID
agent-os enable claude --model MODEL_ID
agent-os enable antigravity --model MODEL_ID
agent-os start
```

Follow the official subscription login prompts. Repeat `--model` for several IDs. Allow the advertised models in Agent OS; new models are denied until explicitly allowed. Existing sessions retain their original runtime and model.

## Commands

| Command | Purpose |
| --- | --- |
| `agent-os disconnect` | After revoking and stopping, archive registration and sessions locally |
| `agent-os models` | List locally enabled model IDs |
| `agent-os start / stop / restart / status / logs` | Manage one host daemon |
| `agent-os enable / disable <runtime>` | Configure runtimes while stopped |
| `agent-os login <runtime>` | Renew subscription login while stopped |
| `agent-os update [cli]` | Check and apply the latest stable full CLI release immediately |
| `agent-os update <runtime>` | Download runtime image update immediately |
| `agent-os doctor` | Check prerequisites |
| `agent-os mcp` | Start local MCP proxy |

Runtime images refresh automatically. Run only trusted tasks. [Host setup and migration](docs/host.md) · [Antigravity](docs/antigravity.md)

### Parallel agents

Set **Capacity** in Agent OS under your local provider. Codex and Claude Code can run isolated task sessions concurrently with one login profile. The Codex host retains the native managed login and serializes refresh; workers receive only access tokens via the Codex App Server experimental external-token protocol. No refresh token is copied into a task session. An interrupted or unconfirmed native refresh still requires a fresh local login. The external-token protocol must be supported by the session's Codex image; unsupported runtimes fail closed.

Antigravity still runs one task per managed login profile. For additional Antigravity slots, stop the host after active work finishes and sign in independently:

```sh
agent-os stop
agent-os login antigravity --profile second
agent-os start
```

Only add profiles you actually need. Existing sessions keep their original profile and model. The provider capacity is shared across all runtimes and workspaces.


### Progressive MCP discovery

The provider fetches the authenticated operation's current MCP tool catalog for telemetry labels, rather than maintaining a hardcoded allowlist. Codex uses native discovery, Claude Code explicitly enables Tool Search, and Antigravity keeps only the workspace connection check eager. Workers discover `get_skill` for the core and execution guides; module instructions and references are loaded when needed. Legacy servers remain supported through `get_agent_os_skill`.

### Delivery

Task branches are integrated using the **Merge to main** workflow (`branch`,
`sha`, `request_id`). It forms the exact candidate, tests the candidate with
read-only permissions, then atomically moves main and deletes the unchanged
task branch. Main pushes and successful integration workflow runs start release
automation. Release Please's metadata-only release commit is tested on all four
platforms and fast-forwarded only if both main and the release PR are unchanged.
The resulting draft becomes the latest release only after all four archives
and their checksums have been verified. A periodic recovery check retries
unpublished drafts. No manual release PR merge or local upgrade is required
after the first installation of an updater-enabled release.

The macOS ARM64 release bundle is cross-built on the hosted Intel macOS runner
when using CI: the exact official ARM64 Node archive is SHA256-verified and both
Node and the portable lock binary are checked for ARM64 Mach-O architecture.
The packaged JavaScript is exercised with the same-version host Node; full
native Apple Silicon runtime execution requires an Apple Silicon host.

The host daemon reports its installed CLI version and a bounded structured
diagnostic tail to the account-owned Local runtime providers integration.
Logs describe connection, capacity/offer, claim and execution outcomes; Agent
OS does not receive raw stdout, local paths, command arguments or credentials.
For startup failures or full local service output, use `agent-os logs`.
