# Azure DevOps MCP Server Development Instructions

<!-- doc-meta: mode=reference, audience=AGENT-REPO -->

Use these development instructions when working on the Model Context Protocol (MCP) server `mcp-server-azure-devops`. Start with [AGENTS.md](../AGENTS.md) for non-negotiable agent rules and [CONTRIBUTING.md](../CONTRIBUTING.md) for the complete contributor walkthrough, directory layout, and pull request workflow.

## Prerequisites and Environment

- **Runtime**: Node.js `>=24.0.0` (tested on Node 24 and 26 Long-Term Support (LTS)) and `npm`.
- **Auth methods**: `pat`, `azure-identity`, `azure-cli`, and `entra-obo`. See [docs/authentication.md](../docs/authentication.md) for setup details.
- **Local `.env`**: Copy `.env.example` to `.env` or run `./setup_env.sh` for interactive Azure CLI setup.

## High-Signal Commands

Run these offline commands before submitting a pull request:

```bash
npm ci
npm run format:check
npm run lint
npm run build
npm run typecheck
npm run test:coverage
npm run test:matrix
npm run test:e2e:offline
npm run docs:check
```

Additional commands for targeted workflows:

- `npm run test:unit` (alias `npm test`): Run offline unit, property-based (`*.spec.prop.ts`), and differential (`*.spec.diff.ts`) suites.
- `npm run test:int` and `npm run test:e2e`: Run live integration and stdio end-to-end (E2E) tests against a real Azure DevOps instance configured in `.env`.
- `npm run dev`, `npm run start`, and `npm run inspector`: Run watch mode, compiled output (`dist/index.js`), or MCP Inspector.
- `npm run commit`: Launch the Conventional Commits prompt.

## Architecture Quick Map

- **Entry points**: `src/index.ts` (CLI and startup) and `src/server.ts` (MCP server, tool filtering, resources, events).
- **Transports (`src/transport/`)**: Streamable HTTP transport, security headers, `--trusted-proxies`, `entra-obo` middleware, and bounded Server-Sent Events (SSE) event store.
- **Feature modules (`src/features/*`)**: 13 toolsets (`analytics`, `events`, `organizations`, `pipelines`, `projects`, `pull-requests`, `repositories`, `search`, `test-plans`, `users`, `wikis`, `work`, `work-items`) exporting `FeatureModule` via `defineTool()`.
- **Shared seams (`src/shared/*`)**: `auth/`, `config/`, `enums/`, `errors/`, `events/`, `http/`, `registry/`, `resources/`, `security/`, `session/`, `test/`, `types/`, `utils/`, `azure-devops-url.ts`, and `logging.ts`. `events/` houses the SEP-3415 event engine, ring buffer, polling watcher, and webhook normalizer, while `security/` holds the Spotlighting wrapper.

## Coding Guardrails

- **TypeScript 7 (`erasableSyntaxOnly: true`)**: Use explicit `.ts` or `/index.ts` relative imports, `.js` for `azure-devops-node-api` and `typed-rest-client` deep subpaths, and `as const` objects instead of `enum`. Never use `@/` path aliases.
- **Stdio protection**: Never call `console.*` in `src/` (`no-console` enforced by Oxlint). Log through `src/shared/logging.ts`.
- **Docs parity**: Update [docs/tools/README.md](../docs/tools/README.md), the matching toolset file, [docs/configuration.md](../docs/configuration.md), and `.env.example` in the same pull request, following [docs/standards/technical-writing-standards.md](../docs/standards/technical-writing-standards.md). For full repository links, consult [llms.txt](../llms.txt). For testing conventions and Continuous Integration (CI) secrets, see [docs/testing/README.md](../docs/testing/README.md) and [docs/ci-setup.md](../docs/ci-setup.md).

## Available Skills

| Skill Name | Use When... | Path |
|------------|-------------|------|
| skill-creator | Create new skills, modify and improve existing skills, and measure skill performance. Use when users want to create a skill from scratch, edit, or optimize an existing skill, run evals to test a skill, benchmark skill performance with variance analysis, or optimize a skill's description for better triggering accuracy. | [skills/skill-creator/SKILL.md](skills/skill-creator/SKILL.md) |
| azure-devops-rest-api | Implementing new Azure DevOps API integrations, exploring API capabilities, or referencing the official OpenAPI specs from vsts-rest-api-specs. | [skills/azure-devops-rest-api/SKILL.md](skills/azure-devops-rest-api/SKILL.md) |
