# Technical Writing Standards for `mcp-server-azure-devops`

<!-- doc-meta: mode=reference, audience=CONTRIB, AGENT-REPO -->

These standards define the audience taxonomy, verified style authorities, 100 documentation rules, and 20-item evaluation rubric for the Model Context Protocol (MCP) server `mcp-server-azure-devops`. Contributors, maintainers, and AI coding agents MUST follow these standards when adding or updating repository documentation.

## Audiences and Routing

Every document in this repository serves one primary audience from the five groups below. When two audiences need different depth on the same topic, split the content into separate files and link between them.

| Audience Tag | Audience | Primary Goal | Required Diátaxis Modes | Canonical Entry Point | Fatal Failure Mode |
| --- | --- | --- | --- | --- | --- |
| `USER` | Local MCP client users (Cloud and On-Premises) | Run `npx -y @tiberriver256/mcp-server-azure-devops` over stdio, authenticate safely, scope tools, and confirm results in under 5 minutes. | Tutorial, How-To, Reference | [README.md](../../README.md) | Trying Cloud-only auth on Azure DevOps Server, leaving `AZURE_DEVOPS_API_VERSION` too high, or over-scoping a Personal Access Token (PAT). |
| `OPS` | Self-hosting platform and security operators | Deploy and harden Streamable HTTP, Docker, `--trusted-proxies`, `entra-obo`, `/healthz`, and `/webhooks/ado`. | How-To, Reference, Explanation | [docs/deployment/http-and-docker.md](../deployment/http-and-docker.md) and [docs/configuration.md](../configuration.md) | Missing `--trusted-proxies` Classless Inter-Domain Routing (CIDR) causing shared lockouts, exposing unauthenticated HTTP, or missing webhook secrets. |
| `CONTRIB` | TypeScript contributors and maintainers | Add tools with `defineTool`, follow Node 24 native TypeScript rules, run offline and live tests, and manage Continuous Integration (CI) or releases. | How-To, Explanation, Reference | [CONTRIBUTING.md](../../CONTRIBUTING.md) and [docs/testing/README.md](../testing/README.md) | Using removed `@/` aliases, writing `console.log` in `src/`, or breaking Server 2019/2020 API compatibility. |
| `AGENT-REPO` | Repository coding agents | Load exact build, test, lint, and on-premises REST API invariants with minimal token overhead. | Concise Reference and Pointer Index | [AGENTS.md](../../AGENTS.md) and [llms.txt](../../llms.txt) | Reading conflicting agent files, ingesting 100 KB logs, or guessing REST `api-version` values. |
| `AGENT-MCP` | Runtime MCP client agents | Select the right tool from `tools/list`, pass valid Zod arguments, respect `ToolAnnotations`, and recover from typed errors. | Concise Reference | Runtime `tools/list` metadata and [docs/tools/README.md](../tools/README.md) | Confusing sibling tools, passing wrong enum names, or misreading Spotlighting wrappers. |

## Verified Expert Advisory Panel

These rules synthesize primary international standards, engineering books, and official platform specifications.

