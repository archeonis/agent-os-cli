# Changelog

## [0.11.1](https://github.com/archeonis/agent-os-cli/compare/v0.11.0...v0.11.1) (2027-01-01)


### Bug Fixes

* migrate delegated checkout to canonical Objective MCP tools ([1999847](https://github.com/archeonis/agent-os-cli/commit/1999847c7b38d93cbbd2f1bcb17470ecd846e078))

## [0.11.0](https://github.com/archeonis/agent-os-cli/compare/v0.10.0...v0.11.0) (2026-12-30)


### Features

* align managed runtime wake policy with MCP Events ([2ca3c30](https://github.com/archeonis/agent-os-cli/commit/2ca3c3038fe29eaa92fd224ec953817726e319e4))

## [0.10.0](https://github.com/archeonis/agent-os-cli/compare/v0.9.1...v0.10.0) (2026-12-30)


### Features

* release progressive MCP skill and tool discovery ([f30213c](https://github.com/archeonis/agent-os-cli/commit/f30213cddfd3f65baafca7adba9a952b820fadd9))

## [0.9.1](https://github.com/archeonis/agent-os-cli/compare/v0.9.0...v0.9.1) (2026-12-29)


### Bug Fixes

* support concurrent Codex sessions with a single native refresh owner ([d709fd1](https://github.com/archeonis/agent-os-cli/commit/d709fd135a73f80dac84a7ed00f773273deea44c))

## [0.9.0](https://github.com/archeonis/agent-os-cli/compare/v0.8.1...v0.9.0) (2026-12-29)


### Features

* report running CLI version and bounded provider diagnostics ([6a59dd3](https://github.com/archeonis/agent-os-cli/commit/6a59dd3e0c0cdc6e270d1f862714cab406fc58c7))

## [0.8.1](https://github.com/archeonis/agent-os-cli/compare/v0.8.0...v0.8.1) (2026-12-29)


### Bug Fixes

* prepare delegated Codex checkout before launching model ([081654e](https://github.com/archeonis/agent-os-cli/commit/081654ec39d52ebb157dd1cb427fab0dcc1289c7))

## [0.8.0](https://github.com/archeonis/agent-os-cli/compare/v0.7.1...v0.8.0) (2026-12-29)


### Features

* automate full CLI upgrades and guarded releases ([43f4493](https://github.com/archeonis/agent-os-cli/commit/43f4493d27be0e0401eb2d7c5de6a05123f9f51e))

## [0.7.1](https://github.com/archeonis/agent-os-cli/compare/v0.7.0...v0.7.1) (2026-12-29)


### Bug Fixes

* handle Codex runtime approvals and AgentOS tool calls ([52a1b32](https://github.com/archeonis/agent-os-cli/commit/52a1b32ed13f26fd05251ac23762d87abf0af442))

## [0.7.0](https://github.com/archeonis/agent-os-cli/compare/v0.6.0...v0.7.0) (2026-12-29)


### Features

* disconnect host and safely refresh daemon during installation ([50c3d23](https://github.com/archeonis/agent-os-cli/commit/50c3d23528adee5f617653b5ea324f6cf9a5357c))

## [0.6.0](https://github.com/archeonis/agent-os-cli/compare/v0.5.0...v0.6.0) (2026-12-29)


### Features

* forward durable runtime tool and native usage telemetry ([f5784f0](https://github.com/archeonis/agent-os-cli/commit/f5784f0f1d0bff7f2a0b388d73f48d6b696dca68))
* provider-wide FIFO concurrency and isolated runtime profiles ([1f3865d](https://github.com/archeonis/agent-os-cli/commit/1f3865dc66ee69ee9fe5c7da2ca9eb424956cc7c))
* simplify unified host CLI and use public WebSocket domain ([d261cf5](https://github.com/archeonis/agent-os-cli/commit/d261cf5dc315e00abd1949d8680a698f7fed43db))

## [0.5.0](https://github.com/archeonis/agent-os-cli/compare/v0.4.1...v0.5.0) (2026-12-29)


### Features

* **cli:** add managed Antigravity provider ([6a4dc0d](https://github.com/archeonis/agent-os-cli/commit/6a4dc0d4e066585e260173cef536fe863acafc96))
* unify local runtimes with model policy and goal-aware wakeups ([485aa60](https://github.com/archeonis/agent-os-cli/commit/485aa602be8813b084f89d6ff46cb4ab468d3599))


### Bug Fixes

* **antigravity:** use supported official installer directory option ([c720fe0](https://github.com/archeonis/agent-os-cli/commit/c720fe0f64365398277dd7857e0b5b4d57e0167a))

## [0.4.1](https://github.com/archeonis/agent-os-cli/compare/v0.4.0...v0.4.1) (2026-12-29)


### Bug Fixes

* **cli:** use release-managed version and gated publishing ([0901b22](https://github.com/archeonis/agent-os-cli/commit/0901b22653534f348b8631c25713a04917234ebf))

## 0.4.0 (2026-12-29)

- Public, self-contained Agent OS CLI releases for Linux and macOS, AMD64 and ARM64.
- Platform-native user services (systemd and launchd).
- Docker and Podman runtime support, explicit image refresh and automatic background updates.
- Public multi-architecture Codex and Claude base images.
