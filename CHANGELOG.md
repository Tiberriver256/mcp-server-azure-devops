# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

## [0.2.17](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.16...mcp-server-azure-devops-v0.2.17) (2027-01-02)


### Bug Fixes

* **ts:** enable @tsconfig/strictest and harden undefined guards across src ([#611](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/611)) ([ed8ea69](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/ed8ea69d5a0273577498c94375b0609348011d50))

## [0.2.16](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.15...mcp-server-azure-devops-v0.2.16) (2027-01-01)


### Features

* add includeDiffs option to list_commits and add search_commits tool ([#604](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/604)) ([3b0eb6c](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/3b0eb6cb451954733c2b0de51426aa0386e7bc9d))


### Bug Fixes

* close SDK 404-null and Git non-blob wire fidelity gaps across tools ([#602](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/602)) ([349cf48](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/349cf48c2ecbe793b469d28a2e371431f1a852d1))

## [0.2.15](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.14...mcp-server-azure-devops-v0.2.15) (2026-12-31)


### Performance Improvements

* fix 20 perf-lab 0.69 findings across streams, caches, and loops ([#599](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/599)) ([742f844](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/742f8446f357b87bdde75e3781db7ded39112fbf))

## [0.2.14](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.13...mcp-server-azure-devops-v0.2.14) (2026-12-31)


### Performance Improvements

* add build-time tool manifest and zero-SDK stdio fast path ([#598](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/598)) ([832aa88](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/832aa882e6306eb4ab362269550cbcd933a1d9f6))
* scope Azure Identity chain and bundle CLI entrypoint with rolldown ([#596](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/596)) ([0de9c7f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/0de9c7f2c8189b764680fd9625da44bbc1d8ec2d))

## [0.2.13](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.12...mcp-server-azure-devops-v0.2.13) (2026-12-31)


### Performance Improvements

* eliminate three serial I/O waterfalls and wire PR changes abort ([#593](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/593)) ([1096dbe](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/1096dbe8ce0d432ff01102501f869ce5834f75b3))
* fix 29 findings surfaced by perf-lab dogfooding audit ([#595](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/595)) ([fa4057b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/fa4057b409f365bfcd587e96e846b778436d6168))

## [0.2.12](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.11...mcp-server-azure-devops-v0.2.12) (2026-12-27)


### Performance Improvements

* defer tool handler imports and EventEngine until first invocation ([#591](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/591)) ([1b7835b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/1b7835b8d066e3fb2dcba1266fee7d30f9677116))
* roll up 13 vetted Stitch performance and caching PRs ([#589](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/589)) ([37c9b81](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/37c9b81eb3278f095c6195acc11f08766928b62a))

## [0.2.11](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.10...mcp-server-azure-devops-v0.2.11) (2026-12-26)


### Features

* **tools:** roll up 9 Stitch perf and wiki pagination PRs ([#546](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/546)) ([9158314](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/9158314411eb55eec21b551b06e20b683d43053c))


### Performance Improvements

* **session:** roll up 7 Stitch session, HTTP, and caching PRs ([#544](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/544)) ([b3da5bd](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/b3da5bda57322f00d9b16fa5d0a8ae82b0ab4ce6))

## [0.2.10](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.9...mcp-server-azure-devops-v0.2.10) (2026-12-19)


### Bug Fixes

* **deps:** update semver to 7.8.6 and roll up verified dev dependencies ([#507](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/507)) ([b780578](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/b7805782e6f29ba8712f1057163f26731869cdff))

## [0.2.9](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.8...mcp-server-azure-devops-v0.2.9) (2026-12-14)


### Bug Fixes

* **repositories:** normalize the get_repository_tree path before scoping the listing ([#497](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/497)) ([43379ee](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/43379ee2f8f9225dbcc157deea5943893226bf25))

## [0.2.8](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.7...mcp-server-azure-devops-v0.2.8) (2026-12-13)


### Features

* **mcp:** add outputSchema, structuredContent, and form-aware work item field projection ([#476](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/476)) ([f27b52c](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/f27b52c0695f09fa43afcf097dc68aafa435ef66))
* **mcp:** add server metadata, tool titles, resource links, RFC 9728 OAuth metadata, MCP logging, and progress/cancellation ([#473](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/473)) ([aee2c26](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/aee2c26198a1605cc058926cb38260b0fea9bc30))
* **mcp:** add workflow prompts, argument completions, and roots/list workspace hints ([#478](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/478)) ([342b531](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/342b531cec4b34f7061ee07279a373cc73dee081))
* **mcp:** roll out outputSchema to all 105 tools, add MCP Tasks, and fix Node 26 glob flake ([#488](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/488)) ([91f369b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/91f369b04efc1fdb3642a4105d24666338231997))
* **tools:** add 7 PR, pipeline, and test case parity tools ([#486](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/486)) ([06195d8](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/06195d84afa86f73dad1088d771714b1e2486e2a))
* **tools:** add five user-centric daily-driver my-* tools ([#480](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/480)) ([90bd21c](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/90bd21c186c7721f1f6ee32b31565294ea15d8b4))
* **work-items:** add batch, comment update, artifact lookup, PR link, saved query tools ([#484](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/484)) ([7ad2033](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/7ad20330eda9ecbb6e0c37d5fa93433c78558836))
* **work-items:** synthesize dynamic process-aware outputSchema in tools/list ([#492](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/492)) ([edb2aef](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/edb2aef9a39b7ec4f6b4da0364d94445341ed79a))
* **work:** add backlog, team capacity, and iteration tools ([#482](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/482)) ([2869ca8](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/2869ca88b2b25e79371aba2fd88b938ba687e1da))


### Bug Fixes

* allow null dynamic work-item fields and guard resource link derivation ([#496](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/496)) ([d099ad2](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/d099ad246ee15f98f9d85c0883cc2e82861b64c6))
* resolve 12 release 0.2.8 bugs across tasks, schemas, xml, dates, and fan-out ([#493](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/493)) ([617dfd5](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/617dfd592737a1ba540ea462863304cbf79fc709))
* resolve 3 round-3 release 0.2.8 outputSchema bugs and nullable sweep ([#495](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/495)) ([716cb24](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/716cb24afc8203a20baac19620a3dffaef1a45b1))
* resolve 6 round-2 release 0.2.8 bugs across schemas, races, redaction, and null guards ([#494](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/494)) ([3795901](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/3795901f27794a14e9a3e364438f88f43a6fbfc6))


### Performance Improvements

* **mcp:** two rounds of CPU, heap, startup, and dispatch optimization ([#490](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/490)) ([6b155cb](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6b155cb5a1b9b679a005c32fc452875903a0fde1))

## [0.2.7](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.6...mcp-server-azure-devops-v0.2.7) (2026-12-12)


### Bug Fixes

* **work-items:** return the work items of a link query in list_work_items ([#469](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/469)) ([b60fdc1](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/b60fdc189610d4b7d25f84b378193c769cd9be44))

## [0.2.6](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.5...mcp-server-azure-devops-v0.2.6) (2026-12-09)


### Bug Fixes

* **cli:** align PAT scopes with audited REST endpoints across all 13 toolsets ([#462](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/462)) ([656c7e3](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/656c7e3c9c0798d4bfedb7272f70e8a179f508bc))

## [0.2.5](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.4...mcp-server-azure-devops-v0.2.5) (2026-12-08)


### Features

* **cli:** add tailored PAT scope guidance to init and expand doctor checks ([#460](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/460)) ([16afeb3](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/16afeb3f6c8fb3ed532e2f35c45b8940c56ebffe))

## [0.2.4](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.3...mcp-server-azure-devops-v0.2.4) (2026-12-06)


### Performance Improvements

* accelerate test suites, CLI startup, bundle size, and hot paths ([#456](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/456)) ([0daec89](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/0daec89c11b337c70901132ae5c1292f5f86f95c))

## [0.2.3](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.2...mcp-server-azure-devops-v0.2.3) (2026-12-06)


### Bug Fixes

* **analytics:** harden EDMX quoted tags, OData batch boundaries, and quote balance ([#447](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/447)) ([09e73c9](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/09e73c953c678c347cdbe35c5bc5fee767314528))
* **http:** harden mid-body timeouts, truncated JSON, and slowloris drain with netem suite ([#448](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/448)) ([62c7372](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/62c7372c8617d00293e19a82791d90fb243f05c2))
* **http:** harden Retry-After bounds, polling abort/hydration, wiki ETags, and session delete race ([#454](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/454)) ([0aba1c9](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/0aba1c989596956ba1b2c5f0e1710a981cf3858d))
* **openapi:** align test plans, identity, work items, search, repos, and pipelines with M279 ([#452](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/452)) ([b82680b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/b82680bac036d83142890b16347a69379fcedd83))
* **pipelines:** align timeline, runs, and api-version negotiation with M279 OpenAPI ([#445](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/445)) ([90634f7](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/90634f7a143422187f5f8ff9b35e4afee8144924))
* **pull-requests:** align pull request and project calls with M279 OpenAPI contracts ([#451](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/451)) ([d236315](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/d23631531b7ea60eae56e064109c9bab1bbca0a8))
* **repositories:** allow empty string replace in create_commit schema ([#443](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/443)) ([aee4afa](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/aee4afacf0b10c5a3db998c31775d8b219022967))
* **repositories:** prevent headerless patch file deletion and compose multi-edits in create_commit ([#449](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/449)) ([49015c1](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/49015c1f4896ffa09961e8807c55fdee2fb429b6))
* **shared:** harden auth, events, URIs, and utils against Hegel Round 2 counterexamples ([#453](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/453)) ([beff0ae](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/beff0ae2121f1628caa55b77e0999ca3cb81d127))
* **transport:** harden rate-limiter LRU, loopback host, proxy port, and event store ([#446](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/446)) ([fcef505](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/fcef505c3d8bf163c067e9c38451fd203bb3a5f0))

## [0.2.2](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.1...mcp-server-azure-devops-v0.2.2) (2026-12-05)


### Features

* **cli:** add init and doctor setup wizard, --config loading, and concise README ([#441](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/441)) ([b941a8b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/b941a8b4230422f725c03b1571f1afa60215fbfe))

## [0.2.1](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.2.0...mcp-server-azure-devops-v0.2.1) (2026-12-04)


### Features

* **auth:** entra-obo per-user authentication for the HTTP transport ([#429](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/429)) ([8849857](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/8849857b42bb44d3d25b31472d6fdc2bddd875fd))


### Bug Fixes

* **ci:** run offline CI on fork PRs and patch cross-spawn ([#430](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/430)) ([77cc8cb](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/77cc8cb890f72ad7c8803c277a98f4d9a75468d4))
* **ci:** use validated RELEASE_PAT in Release Please so release PRs run CI ([#433](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/433)) ([a3bd970](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/a3bd9700c98b1351ad65b82aa746202106a79183))
* **http:** accept CIDR ranges in trusted proxies ([#428](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/428)) ([72e448c](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/72e448cd31672157c843985521bf8f6b3728077e))

## [0.2.0](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.56...mcp-server-azure-devops-v0.2.0) (2026-11-25)


### ⚠ BREAKING CHANGES

* Minimum Node.js runtime raised to >=24.0.0 (Node 24 LTS & Node 26 LTS).

### Features

* v0.2.0 — Node 24/26 native runtime, Spotlighting, ToolAnnotations, Tier 2 tools, OData Analytics, Streamable HTTP & MCP Events ([#424](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/424)) ([5739eeb](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/5739eeb1cadbf6ba25f54517782f1b75acbacb3e))

## [0.1.56](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.55...mcp-server-azure-devops-v0.1.56) (2026-11-22)


### Features

* **pipelines:** reference pipelines and runs by name and build number ([#422](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/422)) ([907f6e5](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/907f6e5d18317c7362e2f02a592477b6143b62fb)), closes [#398](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/398)


### Bug Fixes

* **lint:** enable all remaining Cloudflare TypeScript safety rules ([#420](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/420)) ([30d60fc](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/30d60fc323adbe2fc0cd6eaaeae19d60cd20d946))

## [0.1.55](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.54...mcp-server-azure-devops-v0.1.55) (2026-11-22)


### Features

* add toolset filtering, tool allow/deny lists, and read-only mode ([#417](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/417)) ([4047ca3](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/4047ca30fa6b1b9c74ca5eff196e302e28c3a053))
* **pull-requests:** add merge_pull_request tool ([#416](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/416)) ([50b2487](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/50b2487448dc06788bb8c9f9570c42c3ef08d664))
* **test-plans:** add Test Plans, Test Suites, and Test Case authoring tools ([#418](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/418)) ([22e0c1f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/22e0c1f2b09995f55bb9e3eb66b00af200b20dbd))
* **work-items:** add optional descriptionFormat markdown support ([#414](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/414)) ([d66195e](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/d66195e1610835c3e8048bf4324e8ece687ba222))


### Bug Fixes

* address PR [#414](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/414) review feedback and fix E2E auth warning check ([#415](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/415)) ([cd87616](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/cd87616859b2b9ed865c3f31a17da012022182a4))
* **organizations:** redact auth headers in errors and warn on single-org PAT in int test ([#413](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/413)) ([5205213](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/52052132cbfae3716ba8a32d3cab715a976a4743))
* serialize CI integration runs and format org auth errors ([#412](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/412)) ([0b740c3](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/0b740c3575fa5e6c17d173ff55460242cc15611f))
* **wiki:** do not pre-encode page path in createPage/updatePage ([#404](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/404)) ([812fc63](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/812fc631f64a0eb6e16fe00d49eb225e4ba44931))

## [0.1.54](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.53...mcp-server-azure-devops-v0.1.54) (2026-11-02)


### Bug Fixes

* **deps:** bump follow-redirects to patch GHSA-mrwp-f3q8-3g9p ([#389](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/389)) ([baa3018](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/baa3018cc45233202bd51170c218054baba04779))

## [0.1.53](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.52...mcp-server-azure-devops-v0.1.53) (2026-10-24)


### Bug Fixes

* **deps:** clear npm audit highs (zod, body-parser, msal-node) ([#380](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/380)) ([9770d20](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/9770d20b415bcfbf2eb3b6e61ad8aa1606c23250))

## [0.1.52](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.51...mcp-server-azure-devops-v0.1.52) (2026-10-21)


### Bug Fixes

* **deps:** bump follow-redirects for GHSA-q3jh-wrc6-jgq8 ([#373](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/373)) ([2deaab9](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/2deaab98d6374c7b230ef1f2798b01f7971cd05d))

## [0.1.51](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.50...mcp-server-azure-devops-v0.1.51) (2026-10-19)


### Bug Fixes

* **ci:** restore Update Skills after anthropics/skills layout change ([#370](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/370)) ([6969c18](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6969c185bb8d49ad54834dbf27b74da5a5eadf1d))

## [0.1.50](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.49...mcp-server-azure-devops-v0.1.50) (2026-10-19)


### Bug Fixes

* **deps:** drop vulnerable sprintf-js via js-yaml override ([#368](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/368)) ([6450664](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/645066446545931e3554ec1d15451caf0d535e24))

## [0.1.49](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.48...mcp-server-azure-devops-v0.1.49) (2026-10-12)


### Bug Fixes

* **deps:** clear npm audit highs (audit fix + lint-staged 17, replace commitizen/ts-node-dev) ([#359](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/359)) ([f476dc2](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/f476dc2893a8417c252564ca4477ef2860be430e))

## [0.1.48](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.47...mcp-server-azure-devops-v0.1.48) (2026-09-25)


### Features

* **list-work-items:** add fields option for additional field selection ([#290](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/290)) ([6905ad3](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6905ad392fdd756bf20fd55bb1bfeb70d27ae106))
* **work-items:** add create/get/delete attachment tools ([#349](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/349)) ([abf7eb8](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/abf7eb8d7deff8b30560e53d9fcc602e2e9478a7))


### Bug Fixes

* align createWikiPage unit API version with default 7.1 ([#328](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/328)) ([bbbec77](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/bbbec77863edeea82cbed5107dd12017ab074eb2))
* improve connection logging and error classification for [#250](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/250) ([#350](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/350)) ([4889032](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/48890328513efbfed3df0f0cd7110926a1b60015))

## [0.1.47](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.46...mcp-server-azure-devops-v0.1.47) (2026-09-09)


### Bug Fixes

* avoid unsafe checkout in trusted CI workflow ([0a4347a](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/0a4347aa1c346345b69ab4e5d69aebe0af60192d))
* **docs:** restore broken star history chart ([#312](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/312)) ([5777c79](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/5777c79c6ae26ebf42f9cb753aaab05316e981c3))
* honour AZURE_DEVOPS_API_VERSION for direct REST calls ([3a2d522](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/3a2d522c5a34034c69d8f989869e8ae846cc172e))

## [0.1.46](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.45...mcp-server-azure-devops-v0.1.46) (2026-06-23)


### Features

* add first-class tags management for work items ([#297](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/297)) ([#301](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/301)) ([9e37e93](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/9e37e93a19a0d0471bfab02c0f4399197c551553))
* add get_work_item_comments tool ([#276](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/276)) ([#302](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/302)) ([318f6f1](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/318f6f1fc926d97ed4fe9b0081b6f8da03f09ca4))
* add update_pull_request_thread_status tool ([#294](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/294)) ([#303](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/303)) ([761b417](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/761b4172081b5409536b6cf986516e3b0bc26570))

## [0.1.45](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.44...mcp-server-azure-devops-v0.1.45) (2026-02-05)


### Bug Fixes

* add repository field to package.json for npm provenance verification ([#284](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/284)) ([3d6a44f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/3d6a44f3a50aaf095ff2140f4fd959740c1d5691))

## [0.1.44](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.43...mcp-server-azure-devops-v0.1.44) (2026-01-31)


### Features

* add azure devops url resolver ([47a3d23](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/47a3d23491987d4b72d09dd95da67bf8720c8c06))
* add pat support to setup script ([63715de](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/63715defd87f66c277d07039dd36692e5e2aa7b9))
* add server auth guards ([62f0f59](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/62f0f59ae68be17279dea7475f55661a9ecc6414))
* add server-aware search urls ([92f716d](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/92f716daae3d461ca43eba80f5cffb453db28f35))
* **pi:** add test-watch extension ([10b37be](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/10b37be030d5de99f36d81e6aec5382ff50a01e3))
* **skills:** add skill-creator and azure-devops-rest-api skills with automated sync ([#268](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/268)) ([06cefa3](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/06cefa3b78b24152ff36adef12adb85fef82663e))
* support server wiki base urls ([3b99374](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/3b9937452307dff1967b0dc7abc43d8491799211))


### Bug Fixes

* **build:** avoid Node16 import extension requirement in schemas tests ([4c1f908](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/4c1f9081d2f04cd086eb82428704e1395ae94e22))
* **search:** stop injecting placeholder defaults ([c30767b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/c30767b47b4c7284ce816127365b014b6ee5cb32))

## [0.1.43](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.42...mcp-server-azure-devops-v0.1.43) (2025-11-19)


### Features

* - adding a pullRequestId filter in  - adding source and target … ([#12](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/12)) ([f33e557](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/f33e5575a5069713c81d01dca46176e485cfe612))
* add publishing configuration ([c058e59](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/c058e59b96991f47a91ee3494fd3dfed8c02edd5))
* add pull request checks tool ([#11](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/11)) ([6c1dfd5](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6c1dfd540bd7493b497076d302f591ffcfa49ccf))
* add repository tree and branch/commit tools ([a95e6f2](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/a95e6f2630e7728b796afc0ba5491414b1e3634c))
* added prepack script to ensure the binary is built and marked executable before publishing ([757fea8](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/757fea8e35e33f1300bda3d2b12d49eb2053711f))
* improve commit workflow and add branch commit listing tool ([#7](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/7)) ([867bbc8](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/867bbc8383ee87f110f772531d9099ab588e126d))
* include file diffs in pull request changes ([#3](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/3)) ([0335c68](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/0335c685a2acff6712220e5d6ad87ff13553a7d0))
* provide simpler search/replace functionality for the create_commit tool ([1d1ec3f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/1d1ec3f621d1d9677bb6aab94aadf9020fd9f66a))
* version bump to 0.1.45 ([67e7a3d](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/67e7a3d99a9bb0b0198173e13159854249aa24a8))


### Bug Fixes

* **ci:** update workflow to use pull_request_target and latest checkout action ([fb109a7](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/fb109a7614662ce6b32453f1f195b3496326c659))
* clarify instruction on how to use the create_commit tool ([bd82c00](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/bd82c000d79d1a514b946701abb11fadbb2eb869))
* clarify instruction on how to use the create_commit tool ([167893e](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/167893e23da37e8070c00e15b85395617edd0c7a))
* **deps:** address high vulnerability without breaking changes ([#4](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/4)) ([cb20e2d](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/cb20e2de1835b87408a3e09d85bcc9b2c9d6e85d))
* **pull-requests:** include diff content in pull request changes ([#6](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/6)) ([d48aacc](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/d48aacc24b0f748159b60e792feb9bd5d17e692f))

## [0.1.42](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.41...mcp-server-azure-devops-v0.1.42) (2025-07-15)


### Features

* implement human-readable string enums for Azure DevOps API responses ([8168bcb](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/8168bcbe8e4957e9632927f57ecbe9632c911735))

## [0.1.41](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.40...mcp-server-azure-devops-v0.1.41) (2025-07-14)


### Features

* **pull-requests:** enhance get_pull_request_comments response with … ([#229](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/229)) ([6997a04](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6997a04e92b4fe453354b8fd9f0f25c974fcad2b))


### Bug Fixes

* **work-items:** make expand enum compatible with Gemini CLI ([#240](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/240)) ([ac1dcac](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/ac1dcace4cd6f63d5decd4820307b52a4d0d431d))

## [0.1.40](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.39...mcp-server-azure-devops-v0.1.40) (2025-06-20)


### Bug Fixes

* simplify listWikiPages API by removing unused parameters ([fff7238](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/fff72384f69433942ee8439de0dda90d7fc85c38))

## [0.1.39](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.38...mcp-server-azure-devops-v0.1.39) (2025-06-03)


### Features

* add listWikiPages functionality to Azure DevOps wiki client ([bb9ddc0](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/bb9ddc077e80be0caeda106a7e75dc336a62c9ae))
* implement create_wiki_page feature for Azure DevOps wiki API integration ([#225](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/225)) ([7e3294d](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/7e3294d1f1b6e82d5ca34cf86f3eaa51579dad02))


### Bug Fixes

* enhanced the get-pull-request-comments tool to include path and line number ([f6017e5](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/f6017e5dd352b63b189e761c9cf27d103dd24b9d))
* remove uuid() validator to resolve unknown format error ([b251252](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/b251252c7c455ee11d8076380b70a546ebf40a6e))

## [0.1.38](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.37...mcp-server-azure-devops-v0.1.38) (2025-05-25)


### Bug Fixes

* improve org name extraction from url ([496abc7](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/496abc7a9c5fd0867cf8484f8c33c47a3cc42edf))

## [0.1.37](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.36...mcp-server-azure-devops-v0.1.37) (2025-05-14)


### Bug Fixes

* get_me support for visualstudio.com urls ([ffd3c8a](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/ffd3c8a34bcee1856911e5eed7b719d524c25fef))

## [0.1.36](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.35...mcp-server-azure-devops-v0.1.36) (2025-05-07)


### Bug Fixes

* implement pagination for list-pull-requests to prevent infinite loop ([#196](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/196)) ([e3d7f32](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/e3d7f321f11241bd7b45a4f0e6810509cc8c01c1))

## [0.1.35](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.34...mcp-server-azure-devops-v0.1.35) (2025-05-07)


### Bug Fixes

* update creatorId and reviewerId to require UUIDs instead of allowing emails ([09e82ef](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/09e82ef5e7dfdcd07d1851450ea8c488ea8bb82a))
* use default project for code search when no projectId is specified ([#202](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/202)) ([3bf118f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/3bf118f45b4222bbfaf888deb67d546b87afc2fe))

## [0.1.34](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.33...mcp-server-azure-devops-v0.1.34) (2025-05-02)


### Features

* add update-pull-request tool to tool-definitions and implement reviewer management ([b7b5398](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/b7b539813baadb84e15022fdb93d24f440491d94))

## [0.1.33](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.32...mcp-server-azure-devops-v0.1.33) (2025-04-28)


### Bug Fixes

* add guidance for HTML formatting in multi-line text fields ([#188](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/188)) ([25751cd](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/25751cd0d7cb8919a7bca80d0796784935f0fbed)), closes [#179](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/179)

## [0.1.32](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.31...mcp-server-azure-devops-v0.1.32) (2025-04-26)


### Features

* add get_pull_request_comments ([2b7fb3a](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/2b7fb3a885466c633d2d2dfdd8906cc9573483d9))
* add_pull_request_comment ([1df6161](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/1df616161835e11c0039bc344ccdc57742f79507))

## [0.1.31](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.30...mcp-server-azure-devops-v0.1.31) (2025-04-23)


### Features

* **pull-requests:** implement list-pull-requests functionality ([3f8cac4](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/3f8cac448e2adacaddeb069bc0116b8526577624))
* **wikis:** add create and update wiki functionalities ([27edd6d](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/27edd6d7786748548f4a0123ff19be43b30265c4))


### Bug Fixes

* **pull-requests:** update repository name environment variable ([d2fde5f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/d2fde5f94280f08056f94b613a673d4bbe9c0192))

## [0.1.30](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.29...mcp-server-azure-devops-v0.1.30) (2025-04-21)


### Features

* **wikis:** implement `get_wiki_page` tool ([7ba5fd7](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/7ba5fd7830fefa17c014aa2b80f0bad04d8fcbf7))
* **wikis:** implement `get_wikis` tool ([3120479](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/3120479b5c31bfaeb50a507791056066f33b6534))

## [0.1.29](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.28...mcp-server-azure-devops-v0.1.29) (2025-04-19)


### Features

* **pipelines:** implement trigger-pipeline functionality ([e9ba71b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/e9ba71bfeb2c3a2dc0e1e314698a453d5995d099))

## [0.1.28](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.27...mcp-server-azure-devops-v0.1.28) (2025-04-17)


### Features

* **pipeline:** implement get-pipeline functionality ([#166](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/166)) ([e307340](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/e3073401e141b566191be16ed4f9b7925c2849eb))

## [0.1.27](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.26...mcp-server-azure-devops-v0.1.27) (2025-04-16)


### Features

* **pipeline:** implement list-pipelines ([#161](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/161)) ([89ce473](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/89ce4732ba754632540ffb45ceae323f9675c023)), closes [#94](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/94)

## [0.1.26](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.25...mcp-server-azure-devops-v0.1.26) (2025-04-15)


### Features

* **getWorkItem:** enhance get_work_item to include all available fields ([3810660](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/38106600f04842a44e5e5b6e824716ebb6f69e61))
* support default project and organization in all tools ([5beca06](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/5beca063057bdbc2dd869c865fb01e0d311c8917))


### Bug Fixes

* return actual field information from get_project_details tool ([64a030a](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/64a030a8c14fd1f9e7f871ae409f0dded23dbe98))

## [0.1.25](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.24...mcp-server-azure-devops-v0.1.25) (2025-04-11)


### Features

* create pull request ([ab9c255](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/ab9c2554ea82a497dead8131a6479ba6fe7c5ba8))

## [0.1.24](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.23...mcp-server-azure-devops-v0.1.24) (2025-04-10)


### Bug Fixes

* add missing minimatch module ([ee1ffa3](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/ee1ffa34afb0da9cdac31da140c17dbd9c589c2b))

## [0.1.23](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.22...mcp-server-azure-devops-v0.1.23) (2025-04-10)


### Features

* **repositories:** add get_all_repositories_tree tool for viewing multi-repository file structure ([adbe206](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/adbe206300d55ba06063c675492b3a8153b688f7))
* support default project and organization in all tools ([96d61bd](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/96d61bd1098146dfafd1faf7dade1a37725cd7b7))

## [0.1.22](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.21...mcp-server-azure-devops-v0.1.22) (2025-04-08)


### Bug Fixes

* allow parameterless tools to be called without arguments ([9ce88c3](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/9ce88c3afd4454b8a65392a98e7e2ffb45192584))

## [0.1.21](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.20...mcp-server-azure-devops-v0.1.21) (2025-04-08)


### Features

* add get-file-content feature to access repository content ([a282f75](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/a282f75383ffc362e5b2d1ecbccebb0047e21571))
* restore get_file_content tool and update documentation ([f71013a](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/f71013a962fb5fbe5d121eaf7f1901e58cf70482))

## [0.1.20](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.19...mcp-server-azure-devops-v0.1.20) (2025-04-06)


### Bug Fixes

* add explicit permissions to workflow file ([ae85b95](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/ae85b953d2467538e42d8c6853b93e1af3c8ed51))
* refine WIQL query in integration test ([eb32e43](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/eb32e43a9064485d29661bcae99a987e3b863464))
* remove schema validation for parameterless tools ([031a71d](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/031a71d71083649216e5b67eb6d67c18c78702bd))

## [0.1.19](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.18...mcp-server-azure-devops-v0.1.19) (2025-04-05)


### Bug Fixes

* package.json & package-lock.json to reduce vulnerabilities ([2fb1e72](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/2fb1e725120edc75c9897bc81f57381c20ad880a))

## [0.1.18](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.17...mcp-server-azure-devops-v0.1.18) (2025-04-05)


### Bug Fixes

* getMe profile bug ([ceca909](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/ceca909beaa74b0dd150ce1688a498281fd0b9e8))

## [0.1.17](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.16...mcp-server-azure-devops-v0.1.17) (2025-04-05)


### Features

* implement get_me tool ([2a3849d](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/2a3849da063f6ce0877dd672992a8bc19f88230e))

## [0.1.16](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.15...mcp-server-azure-devops-v0.1.16) (2025-04-05)


### Features

* limit search results to 10 when includeContent is true ([827e4e6](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/827e4e65be353125f5ae595b7e68d80f614f8c07))
* make projectId optional in search features for organization-wide search ([1ca1e0e](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/1ca1e0e146bf880d367078b02a2ddaebf6f54a2a))


### Bug Fixes

* correct [Object Object] display in search_code includeContent ([bdabd6b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/bdabd6bbeb3f60347c37499bdcb621f5c206dfe0))
* resolve parameter conflict in getItemContent function ([38d624c](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/38d624c10dcfad26bab6d04a9290ad05097f5052))
* simplify content handling in search_code to properly process ReadableStream ([136a90a](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/136a90a94f446e2c4227d87286b8d71ef8223212))


### Performance Improvements

* optimize git hooks with lint-staged ([ba953d8](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/ba953d84706893d56a82573c8d9e8ecdf3b09591))

## [0.1.15](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.14...mcp-server-azure-devops-v0.1.15) (2025-04-02)


### Bug Fixes

* search_work_items authentication with Azure Identity ([cdb2e72](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/cdb2e722ee3abf6be465adcad7dc294f7c623103))

## [0.1.14](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.13...mcp-server-azure-devops-v0.1.14) (2025-04-02)


### Bug Fixes

* add zod-to-json-schema dependency and remove unused packages from package-lock.json ([c9c117f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/c9c117fd388e228c1116d9249698d931557877b7))

## [0.1.13](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.12...mcp-server-azure-devops-v0.1.13) (2025-04-02)


### Features

* add 'expand' option to get_work_item ([6bee365](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6bee365d9b37f7e197eaff03065e713ab0ee1c5f))
* Add npm publish to release.yml ([50d0368](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/50d0368c090adc39a9b3ece67d198cabcd18c6ce))
* add pre-commit hook for prettier and eslint ([1b4ddff](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/1b4ddff90e3c3ab9954d041398d224f03c632f63))
* enhance GitHub release notes with changelog content ([2fb275d](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/2fb275d38acbc9c092584573a549466ccd5482bc))
* implement automated release workflow ([9e5a5df](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/9e5a5dfacdd87ca933ed02efbd0aa8035239332d))
* implement get_project_details core functionality ([6d93d98](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6d93d9820c4bd3ce8bc257d05ff04b39d1370a19)), closes [#101](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/101)
* implement get_repository_details core functionality ([dcef80b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/dcef80b922ef338f6d3704ab30f59c1b126c70ee))
* implement manage work item link handler ([72cd641](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/72cd6419cf804eb0d72d5ba7763ad5b46bc35650))
* implement search_wiki handler with tests ([286598c](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/286598c47052ade3b6a524938046b3e3b9341b3a))
* implement search_work_items handler with tests ([e244658](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/e2446587e6f82fb7e2dbfe47d2d034ecfdfc3189))
* **search:** add code search functionality for Azure DevOps repos ([0680102](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/068010236b10d8ed444ec01bd6820b27c5c9dcdc))


### Bug Fixes

* add bin field to make package executable with npx ([2d3d5fa](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/2d3d5fa31a9ba741c4a85d7ef21d72ff46270695))
* add build step to workflow and ensure dist files are included in package ([6e12d3c](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6e12d3ca666937c7b24c7c5d8b161fbb8e34798c))
* add parent-child relationship support for createWorkItem ([31d5efe](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/31d5efef49c162772e64eabd1e4012d8143dc270))
* add tag_name parameter to GitHub release action ([68cfa43](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/68cfa43839c5975cdf9c2ec8a5348ace6138d1c2))
* improve cross-platform CLI compatibility for Windows ([0f6ed3f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/0f6ed3fe7c72ba63ec5485047ce52e06278457ab))
* make AZURE_DEVOPS_AUTH_METHOD parameter case-insensitive ([9bbf53f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/9bbf53ffcc1a9170e6ba038fee182da0621be777))
* only request max 200 by default ([296de35](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/296de3584346bd05c14dec3b39dff9a5ec0036a5))
* resolve npm publish authentication and package content issues ([96e91d0](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/96e91d04ec620ad77fc35fea31c2b7795fb73d9e))
* restore tests/setup.ts to fix test suite ([5e23eab](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/5e23eab1228f3949c431f1b8509ad5fbf829e528))
* revert to direct execution of index.js to fix main module detection ([82efa90](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/82efa90852f56db3a0b028ec50eb5230072da88a))
* Typo in release.yaml workflow ([e0de15f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/e0de15fd220ef2141466cf0530383921ed99253d))

## [0.1.12](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/mcp-server-azure-devops-v0.1.11...mcp-server-azure-devops-v0.1.12) (2025-04-02)


### Features

* add 'expand' option to get_work_item ([6bee365](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6bee365d9b37f7e197eaff03065e713ab0ee1c5f))
* Add npm publish to release.yml ([50d0368](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/50d0368c090adc39a9b3ece67d198cabcd18c6ce))
* add pre-commit hook for prettier and eslint ([1b4ddff](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/1b4ddff90e3c3ab9954d041398d224f03c632f63))
* enhance GitHub release notes with changelog content ([2fb275d](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/2fb275d38acbc9c092584573a549466ccd5482bc))
* implement automated release workflow ([9e5a5df](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/9e5a5dfacdd87ca933ed02efbd0aa8035239332d))
* implement get_project_details core functionality ([6d93d98](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6d93d9820c4bd3ce8bc257d05ff04b39d1370a19)), closes [#101](https://github.com/Tiberriver256/mcp-server-azure-devops/issues/101)
* implement get_repository_details core functionality ([dcef80b](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/dcef80b922ef338f6d3704ab30f59c1b126c70ee))
* implement manage work item link handler ([72cd641](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/72cd6419cf804eb0d72d5ba7763ad5b46bc35650))
* implement search_wiki handler with tests ([286598c](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/286598c47052ade3b6a524938046b3e3b9341b3a))
* implement search_work_items handler with tests ([e244658](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/e2446587e6f82fb7e2dbfe47d2d034ecfdfc3189))
* **search:** add code search functionality for Azure DevOps repos ([0680102](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/068010236b10d8ed444ec01bd6820b27c5c9dcdc))


### Bug Fixes

* add bin field to make package executable with npx ([2d3d5fa](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/2d3d5fa31a9ba741c4a85d7ef21d72ff46270695))
* add build step to workflow and ensure dist files are included in package ([6e12d3c](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6e12d3ca666937c7b24c7c5d8b161fbb8e34798c))
* add parent-child relationship support for createWorkItem ([31d5efe](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/31d5efef49c162772e64eabd1e4012d8143dc270))
* add tag_name parameter to GitHub release action ([68cfa43](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/68cfa43839c5975cdf9c2ec8a5348ace6138d1c2))
* improve cross-platform CLI compatibility for Windows ([0f6ed3f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/0f6ed3fe7c72ba63ec5485047ce52e06278457ab))
* make AZURE_DEVOPS_AUTH_METHOD parameter case-insensitive ([9bbf53f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/9bbf53ffcc1a9170e6ba038fee182da0621be777))
* only request max 200 by default ([296de35](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/296de3584346bd05c14dec3b39dff9a5ec0036a5))
* resolve npm publish authentication and package content issues ([96e91d0](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/96e91d04ec620ad77fc35fea31c2b7795fb73d9e))
* restore tests/setup.ts to fix test suite ([5e23eab](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/5e23eab1228f3949c431f1b8509ad5fbf829e528))
* revert to direct execution of index.js to fix main module detection ([82efa90](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/82efa90852f56db3a0b028ec50eb5230072da88a))
* Typo in release.yaml workflow ([e0de15f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/e0de15fd220ef2141466cf0530383921ed99253d))

### [0.1.11](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/v0.1.10...v0.1.11) (2025-04-01)


### Features

* **search:** add code search functionality for Azure DevOps repos ([0680102](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/068010236b10d8ed444ec01bd6820b27c5c9dcdc))

### [0.1.10](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/v0.1.9...v0.1.10) (2025-04-01)


### Features

* add 'expand' option to get_work_item ([6bee365](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/6bee365d9b37f7e197eaff03065e713ab0ee1c5f))


### Bug Fixes

* only request max 200 by default ([296de35](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/296de3584346bd05c14dec3b39dff9a5ec0036a5))

### [0.1.9](https://github.com/Tiberriver256/mcp-server-azure-devops/compare/v0.1.8...v0.1.9) (2025-03-31)


### Features

* add pre-commit hook for prettier and eslint ([1b4ddff](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/1b4ddff90e3c3ab9954d041398d224f03c632f63))
* implement manage work item link handler ([72cd641](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/72cd6419cf804eb0d72d5ba7763ad5b46bc35650))


### Bug Fixes

* add parent-child relationship support for createWorkItem ([31d5efe](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/31d5efef49c162772e64eabd1e4012d8143dc270))
* make AZURE_DEVOPS_AUTH_METHOD parameter case-insensitive ([9bbf53f](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/9bbf53ffcc1a9170e6ba038fee182da0621be777))
* restore tests/setup.ts to fix test suite ([5e23eab](https://github.com/Tiberriver256/mcp-server-azure-devops/commit/5e23eab1228f3949c431f1b8509ad5fbf829e528))

### [0.1.8](https://github.com/Tiberriver256/azure-devops-mcp/compare/v0.1.7...v0.1.8) (2025-03-26)


### Bug Fixes

* revert to direct execution of index.js to fix main module detection ([82efa90](https://github.com/Tiberriver256/azure-devops-mcp/commit/82efa90852f56db3a0b028ec50eb5230072da88a))

### [0.1.7](https://github.com/Tiberriver256/azure-devops-mcp/compare/v0.1.6...v0.1.7) (2025-03-26)


### Bug Fixes

* add build step to workflow and ensure dist files are included in package ([6e12d3c](https://github.com/Tiberriver256/azure-devops-mcp/commit/6e12d3ca666937c7b24c7c5d8b161fbb8e34798c))

### [0.1.6](https://github.com/Tiberriver256/azure-devops-mcp/compare/v0.1.5...v0.1.6) (2025-03-26)


### Bug Fixes

* improve cross-platform CLI compatibility for Windows ([0f6ed3f](https://github.com/Tiberriver256/azure-devops-mcp/commit/0f6ed3fe7c72ba63ec5485047ce52e06278457ab))

### [0.1.5](https://github.com/Tiberriver256/azure-devops-mcp/compare/v0.1.4...v0.1.5) (2025-03-26)


### Bug Fixes

* add bin field to make package executable with npx ([2d3d5fa](https://github.com/Tiberriver256/azure-devops-mcp/commit/2d3d5fa31a9ba741c4a85d7ef21d72ff46270695))

### [0.1.4](https://github.com/Tiberriver256/azure-devops-mcp/compare/v0.1.3...v0.1.4) (2025-03-26)


### Bug Fixes

* resolve npm publish authentication and package content issues ([96e91d0](https://github.com/Tiberriver256/azure-devops-mcp/commit/96e91d04ec620ad77fc35fea31c2b7795fb73d9e))

### [0.1.3](https://github.com/Tiberriver256/azure-devops-mcp/compare/v0.1.2...v0.1.3) (2025-03-26)


### Features

* Add npm publish to release.yml ([50d0368](https://github.com/Tiberriver256/azure-devops-mcp/commit/50d0368c090adc39a9b3ece67d198cabcd18c6ce))


### Bug Fixes

* Typo in release.yaml workflow ([e0de15f](https://github.com/Tiberriver256/azure-devops-mcp/commit/e0de15fd220ef2141466cf0530383921ed99253d))

### [0.1.2](https://github.com/Tiberriver256/azure-devops-mcp/compare/v0.1.1...v0.1.2) (2025-03-26)


### Bug Fixes

* add tag_name parameter to GitHub release action ([68cfa43](https://github.com/Tiberriver256/azure-devops-mcp/commit/68cfa43839c5975cdf9c2ec8a5348ace6138d1c2))

### 0.1.1 (2025-03-26)


### Features

* enhance GitHub release notes with changelog content ([2fb275d](https://github.com/Tiberriver256/azure-devops-mcp/commit/2fb275d38acbc9c092584573a549466ccd5482bc))
* implement automated release workflow ([9e5a5df](https://github.com/Tiberriver256/azure-devops-mcp/commit/9e5a5dfacdd87ca933ed02efbd0aa8035239332d))

## 0.1.0 (2025-03-26)


### Features

* enhance GitHub release notes with changelog content ([dcaf554](https://github.com/Tiberriver256/azure-devops-mcp/commit/dcaf5542fc08cbb9bd665623d305ae7879758f4e))
* implement automated release workflow ([6fbf41e](https://github.com/Tiberriver256/azure-devops-mcp/commit/6fbf41e5a52c4db054355d4aced33744f6b1a6eb))