| Domain | Authority or Expert | Primary Reference |
| --- | --- | --- |
| Controlled language | ASD STEMG | [ASD-STE100 Issue 9](https://www.asd-ste100.org) |
| Information architecture | Daniele Procida | [Diátaxis Framework](https://diataxis.fr/) |
| Global readability | John R. Kohl | [The Global English Style Guide](https://www.oreilly.com/library/view/the-global-english/9781599946573/) |
| Plain language | ISO | [ISO 24495-1:2023](https://www.iso.org/store.html) |
| Developer style | Google Developer Docs Team | [Google Developer Documentation Style Guide](https://developers.google.com/style) |
| Azure and Microsoft Entra ID terminology | Microsoft Writing Style Team | [Microsoft Writing Style Guide](https://learn.microsoft.com/en-us/style-guide/welcome/) |
| Requirement keywords | IETF | [RFC 2119](https://datatracker.ietf.org/doc/rfc2119/) |
| Docs-as-code workflow | Anne Gentle | [Docs Like Code](https://www.docslikecode.com/) |
| Engineering docs lifecycle | Jared Bhatti et al. | [Docs for Developers](https://docsfordevelopers.com/) |
| Self-contained topics | Mark Baker | [Every Page is Page One](https://xmlpress.net/publications/every-page-is-page-one/) |
| Web scannability | Janice Redish | [Letting Go of the Words](https://redish.net/) |
| API reference design | Tom Johnson | [Documenting APIs](https://idratherbewriting.com/learnapidoc/) |
| Open-source docs culture | Eric Holscher | [Write the Docs Guide](https://www.writethedocs.org/guide/) |
| CLI documentation | Aanand Prasad et al. | [Command Line Interface Guidelines](https://clig.dev/) |
| Operational runbooks | Google SRE | [Google SRE Books](https://sre.google/books/) |
| Secret hygiene | OWASP | [Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html) |
| MCP server contract | Model Context Protocol | [MCP Specification](https://modelcontextprotocol.io/specification) |
| Agent tool clarity | Anthropic Engineering | [Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents) |
| Agent discovery | AGENTS.md and Jeremy Howard | [AGENTS.md](https://agents.md/) and [llms.txt](https://llmstxt.org/) |
| Executable doc tests | Manny Silva | [Docs as Tests](https://www.docsastests.com) |

## Conflict Resolution Hierarchy

When two standards disagree, apply this precedence order from top to bottom:

1. ASD-STE100 Issue 9 and repository hard bans win on sentence length, active voice, and punctuation.
2. Global English wins on syntactic clarity, explicit articles, and relative pronouns.
3. Diátaxis wins on document boundaries and mode purity.
4. Google Developer Style wins on Markdown formatting, CLI syntax, and second-person `you` voice.
5. Microsoft Writing Style wins on official product nouns such as `Azure DevOps Services`, `Azure DevOps Server`, and `Microsoft Entra ID`.

Exact Azure DevOps UI labels, verbatim error messages, API field names, and code blocks are exempt from prose vocabulary rules. Format them in bold or code font.

## Enforcement Tiers

Each rule carries one primary enforcement tier:

- `CI-PARITY`: Enforced automatically by `npm run docs:check` against live `src/` exports and `package.json`.
- `CI-LINT`: Enforced automatically by `npm run docs:check` through deterministic Markdown and prose scans.
- `CI-LINK`: Enforced automatically by `npm run docs:check` through offline relative file and heading anchor resolution.
- `REVIEW-RUBRIC`: Verified by human reviewers and fresh-eyes AI reviewers using the 20-item rubric.

## Pillar 1: Language, ASD-STE100, and Markdown Structure (`LANG-01` to `LANG-25`)

Applies to all audiences across every managed Markdown file.

| ID | Level | Audience | Enforcement | Rule |
| --- | --- | --- | --- | --- |
| `LANG-01` | MUST | All | `CI-LINT` | Keep procedural steps at or under 20 words and write one action per sentence. |
| `LANG-02` | SHOULD | All | `CI-LINT` | Keep descriptive prose sentences at or under 25 words and carry one thought per sentence. |
| `LANG-03` | MUST | All | `REVIEW-RUBRIC` | Write in active voice unless the actor is unknown or irrelevant to the reader. |
| `LANG-04` | MUST | All | `REVIEW-RUBRIC` | Write procedural instructions in imperative mood and present tense. |
| `LANG-05` | MUST | All | `REVIEW-RUBRIC` | Address the reader as `you` in guides and tutorials. |
| `LANG-06` | MUST | All | `REVIEW-RUBRIC` | Place the condition or warning before the action it guards. |
| `LANG-07` | MUST | All | `REVIEW-RUBRIC` | State the common case first and list exceptions afterward. |
| `LANG-08` | MUST | All | `CI-LINT` | Do not use em dashes or spaced en dashes in prose sentences. |
| `LANG-09` | MUST | All | `CI-LINT` | Do not join prose clauses with semicolons. Use a period or an explicit connective such as `because`, `so`, or `which means`. |
| `LANG-10` | MUST | All | `REVIEW-RUBRIC` | Vary sentence lengths on purpose and avoid matching-length rhythmic clauses. |
| `LANG-11` | MUST | All | `CI-LINT` | Do not use dismissive or filler phrases such as `simply`, `easily`, `just`, `in order to`, `please note that`, or `it is important to note`. |
| `LANG-12` | MUST | All | `REVIEW-RUBRIC` | Do not use hyperbolic headlines, marketing claims, idioms, or Latin abbreviations such as `e.g.` or `i.e.` in new prose. |
| `LANG-13` | MUST | All | `CI-LINT` | Use approved canonical product names: `Azure DevOps Services` for cloud, `Azure DevOps Server` for on-premises, and `Microsoft Entra ID` instead of `Azure AD`. |
| `LANG-14` | MUST | All | `REVIEW-RUBRIC` | Use one term per concept across the repository and avoid synonym cycling. |
| `LANG-15` | MUST | All | `REVIEW-RUBRIC` | Keep explicit articles (`a`, `the`) and relative pronouns (`that`, `which`) so non-native readers and Large Language Models (LLMs) parse clauses one way. |
| `LANG-16` | MUST | All | `REVIEW-RUBRIC` | Break up noun stacks longer than three words into clear prepositional phrases. |
| `LANG-17` | MUST | All | `REVIEW-RUBRIC` | Expand acronyms on first use per page except universally known developer terms like `URL`, `HTTP`, `JSON`, and `CLI`. |
| `LANG-18` | MUST | All | `CI-LINT` | Record the Diátaxis mode and audience tags in a hidden HTML comment (`<!-- doc-meta: mode=..., audience=... -->`) and keep visible prose free of internal tags and meta-openers. |
| `LANG-19` | MUST | All | `CI-LINT` | Include exactly one `#` heading per file, never skip heading levels, and stop at `###` depth in managed docs. |
| `LANG-20` | MUST | All | `CI-LINT` | Tag every fenced code block with an explicit language identifier such as `bash`, `json`, `ts`, `dotenv`, or `text`. |
| `LANG-21` | MUST | All | `CI-LINK` | Use relative links for internal repository files instead of hardcoded GitHub `blob/main` URLs. |
| `LANG-22` | MUST | All | `CI-LINK` | Verify that every relative file path and `#heading-anchor` resolves on disk in offline checks. |
| `LANG-23` | MUST | All | `CI-LINT` | Write descriptive link text that names the target page and never use `click here` or bare `here`. |
| `LANG-24` | MUST | All | `CI-LINT` | Keep every managed user and tool reference file under 45,000 characters so MCP readers and coding agents avoid 50,000-character truncation. |
| `LANG-25` | MUST | All | `REVIEW-RUBRIC` | Format UI elements in bold, code identifiers in inline code, and multi-attribute comparisons in Markdown tables with no empty cells. |

## Pillar 2: Onboarding, Configuration, and Self-Hosting Operations (`USER-01` to `USER-25`)

Applies to `USER` and `OPS` documentation including [README.md](../../README.md), [.env.example](../../.env.example), [docs/authentication.md](../authentication.md), [docs/configuration.md](../configuration.md), [docs/deployment/http-and-docker.md](../deployment/http-and-docker.md), and `docs/examples/`.

| ID | Level | Audience | Enforcement | Rule |
| --- | --- | --- | --- | --- |
| `USER-01` | MUST | `USER`, `OPS` | `REVIEW-RUBRIC` | State on page one how this community server relates to Microsoft's official Azure DevOps MCP server and emphasize on-premises support. |
| `USER-02` | MUST | `USER` | `CI-LINT` | Keep [README.md](../../README.md) concise (at or under 50 visible lines) and link out to deep guides. |
| `USER-03` | MUST | `USER`, `OPS`, `CONTRIB`, `AGENT-REPO` | `REVIEW-RUBRIC` | Route all five audiences from [README.md](../../README.md) to their canonical entry point in one click using plain role names. |
| `USER-04` | MUST | `USER` | `CI-PARITY` | State the exact Node.js runtime requirement from `package.json` (`>=24.0.0`) and exact npm package name (`@tiberriver256/mcp-server-azure-devops`). |
| `USER-05` | MUST | `USER` | `REVIEW-RUBRIC` | Separate Azure DevOps Services and Azure DevOps Server quickstart instructions at step one in [docs/quickstart.md](../quickstart.md). |
| `USER-06` | MUST | `USER` | `REVIEW-RUBRIC` | Provide copy-pasteable MCP client JSON snippets for Claude Desktop, Cursor, and VS Code in [docs/quickstart.md](../quickstart.md) using `npx -y @tiberriver256/mcp-server-azure-devops`. |
| `USER-07` | MUST | `USER` | `REVIEW-RUBRIC` | End every quickstart and authentication guide with one concrete verification step and its expected success signal. |
| `USER-08` | MUST | `USER`, `OPS` | `REVIEW-RUBRIC` | Document tool filtering evaluation order (`toolsets`, then `enabled-tools`, then `disabled-tools`, then `read-only`) and list all named presets accurately. |
| `USER-09` | MUST | `USER`, `OPS` | `REVIEW-RUBRIC` | State explicitly that `--read-only` blocks `get_work_item_attachment` because that tool writes to local disk. |
| `USER-10` | MUST | `USER`, `OPS` | `CI-PARITY` | Document 100% of runtime environment variables parsed in `src/` in [docs/configuration.md](../configuration.md) with type, default, and required condition. |
| `USER-11` | MUST | `USER`, `OPS` | `CI-PARITY` | Document 100% of CLI flags parsed in `src/shared/config/` in [docs/configuration.md](../configuration.md) and match the runtime unknown-flag error string. |
| `USER-12` | MUST | `USER`, `OPS` | `REVIEW-RUBRIC` | State configuration precedence explicitly: CLI flags override environment variables, which override `.env`, which override code defaults. |
| `USER-13` | MUST | `USER`, `OPS` | `CI-PARITY` | List all four supported authentication methods (`pat`, `azure-identity`, `azure-cli`, `entra-obo`) consistently across [README.md](../../README.md), [docs/authentication.md](../authentication.md), and [.env.example](../../.env.example). |
| `USER-14` | MUST | `USER` | `CI-PARITY` | Include a clear visual divider between required settings and optional defaults in [.env.example](../../.env.example). |
| `USER-15` | MUST | `USER`, `OPS` | `REVIEW-RUBRIC` | Consolidate Azure Identity documentation into [docs/authentication.md](../authentication.md) so no duplicate authentication guide exists. |
| `USER-16` | MUST | `USER`, `OPS` | `REVIEW-RUBRIC` | Document Azure DevOps Server collection URL formats (`https://server:8080/tfs/DefaultCollection` and non-`/tfs` URLs) and the `AZURE_DEVOPS_API_VERSION` matrix for Server 2019, 2020, and 2022. |
| `USER-17` | MUST | `OPS` | `REVIEW-RUBRIC` | Maintain Streamable HTTP, Docker, reverse-proxy, and webhook deployment steps in [docs/deployment/http-and-docker.md](../deployment/http-and-docker.md), separate from local stdio onboarding. |
| `USER-18` | MUST | `OPS` | `REVIEW-RUBRIC` | Document all HTTP endpoints (`/mcp`, `/healthz`, `/readyz`, `/webhooks/ado`), auth headers, body caps, and per-IP rate limits accurately against `src/transport/http.ts`. |
| `USER-19` | MUST | `OPS` | `REVIEW-RUBRIC` | Document fail-closed security invariants: loopback bind default (`127.0.0.1`), Spotlighting ON by default, non-loopback auth gate, HTTP locked-out attachment tools, and `entra-obo` stateless mode with disabled events. |
| `USER-20` | MUST | `OPS` | `REVIEW-RUBRIC` | Explain `--trusted-proxies` IP and CIDR allowlists and warn that omitting proxy IPs causes shared auth-failure lockouts behind ingress. |
| `USER-21` | MUST | `OPS` | `REVIEW-RUBRIC` | Document all three webhook authentication headers (`X-ADO-Webhook-Secret`, `Authorization: Basic`, `X-Webhook-Signature-256`) and note that `/webhooks/ado` returns HTTP 404 unless `--webhook-secret` is set. |
| `USER-22` | MUST | `USER`, `OPS` | `CI-LINT` | Use explicit placeholders such as `<YOUR_PAT>` and `<TENANT_GUID>` in examples and never include realistic fake tokens or legacy `docs.microsoft.com` URLs. |
| `USER-23` | MUST | `USER`, `OPS` | `REVIEW-RUBRIC` | Keep all example files in `docs/examples/` consistent with current transports and auth methods, including `entra-obo`. |
| `USER-24` | MUST | `USER`, `OPS` | `REVIEW-RUBRIC` | Structure every troubleshooting item with four parts: symptom with exact error or HTTP status, root cause, verification command, and fix. |
| `USER-25` | MUST | `USER`, `OPS` | `REVIEW-RUBRIC` | Keep shell commands copy-pasteable with no `[OPTIONAL]` syntax inside runnable blocks, and put command output in a separate fenced block. |

## Pillar 3: Tool Reference, Resources, and Runtime Agent Clarity (`TOOL-01` to `TOOL-25`)

Applies to `USER` and `AGENT-MCP` documentation across `docs/tools/*.md` and runtime `defineTool()` metadata.

| ID | Level | Audience | Enforcement | Rule |
| --- | --- | --- | --- | --- |
| `TOOL-01` | MUST | `USER`, `AGENT-MCP` | `CI-PARITY` | Link every tool in `getRegisteredToolRegistry()` from [docs/tools/README.md](../tools/README.md) with its exact `read-only` or `write` classification. |
| `TOOL-02` | MUST | `USER`, `AGENT-MCP` | `CI-PARITY` | Provide a dedicated `### \`<tool_name>\`` section in the matching `docs/tools/<toolset>.md` file for 100% of registered tools. |
| `TOOL-03` | MUST | `USER`, `AGENT-MCP` | `CI-PARITY` | Maintain a detail reference file for every registered toolset, including `work.md`, `analytics.md`, and `events.md`. |
| `TOOL-04` | MUST | `USER`, `AGENT-MCP` | `CI-PARITY` | Keep total tool counts and toolset counts in prose synchronized with `getRegisteredToolRegistry()`. |
| `TOOL-05` | MUST | `USER`, `AGENT-MCP` | `CI-PARITY` | Document every top-level Zod schema parameter of each tool inside that tool's reference section. |
| `TOOL-06` | MUST | `USER`, `AGENT-MCP` | `CI-PARITY` | Match documented enum values (such as `get_analytics_metrics` presets) exactly to the Zod schemas in `src/features/`. |
| `TOOL-07` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Match `Required` column values (`Yes`, `No`, or `Conditional` with an explicit note) to the actual Zod schema and runtime defaults. |
| `TOOL-08` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | State the MCP `ToolAnnotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) or equivalent access badge for each tool. |
| `TOOL-09` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | State Azure DevOps Services versus Azure DevOps Server compatibility badges on tools with cloud-only or API-version restrictions. |
| `TOOL-10` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Document HTTP lockout and `--read-only` exclusion directly inside `create_work_item_attachment` and `get_work_item_attachment` sections. |
| `TOOL-11` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Follow a consistent five-part tool layout: summary, parameters table, response shape, error cases, and minimal JSON example. |
| `TOOL-12` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Show real MCP JSON argument objects in tool usage examples instead of fictional JavaScript Software Development Kit (SDK) wrappers. |
| `TOOL-13` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Do not duplicate the full 105-tool list inside [README.md](../../README.md). Summarize the 13 toolsets and link to [docs/tools/README.md](../tools/README.md). |
| `TOOL-14` | MUST | `USER`, `AGENT-MCP` | `CI-PARITY` | Document 100% of `ADO_RESOURCE_TEMPLATES` (all 5 repository content templates, the work item type template, and all 4 event feed templates) in [docs/tools/resources.md](../tools/resources.md). |
| `TOOL-15` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Document `resources/subscribe`, `resources/unsubscribe`, and SEP-3415 `events/list`, `events/poll`, and `events/stream` methods in [docs/tools/resources.md](../tools/resources.md) and [docs/tools/events.md](../tools/events.md). |
| `TOOL-16` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Document the seven Open Data Protocol (OData) `[BLOCKED]` security guardrails and pagination behavior in [docs/tools/analytics.md](../tools/analytics.md). |
| `TOOL-17` | MUST | `AGENT-MCP` | `CI-PARITY` | Ensure every `defineTool()` registration provides a non-empty description and explicit `annotations` object. |
| `TOOL-18` | SHOULD | `AGENT-MCP` | `REVIEW-RUBRIC` | Start each `defineTool()` description with a concrete active verb and disambiguate sibling tools such as `get_project` versus `get_project_details`. |
| `TOOL-19` | SHOULD | `AGENT-MCP` | `REVIEW-RUBRIC` | Include format constraints (Universally Unique Identifier (UUID) versus name, ISO-8601 date, enum options) in Zod `.describe()` strings so runtime agents succeed on the first call. |
| `TOOL-20` | MUST | `AGENT-MCP` | `REVIEW-RUBRIC` | Document Spotlighting untrusted-data wrapper delimiters so agents and operators recognize wrapped tool output. |
| `TOOL-21` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Document mutually exclusive parameter groups (such as `runId` versus `buildNumber` or `pipelineId` versus `pipelineName`) clearly in both tables and notes. |
| `TOOL-22` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Keep toolset reference files concise by avoiding repeated boilerplate JSON responses that push a file past 45,000 characters. |
| `TOOL-23` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Ensure nested object parameters (such as `filters` in search tools) include a parent parameter row before listing subfields. |
| `TOOL-24` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Document pagination parameters (`top`, `skip`, `continuationToken`) and default limits consistently across list tools. |
| `TOOL-25` | MUST | `USER`, `AGENT-MCP` | `REVIEW-RUBRIC` | Keep [docs/tools/core-navigation.md](../tools/core-navigation.md) synchronized with actual parameter schemas and realistic multi-tool workflows. |

## Pillar 4: Contributor Workflows, Agent Hygiene, and Docs-CI Governance (`DEV-01` to `DEV-25`)

Applies to `CONTRIB` and `AGENT-REPO` documentation including [CONTRIBUTING.md](../../CONTRIBUTING.md), [AGENTS.md](../../AGENTS.md), [llms.txt](../../llms.txt), `.github/copilot-instructions.md`, [ROADMAP.md](../../ROADMAP.md), [docs/testing/README.md](../testing/README.md), [docs/ci-setup.md](../ci-setup.md), and [docs/release-troubleshooting.md](../release-troubleshooting.md).

| ID | Level | Audience | Enforcement | Rule |
| --- | --- | --- | --- | --- |
| `DEV-01` | MUST | `CONTRIB`, `AGENT-REPO` | `CI-PARITY` | Verify that every `npm run <script>` command cited in managed documentation exists in `package.json`. |
| `DEV-02` | MUST | `CONTRIB`, `AGENT-REPO` | `CI-LINK` | Verify that every repository file or directory path linked in contributor and agent docs exists on disk. |
| `DEV-03` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Keep the `src/` directory tree in [CONTRIBUTING.md](../../CONTRIBUTING.md) synchronized with all 13 feature folders, `src/transport/`, `src/shared/events/`, and `src/shared/security/`. |
| `DEV-04` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Document current TypeScript 7 and Node 24 constraints (`erasableSyntaxOnly`, explicit `.ts` relative imports, zero `@/` path aliases, `no-console` on `src/`). |
| `DEV-05` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Consolidate testing documentation into [docs/testing/README.md](../testing/README.md) and delete stale duplicate setup guides. |
| `DEV-06` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Document all offline and live test layers (`test:unit`, `test:coverage`, `test:matrix`, `test:e2e:offline`, `test:int`, `test:e2e`, `typecheck`, `docs:check`) accurately in [docs/testing/README.md](../testing/README.md) and [CONTRIBUTING.md](../../CONTRIBUTING.md). |
| `DEV-07` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Keep schema and test-layer counts in [docs/testing/README.md](../testing/README.md) accurate against the live tool registry. |
| `DEV-08` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Keep [docs/ci-setup.md](../ci-setup.md) synchronized with `.github/workflows/main.yml`, including `external-pr-check`, `eShopOnWeb`, PAT scopes, and the `docs` CI job. |
| `DEV-09` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Keep [docs/release-troubleshooting.md](../release-troubleshooting.md) synchronized with `.github/workflows/release-please.yml` tag format and recovery inputs. |
| `DEV-10` | MUST | `CONTRIB`, `USER` | `REVIEW-RUBRIC` | Keep [ROADMAP.md](../../ROADMAP.md) free of shipped features listed as unchecked near-term items. |
| `DEV-11` | MUST | `CONTRIB`, `AGENT-REPO` | `REVIEW-RUBRIC` | Keep `LEDGER.md` clearly scoped as an internal historical engineering log and never route end users to it. |
| `DEV-12` | MUST | `AGENT-REPO` | `REVIEW-RUBRIC` | Make [AGENTS.md](../../AGENTS.md) the single canonical entry point for repository coding agents, staying concise and pointer-driven. |
| `DEV-13` | MUST | `AGENT-REPO` | `CI-PARITY` | Deduplicate `.github/copilot-instructions.md` against [CONTRIBUTING.md](../../CONTRIBUTING.md) while preserving the `\| skill-creator \|` table syntax required by `.github/workflows/update-skills.yml`. |
| `DEV-14` | MUST | `AGENT-REPO`, `AGENT-MCP` | `CI-LINK` | Maintain a root [llms.txt](../../llms.txt) index following `llmstxt.org` with one-sentence descriptions linking to every canonical doc area. |
| `DEV-15` | MUST | `AGENT-REPO` | `REVIEW-RUBRIC` | Never instruct coding agents to bulk-read large historical logs over 40 KB such as `LEDGER.md` or `CHANGELOG.md`. |
| `DEV-16` | MUST | `CONTRIB`, `AGENT-REPO` | `CI-LINK` | Ensure every `.md` file under `docs/` is reachable from [README.md](../../README.md), [docs/tools/README.md](../tools/README.md), [AGENTS.md](../../AGENTS.md), or [llms.txt](../../llms.txt) with zero orphan docs. |
| `DEV-17` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Require a `.github/pull_request_template.md` checklist that asks pull request authors to verify tool docs, configuration docs, and `.env.example` parity. |
| `DEV-18` | MUST | `CONTRIB` | `CI-PARITY` | Run `npm run docs:check` in `.github/workflows/main.yml` on every pull request, including documentation-only pull requests. |
| `DEV-19` | MUST | `CONTRIB` | `CI-PARITY` | Gate the final `build` job in `.github/workflows/main.yml` on `docs` job success so doc regressions cannot merge silently. |
| `DEV-20` | MUST | `CONTRIB` | `CI-PARITY` | Wire documentation checks into `lint-staged` for staged Markdown, `llms.txt`, and `.env.example` edits without requiring non-Node binaries locally. |
| `DEV-21` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Keep documentation checks zero-dependency using Node 24 built-ins so contributors and CI runners install no extra packages. |
| `DEV-22` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Keep automated link checks offline during pull request CI so external rate limits never cause flaky builds. |
| `DEV-23` | MUST | `CONTRIB`, `AGENT-REPO` | `REVIEW-RUBRIC` | Update documentation in the same pull request whenever code adds or modifies a tool, parameter, CLI flag, environment variable, or resource URI. |
| `DEV-24` | MUST | `CONTRIB` | `REVIEW-RUBRIC` | Follow Conventional Commits (`docs:`, `feat:`, `fix:`, `chore:`) as enforced by `commitlint.config.js`. |
| `DEV-25` | MUST | `CONTRIB`, `AGENT-REPO` | `REVIEW-RUBRIC` | Keep [docs/important-knowledge/azure-devops-rest-api-research.md](../important-knowledge/azure-devops-rest-api-research.md) synchronized with `tests/fixtures/ado-server-profiles/*.json`. |

## 20-Item Evaluation Rubric and 3-Reviewer Protocol

### Scoring Scale and Hard-Fail Veto Gates

Three independent fresh-eyes reviewers grade every item from 0 to 10 against the live repository and `npm run docs:check` output:

- `10`: Zero defects found, verified directly against `src/` and automated checks.
- `8`: One or two minor polish nits with zero factual errors or broken flows.
- `6`: Functional but incomplete coverage or mild audience mixing.
- `3`: Major gaps, stale claims, or misleading steps.
- `0`: Missing, contradictory, or unverified.

Overall score equals the arithmetic mean of the 20 item scores. Hard-fail veto gates block a passing score when any code-to-doc contradiction exists (Items 6 through 10 below 10). Veto gates also trigger if any unsafe credential or security default exists (Item 16 below 10). Failing or bypassed docs CI checks also trigger a veto (Item 20 below 10).

### Reviewer Personas

1. **Reviewer 1 (MCP End User)**: Evaluates Cloud and Azure DevOps Server onboarding, client configurations, tool filtering, and tool reference usability.
2. **Reviewer 2 (Platform and Security Operator)**: Evaluates Streamable HTTP, Docker, `--trusted-proxies`, `entra-obo`, webhooks, secrets hygiene, and configuration parity.
3. **Reviewer 3 (Contributor and AI Agent Auditor)**: Evaluates `CONTRIBUTING.md`, testing/CI/release docs, `AGENTS.md`, `llms.txt`, code parity, ASD-STE100 compliance, and automated CI checks.

### The 20 Rubric Items

| # | Category | Criterion | Verification Target |
| --- | --- | --- | --- |
| 1 | Information Architecture (IA) and Audience | Clear audience routing | All 5 audiences reach their entry doc in 1 click from [README.md](../../README.md). |
| 2 | IA and Audience | Diátaxis mode purity | Core docs separate tutorials, how-tos, reference, and explanation cleanly. |
| 3 | IA and Audience | Single source of truth | The repository deletes duplicate guides (`azure-identity-authentication.md`, `testing/setup.md`, and the full README tool list). |
| 4 | IA and Audience | Concise README focus | [README.md](../../README.md) stays at or under 50 rendered visible lines (175 raw lines) with clear cloud versus on-premises positioning and progressive-disclosure quickstarts. |
| 5 | IA and Audience | Zero orphan docs | An index, `AGENTS.md`, or `llms.txt` links every `.md` file under `docs/`. |
| 6 | Accuracy and Parity | 100% tool and schema parity | All 105 tools have detail pages matching live Zod parameters, enums, and annotations. |
| 7 | Accuracy and Parity | 100% environment variable and CLI flag parity | All 35 runtime environment variables, 3 Azure Identity environment variables, and 22 CLI flags match `src/` in [docs/configuration.md](../configuration.md). |
| 8 | Accuracy and Parity | 100% resource URI and events parity | All 10 `ado://` templates and SEP-3415 `events/*` handlers match `src/server.ts`. |
| 9 | Accuracy and Parity | Cloud versus on-premises compatibility accuracy | Product badges and `AZURE_DEVOPS_API_VERSION` guidance match server profiles and REST research. |
| 10 | Accuracy and Parity | Contributor, script, and roadmap accuracy | Every `npm run` command, directory tree, TypeScript rule, test count, and roadmap item matches code. |
| 11 | Prose and Clarity | ASD-STE100 and Global English compliance | Active voice, imperative steps, short sentences, zero em dashes, zero semicolon parataxis, zero filler words. |
| 12 | Prose and Clarity | Consistent domain terminology | Uniform use of `Azure DevOps Services`, `Azure DevOps Server`, `Microsoft Entra ID`, `toolset`, and `Spotlighting`. |
| 13 | Prose and Clarity | Verified copy-pasteable examples | All JSON snippets, shell commands, `.env` files, and MCP tool payloads parse cleanly and match real schemas. |
| 14 | Prose and Clarity | Markdown hygiene and relative links | One H1, max H3 depth, fenced languages, descriptive link text, relative internal links, and valid anchors. |
| 15 | Prose and Clarity | Actionable troubleshooting structure | Troubleshooting entries state symptom, cause, verification command, and fix. |
| 16 | Security, Ops, and Agents | Security and secrets discipline | Obvious placeholders, least-privilege scopes, Spotlighting docs, and accurate fail-closed defaults. |
| 17 | Security, Ops, and Agents | Production HTTP, Docker, and On-Behalf-Of (OBO) runbook | Complete operator deployment guide covering Docker, Transport Layer Security (TLS) and proxy CIDRs, `entra-obo`, probes, and webhooks. |
| 18 | Security, Ops, and Agents | Coding-agent ergonomics | Concise canonical [AGENTS.md](../../AGENTS.md), deduplicated Copilot instructions, and root [llms.txt](../../llms.txt). |
| 19 | Security, Ops, and Agents | Runtime MCP agent clarity | Clear tool descriptions, parameter formats, sibling tool boundaries, and concise file sizes under 45,000 characters. |
| 20 | Security, Ops, and Agents | Automated CI enforcement | Fast `npm run docs:check` runs on every pull request in `.github/workflows/main.yml` and `lint-staged` with zero flakes. |
