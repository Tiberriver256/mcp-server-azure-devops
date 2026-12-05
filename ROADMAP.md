# Roadmap

This explanation and planning guide is for users and contributors evaluating the direction of `mcp-server-azure-devops`. This community server continues alongside Microsoft's official Azure DevOps Model Context Protocol (MCP) server ([microsoft/azure-devops-mcp](https://github.com/microsoft/azure-devops-mcp)).

If you use Azure DevOps Services (cloud), start with the official Microsoft server unless you need features specific to this repository. See [Discussion #237](https://github.com/Tiberriver256/mcp-server-azure-devops/discussions/237) for background.

> **Internal Engineering Log:** [`LEDGER.md`](./LEDGER.md) is an internal historical engineering log for maintainers and contributors. It records past architectural decisions, verified baseline metrics, and on-premises Azure DevOps Server findings, and it is not end-user documentation.

## Where This Server Differentiates

- **Azure DevOps Server (on-premises) support**: Covers older versions that the official server may not support. Personal Access Token (PAT) authentication against a collection URL such as `https://server:8080/tfs/DefaultCollection` is the primary path.
- **Broad cross-deployment tools**: Delivers practical tools for both Azure DevOps Services and Azure DevOps Server. Each tool respects REST API version boundaries.
- **Automation stability**: Keeps runtime dependencies minimal and verifies changes with property-based and differential tests. Continuous Integration (CI) also runs live integration checks.

## Completed Milestones

- [x] Keep dependencies secure with weekly Dependabot updates and `npm audit --audit-level=moderate` in CI.
- [x] Upgrade `azure-devops-node-api` to v17 and `zod` to v4 with native `z.toJSONSchema` input schemas.
- [x] Replace runtime dependencies (`axios`, `dotenv`, `minimatch`, `jszip`) with native Node.js built-ins (`fetch`, `process.loadEnvFile`, `path.posix.matchesGlob`, `zlib`). Adopted on Node.js 22 and running on Node.js `>=24.0.0`.
- [x] Deliver pipeline inspection and triggers, toolset filtering, fail-closed read-only mode, pull request merge and auto-complete, and Test Plans tools with on-premises compatibility.
- [x] Unify the server session, authentication caching, and declarative tool registry, and add property-based (`fast-check`) and differential test suites.
- [x] Modernize the toolchain to Node.js `>=24.0.0` (Node 24 and 26 Long-Term Support (LTS) CI matrix) and TypeScript 7 (`ES2024`, `erasableSyntaxOnly`). Adopted native `node:test` with V8 coverage, `node --watch`, and MCP Inspector `2.16.0`, removing Jest, `ts-jest`, TypeScript 6, and `tsx`.
- [x] Ship Streamable HTTP transport and Docker containerization with fail-closed security defaults (`127.0.0.1` loopback bind, `--trusted-proxies`, `entra-obo`, `/healthz`, `/readyz`, and `/webhooks/ado`).
- [x] Build offline on-premises Azure DevOps Server version-matrix testing (`npm run test:matrix` and declarative profiles under `tests/fixtures/ado-server-profiles/`).

## Near Term

- [ ] Prune stale Dependabot and automation branches and keep the Release Please workflow current.
- [ ] Expand on-premises REST `api-version` regression fixtures as new Azure DevOps Server updates ship.

## Non-Goals

- Duplicating every cloud-only feature that the official Microsoft server already maintains for Azure DevOps Services users.
- Breaking Azure DevOps Server compatibility to chase cloud-only preview APIs.

## How to Contribute

Open a GitHub issue and state whether your environment is **Azure DevOps Services** or **Azure DevOps Server** (including the server version). On-premises bug reports and compatibility findings receive priority. For development setup and coding rules, read [CONTRIBUTING.md](CONTRIBUTING.md).
