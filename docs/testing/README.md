# Testing Strategy and Setup

<!-- doc-meta: mode=how-to, audience=CONTRIB -->

Write, run, and debug every offline and live test layer in `mcp-server-azure-devops`. Use the commands below to verify unit, property, differential, matrix, end-to-end, and documentation suites.

## Overview

The repository combines the **Testing Trophy** with **Property-Based Testing** (`fast-check` and `@hegeldev/hegel`) and **Differential Testing** against independent reference and OpenAPI oracles. Tests focus on observable behavior, security invariants, and wire-level contracts instead of brittle mock-mirroring snapshots.

## Test Layers

### 1. Static Analysis and Docs Integrity

- **TypeScript 7 (`npm run typecheck`)**: Checks `src/` via `tsconfig.json` and all test suites via `tsconfig.test.json`.
- **Oxlint (`npm run lint`)**: Runs type-aware linting (`oxlint.config.mts`), including `no-console` on `src/` to protect Model Context Protocol (MCP) stdio JSON-RPC framing.
- **Oxfmt (`npm run format:check`)**: Verifies consistent TypeScript formatting.
- **Documentation integrity (`npm run docs:check`)**: Runs `tests/docs/docs-integrity.spec.ts` to verify tool parity, environment variable and CLI flag parity, resource templates, relative links, and prose rules.

### 2. Unit Tests (`*.spec.unit.ts`)

Co-located unit tests verify focused business logic, error mapping, transport security, streaming I/O, and server dispatch without touching external networks.

Run unit, property-based, and differential suites together with `npm run test:unit` (or its alias `npm test`). `npm test` runs `test:unit` only and skips matrix, offline end-to-end (E2E), integration, and live E2E suites.

### 3. Property-Based Tests (`*.spec.prop.ts`)

