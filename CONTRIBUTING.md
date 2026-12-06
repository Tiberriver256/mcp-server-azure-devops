# Contributing to Azure DevOps MCP Server

<!-- doc-meta: mode=how-to, audience=CONTRIB -->

Follow these conventions when extending, testing, or releasing the Model Context Protocol (MCP) server `mcp-server-azure-devops`. Keeping tools, tests, and documentation synchronized prevents drift.

## Prerequisites

- **Node.js `>=24.0.0`**: Tested on Node 24 and Node 26 Long-Term Support (LTS). The project uses native TypeScript execution, `node:test`, V8 coverage, `node --watch`, `fetch`, `process.loadEnvFile`, `path.posix.matchesGlob`, and `zlib`.
- **npm**: Matches the version bundled with Node.js 24 or later.

## Local Setup

Clone the repository and install dependencies before running the server locally.

```bash
npm ci
```

Configure a local `.env` file using one of two methods:

- Copy `.env.example` to `.env` and fill in your Azure DevOps settings:

```bash
cp .env.example .env
```

- Run the interactive Azure CLI helper script to generate `.env` for Azure DevOps Services:

```bash
./setup_env.sh
```

Run the compiled server to match the published package, or start watch mode during active development:

```bash
npm run build
npm start
```

```bash
npm run dev
```

To inspect tools interactively with MCP Inspector, run:

```bash
npm run inspector
```

## Project Structure

The server combines declarative feature modules with deep shared infrastructure modules:

```text
src/
 ├── index.ts              # CLI entry point, init/doctor dispatch, env loading, stdio and HTTP startup
 ├── cli/                  # Zero-dependency Node 24 init/doctor wizard, TUI prompts, probes, self-documenting env renderer
 ├── server.ts             # MCP Server setup, tool filtering, O(1) dispatch, resources, events
 ├── transport/            # Streamable HTTP transport, security headers, trusted proxies, Microsoft Entra ID OBO
 ├── shared/
 │   ├── auth/             # Lazy-loaded auth providers, Microsoft Entra ID JWT validation, Microsoft Entra ID OBO exchange
 │   ├── azure-devops-url.ts # Cloud and Azure DevOps Server URL normalization
 │   ├── config/           # Env loading, CLI option parsing, version, tool filtering
 │   ├── enums/            # Prototype-safe bidirectional enum mappers
 │   ├── errors/           # Typed AzureDevOpsError hierarchy and secret redaction
 │   ├── events/           # SEP-3415 event engine, ring buffer, polling watcher, webhook normalizer
 │   ├── http/             # Zero-dependency native fetch HttpClient
 │   ├── logging.ts        # Stdio-safe stderr logger
 │   ├── registry/         # Declarative defineTool() and FeatureModule contract
 │   ├── resources/        # ado:// resource URI parser and builder
 │   ├── security/         # Spotlighting untrusted-data wrapper
 │   ├── session/          # Cached AzureDevOpsSession (ToolContext) and identity resolver
 │   ├── test/             # Shared test helpers, JWT builders, and ZIP fixtures
 │   ├── types/            # Shared config and MCP tool definition types
 │   └── utils/            # Streams, bounded concurrency, globs, git diffs, ZIP reader, JSON Schema
 └── features/
     ├── analytics/
     ├── events/
     ├── organizations/
     ├── pipelines/
     ├── projects/
     ├── pull-requests/
     ├── repositories/
     ├── search/
     ├── test-plans/
     ├── users/
     ├── wikis/
     ├── work/
     └── work-items/
```

## TypeScript 7 and Node 24 Conventions

Follow these language and runtime rules across all code under `src/` and `tests/`:

- **Native erasable TypeScript**: `tsconfig.json` enforces `erasableSyntaxOnly: true` for native Node 24 execution. Use `as const` objects instead of TypeScript `enum`, and avoid parameter properties or namespaces.
- **Explicit relative imports**: Always include `.ts` or `/index.ts` extensions on relative imports. Never use `@/` path aliases.
- **Software Development Kit (SDK) subpath imports**: Include explicit `.js` extensions on deep subpaths from `azure-devops-node-api` and `typed-rest-client`.
- **Stdio safety**: Never call `console.log`, `console.warn`, or `console.error` in `src/`. Oxlint enforces `no-console` on `src/` because stdout carries MCP JSON-RPC frames. Write structured logs through `src/shared/logging.ts`.

## Adding a New Tool or Feature

Each feature module exports a `FeatureModule` (`{ toolset, tools }`) that registers its tools with `defineTool()`. Every handler receives the shared `ToolContext` session (`ctx.getWebApi()`, `ctx.requestAzureDevOps()`, `ctx.resolveProjectId()`, and `ctx.config`).

Write tools (`readOnly: false`) MUST explicitly declare both `destructive` and `idempotent` booleans so `ToolAnnotations` stay accurate. Read-only tools (`readOnly: true`) automatically set `readOnlyHint: true`, `destructiveHint: false`, and `idempotentHint: true`.

Follow these steps to add a tool to an existing feature module:

1. Add the Zod input schema to `src/features/<toolset>/schemas.ts`.
2. Implement the core logic in `src/features/<toolset>/<tool-name>/feature.ts`.
3. Register the tool in `src/features/<toolset>/index.ts` with `defineTool()`.
4. Add co-located `node:test` suites (`*.spec.unit.ts`, plus `*.spec.prop.ts` or `*.spec.diff.ts` for pure logic).
5. Update [docs/tools/README.md](docs/tools/README.md) and the matching toolset page under `docs/tools/`.
6. Run `npm run docs:check` and the offline verification scripts before opening a pull request.

