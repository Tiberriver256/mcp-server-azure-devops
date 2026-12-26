![Azure DevOps MCP Server](./docs/assets/banner.svg)

# Azure DevOps MCP Server

[![CI](https://github.com/Tiberriver256/mcp-server-azure-devops/actions/workflows/main.yml/badge.svg)](https://github.com/Tiberriver256/mcp-server-azure-devops/actions/workflows/main.yml)
[![npm version](https://badgen.net/npm/v/@tiberriver256/mcp-server-azure-devops?color=c2410c)](https://www.npmjs.com/package/@tiberriver256/mcp-server-azure-devops)
[![Node.js >=24.0.0](https://img.shields.io/badge/node-%3E%3D24.0.0-2e7d32)](./package.json)

<!-- doc-meta: mode=tutorial, audience=USER, OPS, CONTRIB, AGENT-REPO, AGENT-MCP -->

Connect AI assistants to Azure DevOps Server (on-premises) and Azure DevOps Services over stdio or Streamable HTTP. The server exposes 105 tools across 13 toolsets, workflow prompts, argument completions, `ado://` resources, and Model Context Protocol (MCP) events.

> **Official server versus community server:** Microsoft maintains the official cloud-focused server at [microsoft/azure-devops-mcp](https://github.com/microsoft/azure-devops-mcp). Choose this community server when you need Azure DevOps Server 2019, 2020, or 2022 support, self-hosted Streamable HTTP with `entra-obo`, or `--read-only` tool scoping.

## Quickstart

Requires Node.js `>=24.0.0`. Run the interactive setup wizard:

```bash
npx -y @tiberriver256/mcp-server-azure-devops init
```

The wizard detects your Git remote, checks your Server or Cloud connection live, and writes a self-documenting `ado-mcp.env` file. It configures Claude Desktop, Cursor, VS Code, Claude Code, or Docker using `--config` so secrets stay out of client JSON.

Verify your configuration at any time with `npx -y @tiberriver256/mcp-server-azure-devops doctor`, or follow [Quickstart and Manual Client Setup](./docs/quickstart.md).

## Highlights

- **On-premises first:** Supports Azure DevOps Server 2019, 2020, and 2022 with `/tfs` and non-`/tfs` collection URLs.
- **105 tools across 13 toolsets:** Every tool declares an object-rooted `outputSchema` with `structuredContent` and optional MCP Tasks (`tasks/*`). Scope exposure with `--toolsets` (`pr-review`, `ci-debug`, `boards`, `core`) and fail-closed `--read-only`.
- **Four authentication methods:** Supports `pat`, `azure-identity`, `azure-cli`, and `entra-obo` for stateless multi-user HTTP.
- **Streamable HTTP and MCP events:** Ships with Host and Origin checks, reverse-proxy rate limiting, Spotlighting nonces, and webhooks.

## Documentation

- **Quickstart and manual client setup:** [docs/quickstart.md](./docs/quickstart.md)
- **Tools reference (all 105 tools):** [docs/tools/README.md](./docs/tools/README.md)
- **Configuration, environment variables, and CLI flags:** [docs/configuration.md](./docs/configuration.md)
- **Authentication (`pat`, `azure-identity`, `azure-cli`, `entra-obo`):** [docs/authentication.md](./docs/authentication.md)
- **Self-hosted HTTP and Docker runbook:** [docs/deployment/http-and-docker.md](./docs/deployment/http-and-docker.md)
- **Resources, prompts, and completions:** [docs/tools/resources.md](./docs/tools/resources.md)
- **Contributing:** [CONTRIBUTING.md](./CONTRIBUTING.md) and [docs/testing/README.md](./docs/testing/README.md)
