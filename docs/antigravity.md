# Antigravity

Agent OS uses Google's official `agy` CLI and personal Google AI sign-in, not an API key or Vertex AI credentials. Google controls subscription eligibility, quotas, and availability.

## Connect

Register a local provider with environment `antigravity` in Agent OS and run:

```sh
agent-os connect antigravity
```

Follow the official browserless login instructions. The host daemon runs through systemd or launchd; tasks use a local Docker or Podman container. AMD64 and ARM64 are supported by the build pipeline. A separate encrypted Secret Service collection is created per provider. The host's macOS Keychain or Linux desktop keyring is never mounted or copied.

To sign in again, stop the provider, run `agent-os login antigravity`, then `agent-os start antigravity`. If multiple providers are registered, append the provider ID. Never provide Google credentials to Agent OS.

## Runtime

The public GHCR base image contains dependencies and Agent OS instructions only. Google's CLI is downloaded from its official installer and built into a local image. Automatic refresh checks every six hours; `agent-os update antigravity` starts the update immediately. Existing conversations keep their original immutable image. The task container receives an operation-scoped MCP credential and its own persistent conversation directory, plus the provider's dedicated Google credential store. Only run trusted tasks: arbitrary code inside the task container can access its mounted provider credential store. Stop the provider before changing login state.

The adapter requires the Agent OS MCP tool to be available, resumes only the exact recorded conversation, rejects uncertain execution replay, and never enables the CLI's permission-bypass mode. Live Google-account authentication and task delegation must still be verified by a user with an eligible subscription.

[Official Antigravity CLI documentation](https://antigravity.google/docs/cli)
