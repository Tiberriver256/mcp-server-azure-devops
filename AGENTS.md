# AGENTS.md instructions for mcp-server-azure-devops

<!-- doc-meta: mode=reference, audience=AGENT-REPO -->

Use this file as the single canonical entry point for repository coding agents working in `mcp-server-azure-devops`. Read linked documents on demand instead of bulk-loading large history files.

## Core Commands

Run these offline commands with Node.js `>=24.0.0` before finalizing changes:

```bash
npm run docs:check
npm run lint
npm run typecheck
npm test
```

Additional verification scripts for broader changes:

- `npm run format:check`: Verify `oxfmt` formatting across `src/` and `tests/`.
- `npm run build`: Clean `dist/` and compile TypeScript 7 output.
- `npm run test:coverage`: Run unit, property, and differential suites with V8 coverage thresholds.
- `npm run test:matrix`: Run offline Azure DevOps Server 2019, 2020, 2022, and Services compatibility tests.
- `npm run test:e2e:offline`: Run the offline multi-tier stdio and HTTP end-to-end (E2E) suite.

## Non-Negotiable Code Rules

- **No `console.*` in `src/`**: Never call `console.log`, `console.warn`, or `console.error` in `src/` because stdout carries Model Context Protocol (MCP) stdio JSON-RPC frames. Use `src/shared/logging.ts`.
- **No `@/` path aliases**: Always write explicit `.ts` or `/index.ts` relative imports. Use explicit `.js` extensions on deep subpaths of `azure-devops-node-api` and `typed-rest-client`.
- **Erasable TypeScript 7 only**: `tsconfig.json` enforces `erasableSyntaxOnly: true`. Use `as const` objects instead of `enum`.
- **Do not bulk-read large logs**: Never bulk-read `LEDGER.md` or `CHANGELOG.md` because both are large historical logs (`LEDGER.md` exceeds 100 KB and `CHANGELOG.md` exceeds 40 KB). Search them with targeted patterns only when historical context is strictly needed.
- **Same-pull-request documentation updates**: Update docs and `.env.example` in the same pull request whenever code changes a tool, parameter, CLI flag, environment variable, or resource URI.

## Canonical Pointers

- [CONTRIBUTING.md](CONTRIBUTING.md): Project layout, `defineTool()` / `FeatureModule` contract, all npm scripts, and pull request workflow.
- [docs/standards/technical-writing-standards.md](docs/standards/technical-writing-standards.md): All 100 documentation rules, ASD-STE100 prose rules, and Continuous Integration (CI) enforcement tiers.
- [docs/testing/README.md](docs/testing/README.md): Test layers, naming conventions, property and differential suites, and `.env` setup.
- [docs/tools/README.md](docs/tools/README.md): Master index of all 105 MCP tools across 13 toolsets.
- [llms.txt](llms.txt): Complete repository documentation map in `llmstxt.org` format.

## Required Reference Triggers

<important-knowledge>
  <read-this-entire-file>docs/important-knowledge/azure-devops-rest-api-research.md</read-this-entire-file>
  <when>Researching Azure DevOps REST APIs, selecting api-version, or handling Azure DevOps Server (on-premises) endpoints.</when>
</important-knowledge>

<important-knowledge>
  <read-this-entire-file>docs/important-knowledge/llm-tldr-cli.md</read-this-entire-file>
  <when>Using llm-tldr CLI for repository analysis or investigating URL-based server selection.</when>
</important-knowledge>