When you add a brand-new toolset, add it to both `TOOLSET_NAMES` and `TOOLSET_ALIASES` in `src/shared/config/tool-filter.ts`. Also register the `FeatureModule` and registry entries in `src/server.ts`, and map `docs/tools/<toolset>.md` in `TOOLSET_DOC_FILES` inside `tests/docs/docs-integrity.spec.ts`.

## npm Scripts Reference

All contributor scripts run with Node.js `>=24.0.0` and zero third-party test runners:

| Script | Purpose |
| --- | --- |
| `npm run build` | Clean `dist/` and compile TypeScript 7 output to `dist/`. |
| `npm run typecheck` | Type-check `src/` via `tsconfig.json` and all test suites via `tsconfig.test.json`. |
| `npm run typecheck:tests` | Type-check test suites only (`tsconfig.test.json`). |
| `npm run lint` | Run type-aware Oxlint across the repository (`oxlint.config.mts`). |
| `npm run lint:fix` | Auto-fix safe Oxlint issues. |
| `npm run format` | Format TypeScript files in `src/` and `tests/` with `oxfmt`. |
| `npm run format:check` | Verify TypeScript formatting without writing changes. |
| `npm test` | Alias for `npm run test:unit` (offline unit, property, and differential suites). |
| `npm run test:unit` | Run `src/**/*.spec.{unit,prop,diff}.ts` using `node:test`. |
| `npm run test:coverage` | Run offline suites with V8 coverage thresholds (lines >=70%, branches >=50%, functions >=60%). |
| `npm run test:prop` | Run `fast-check` and `@hegeldev/hegel` property-based suites only (`*.spec.prop.ts`). |
| `npm run test:diff` | Run differential and OpenAPI contract oracle suites only (`*.spec.diff.ts`). |
| `npm run test:matrix` | Run the offline Azure DevOps Server 2019, 2020, 2022, and Services matrix tests. |
| `npm run test:netem` | Run the Linux kernel `tc netem` network-impairment chaos suite inside rootless `unshare -rn`. |
| `npm run test:e2e:offline` | Run the offline multi-tier end-to-end (E2E) suite against the mock Azure DevOps harness. |
| `npm run test:watch` | Run offline unit, property, and differential suites in watch mode. |
| `npm run test:int` | Run live integration suites against a real Azure DevOps instance configured in `.env`. |
| `npm run test:e2e` | Run the live stdio E2E test against a real Azure DevOps instance configured in `.env`. |
| `npm run docs:check` | Verify tool parity, configuration parity, relative links, and prose rules in managed docs. |
| `npm run dev` | Run `src/index.ts` directly with native Node TypeScript watch mode. |
| `npm start` | Run the compiled server from `dist/index.js`. |
| `npm run inspector` | Build the server and launch MCP Inspector against `dist/index.js`. |
| `npm run commit` | Launch the interactive Conventional Commits prompt (`@commitlint/prompt-cli`). |

## Testing and Quality Standards

This project follows Test-Driven Development and the Testing Trophy with property-based and differential suites. Read [docs/testing/README.md](docs/testing/README.md) for layer guidelines, file naming conventions, and live test setup.

Run these offline commands before submitting a pull request:

```bash
npm run format:check
npm run lint
npm run build
npm run typecheck
npm run test:coverage
npm run test:matrix
npm run test:e2e:offline
npm run docs:check
```

When you update documentation, follow [docs/standards/technical-writing-standards.md](docs/standards/technical-writing-standards.md). For Continuous Integration (CI) workflow jobs and secrets setup, see [docs/ci-setup.md](docs/ci-setup.md).

## Pull Request and Commit Workflow

1. Fork the repository and create a feature branch (`git checkout -b feat/my-change`).
2. Write a failing test first, implement the minimal fix, and refactor while keeping checks green.
3. Update relevant documentation in the same pull request whenever code changes tools, flags, or environment variables.
4. Commit changes using Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
5. Push your branch and open a pull request against `main`.

### Commit Message Format

Use the [Conventional Commits](https://www.conventionalcommits.org/) specification enforced by `commitlint.config.js` and Husky `commit-msg` hooks:

```text
<type>(<scope>): <subject>

<body>

<footer>
```

Write the subject in imperative present tense with a lowercase first letter and no trailing period. For breaking changes, start a footer line with `BREAKING CHANGE: ` or append `!` after the type.

Run `npm run commit` after staging files to use the guided commit prompt.

## Release Process

This repository uses [Release Please](https://github.com/googleapis/release-please) (configured in `.github/release-please-config.json`) and npm Trusted Publishers via OpenID Connect (OIDC) for automated releases:

1. Push Conventional Commits to `main`.
2. Wait for Release Please to open or update the release pull request.
3. Merge the release pull request to update `package.json` and `CHANGELOG.md`, create a tag, and publish to npm.

Before `1.0.0`, `fix:` and `feat:` commits bump patch, while `!` bumps minor. Starting at `1.0.0`, `feat:` bumps minor and `!` bumps major.

If a release or npm publish fails, follow [docs/release-troubleshooting.md](docs/release-troubleshooting.md).

## License

By contributing, you agree that your contributions are licensed under the project MIT license.