Powered by [`fast-check`](https://fast-check.dev/), property-based suites assert structural and security invariants across hundreds of generated inputs with automatic counterexample shrinking:

- **Security invariants**: Fail-closed `--read-only` filtering (`tool-filter.spec.prop.ts`), secret redaction (`error-redaction.spec.prop.ts`), Spotlighting wrappers (`spotlighting.spec.prop.ts`), and Analytics Open Data Protocol (OData) `[BLOCKED]` guardrails (`odata-guardrails.spec.prop.ts`).
- **Parser and round-trip laws**: Covers `ado://` Uniform Resource Identifier (URI) round-tripping (`ado-resource-uri.spec.prop.ts`), URL normalization (`azure-devops-url.spec.prop.ts`), and enum bijections (`enums/index.spec.prop.ts`). Also verifies event ring buffer bounds (`ring-buffer.spec.prop.ts`) and ZIP round-tripping (`zip-reader.spec.prop.ts`).
- **Domain and schema invariants**: Test Plans XML step encoding (`test-plans/helpers.spec.prop.ts`), pipeline helpers (`pipelines.spec.prop.ts`), repository tree formatting and search-replace (`tree-and-commit.spec.prop.ts`), and pull request schema rules (`pull-requests.spec.prop.ts`).

Run property-based suites individually with `npm run test:prop`.

### 4. Differential Tests (`*.spec.diff.ts`)

Differential suites compare production modules against independent reference oracles:

- `zip-reader.spec.diff.ts`: Byte-for-byte verification against Python stdlib `zipfile`.
- `http-client.spec.diff.ts`: Real loopback Node `http.Server` wire-level verification for payloads, `maxResponseBytes`, secret-free errors, and status mapping.
- `glob.spec.diff.ts`: Independent glob-to-RegExp oracle over randomized patterns.
- `tool-filter.spec.diff.ts`: Brute-force set-algebra oracle and Node `util.parseArgs` oracle.
- `azure-devops-url.spec.diff.ts`: Independent RFC-3986 Azure DevOps URL grammar oracle.
- `test-plans/helpers.spec.diff.ts`: Independent XML parser round-trip oracle and Gregorian Coordinated Universal Time (UTC) date oracle.
- `create-commit.spec.diff.ts`: Literal search-replace fast path versus `diff` unified-patch path equivalence.
- `tool-registry.spec.diff.ts`: All 106 registered Zod schemas versus emitted MCP `ListToolsResultSchema` Draft-07 JSON Schemas, `outputSchema`, and `ToolAnnotations`.
- `form-layout.spec.diff.ts`: Independent XML tokenizer oracle for `xmlForm` parsing plus AJV validation of every `work-items` tool `structuredContent` against its emitted JSON `outputSchema`.
- `api-version.spec.diff.ts`: Direct-HTTP `api-version` negotiators versus Microsoft `VsoClient.autoNegotiateApiVersion`.
- `openapi-contract.spec.diff.ts`: Offline M279 OpenAPI contract snapshot (`tests/fixtures/openapi-contracts/azure-devops-m279-contracts.json`) versus checked-in server profiles and live wire-level feature requests and responses.

Run differential suites individually with `npm run test:diff`.

### 5. V8 Code Coverage

Run offline unit, property, and differential tests with native Node V8 coverage thresholds (lines >=70%, branches >=50%, functions >=60%):

```bash
npm run test:coverage
```

### 6. On-Premises Compatibility Matrix (`tests/matrix/onprem-compat.spec.ts`)

Verifies URL routing, `VsoClient` and direct-HTTP `api-version` negotiation, and OData rules offline. Tests run against the declarative server profiles in `tests/fixtures/ado-server-profiles/` (Server 2019 Release to Manufacturing (RTM), 2020, 2022, and Services).

```bash
npm run test:matrix
```

### 7. Offline E2E Suite (`tests/e2e-suite/**/*.test.mjs`)

Drives the bundled `dist/bundle/index.cjs` CLI server over stdio and Streamable HTTP against a local mock Azure DevOps server. It covers four tiers (features, boundaries, feature-pair combinations, and end-to-end scenarios) and always requires `npm run build` first:

```bash
npm run build
npm run test:e2e:offline
```

### 8. Live Integration Tests (`*.spec.int.ts`)

Co-located integration suites run sequentially against a real Azure DevOps instance when credentials exist in `.env`. Node preloads `./tests/setup.ts` via `--import ./tests/setup.ts` to load `.env` automatically.

```bash
npm run test:int
```

### 9. Live Stdio E2E Tests (`src/server.spec.e2e.ts`)

Spawns the compiled MCP server over stdio and drives it through the official `@modelcontextprotocol/sdk` `Client` against a real Azure DevOps instance.

```bash
npm run build
npm run test:e2e
```

## Command and File Naming Matrix

| Pattern | Layer | Credentials Required | Command |
| --- | --- | --- | --- |
| `src/**/*.spec.unit.ts` | Unit | No | `npm run test:unit` (alias: `npm test`) |
| `src/**/*.spec.prop.ts` | Property-based (`fast-check`) | No | `npm run test:prop` (included in `test:unit`) |
| `src/**/*.spec.diff.ts` | Differential oracles | No | `npm run test:diff` (included in `test:unit`) |
| `src/**/*.spec.{unit,prop,diff}.ts` | Offline coverage | No | `npm run test:coverage` |
| `src/**/*.spec.{unit,prop,diff}.ts` | Offline watch mode | No | `npm run test:watch` |
| `tests/matrix/**/*.spec.ts` | On-premises compatibility matrix | No | `npm run test:matrix` |
| `tests/netem/**/*.spec.ts` | Linux `tc netem` network-impairment chaos | No | `npm run test:netem` (Linux `unshare -rn`) |
| `tests/e2e-suite/**/*.test.mjs` | Offline E2E harness | No | `npm run build && npm run test:e2e:offline` |
| `tests/docs/**/*.spec.ts` | Documentation integrity | No | `npm run docs:check` |
| `src/**/*.spec.int.ts` | Live integration | Yes (`.env`) | `npm run test:int` |
| `src/**/*.spec.e2e.ts` | Live stdio E2E | Yes (`.env`) | `npm run build && npm run test:e2e` |

## Local Test Environment Setup

Live integration and E2E suites read Azure DevOps credentials from `.env` at the repository root.

1. Copy `.env.example` to `.env`.
2. Add your organization URL, Personal Access Token (PAT), and default project:

```dotenv
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG>
AZURE_DEVOPS_AUTH_METHOD=pat
AZURE_DEVOPS_PAT=<YOUR_PAT>
AZURE_DEVOPS_DEFAULT_PROJECT=<YOUR_PROJECT>
```

3. Run `npm run test:int`, or run `npm run build` followed by `npm run test:e2e`, to confirm live connectivity.

When `AZURE_DEVOPS_PAT` is set in `.env`, `tests/setup.ts` sets `AZURE_DEVOPS_AUTH_METHOD=pat` automatically for live test runs.

## Test Structure and Import Conventions

Co-locate feature tests alongside their implementation files under `src/features/<toolset>/`, and keep server-level E2E tests in `src/server.spec.e2e.ts`:

```text
src/
  features/
    <toolset>/
      <tool-name>/
        feature.ts
        feature.spec.unit.ts
        feature.spec.int.ts
  server.ts
  server.spec.e2e.ts
```

Use explicit `.ts` relative imports across all source and test files. Do not use `@/` path aliases because Node 24 native TypeScript execution resolves standard relative paths directly:

```ts
import {
  getTestConnection,
  shouldSkipIntegrationTest,
} from '../../../shared/test/test-helpers.ts';
```

## VS Code Integration

The repository includes `.vscode/settings.json` with two test-friendly defaults:

- **Relative TypeScript imports**: `"typescript.preferences.importModuleSpecifier": "relative"` keeps auto-imports compatible with native Node 24 execution.
- **Test file nesting**: `explorer.fileNesting.patterns` nests `*.spec.unit.ts`, `*.spec.prop.ts`, `*.spec.diff.ts`, `*.spec.int.ts`, and `*.spec.e2e.ts` under each implementation file.

## Authoring Guidelines

1. Test observable behavior and invariants instead of mock call counts or formatting snapshots.
2. Add property-based or differential tests for parsers, validators, URL handlers, encoders, and filters.
3. Keep offline tests fast and hermetic by cleaning temporary directories in `finally` or `afterEach` blocks.
4. Co-locate unit, property, differential, and integration tests with the modules that they verify.
