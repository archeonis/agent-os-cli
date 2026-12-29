# Agent OS CLI

Connect your [Agent OS](https://agent-os.archeonis.dev) workspace to local **Codex**, **Claude Code**, and **Antigravity** agents using your own subscription. The orchestrator runs on your host; agent tasks run in containers.

## Install

Linux and macOS · AMD64 and ARM64

```sh
curl -fsSL https://raw.githubusercontent.com/archeonis/agent-os-cli/main/scripts/install.sh | sh
```

Requires [Docker](https://docs.docker.com/engine/install/) or [Podman](https://podman.io/docs/installation) running locally. On macOS, use Docker Desktop or a running rootless Podman Machine. The installer checks prerequisites and verifies the release checksum. No sudo or Node.js installation required.

If `agent-os` is not found, add `~/.local/bin` to your PATH.

[Download binaries manually](https://github.com/archeonis/agent-os-cli/releases) · [Platform prerequisites](docs/operations.md#container-engine-prerequisites)

## Connect

Register a local provider in **Agent OS → Integrations**, then run its generated command or:

```sh
agent-os connect codex
# or
agent-os connect claude
# or
agent-os connect antigravity
```

Follow the login prompts for your own subscription. The CLI starts a persistent user service (systemd on Linux, launchd on macOS) and selects an available container engine automatically. Override with `--engine docker` or `--engine podman`.

Only run trusted tasks with your subscription credentials. Antigravity uses a separate Google login in a managed container profile; see [Antigravity setup](docs/antigravity.md).

## Commands

Replace `<provider>` with `codex`, `claude`, or `antigravity`.

| Command | Purpose |
| --- | --- |
| `agent-os list` | List providers |
| `agent-os status <provider>` | Service status |
| `agent-os start <provider>` | Start service |
| `agent-os stop <provider>` | Stop service |
| `agent-os logs <provider>` | View logs |
| `agent-os login <provider>` | Sign in |
| `agent-os update <provider>` | Pull latest runtime image now |
| `agent-os doctor` | Check prerequisites |
| `agent-os mcp` | Start local MCP proxy |

Runtime images update automatically in the background. Use `agent-os --help` for all options.

## Development

[Operations and troubleshooting](docs/operations.md) · [Release process](docs/operations.md#release-process) · [GitHub Actions](https://github.com/archeonis/agent-os-cli/actions) · [Changelog](CHANGELOG.md)
