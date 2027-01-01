/**
 * Canonical manifest of pure functional core modules and purity policies in `src/`.
 *
 * Single source of truth imported by both `oxlint.config.mts` (static lint
 * enforcement) and `src/shared/purity-boundary.spec.unit.ts` (AST-based
 * transitive purity and parity enforcement).
 *
 * Every module listed in `PURE_CORE_MODULES` — and every local `.ts` module it
 * imports at runtime — must stay free of I/O, network, SDK, timer, and
 * nondeterministic clock or random dependencies.
 */
export const PURE_CORE_MODULES: readonly string[] = [
  'src/shared/api-version.ts',
  'src/shared/azure-devops-url.ts',
  'src/shared/domain/ado-identifiers.ts',
  'src/shared/domain/ado-normalization.ts',
  'src/shared/errors/azure-devops-errors.ts',
  'src/shared/events/catalog.ts',
  'src/shared/events/errors.ts',
  'src/shared/events/event-uri.ts',
  'src/shared/events/webhook-normalizer.ts',
  'src/shared/events/polling-core.ts',
  'src/shared/events/event-engine-core.ts',
  'src/shared/http/http-primitives.ts',
  'src/shared/mcp-logging.ts',
  'src/shared/prompts/prompt-catalog.ts',
  'src/shared/completions/completion-core.ts',
  'src/shared/roots/workspace-roots.ts',
  'src/shared/registry/tool-registry.ts',
  'src/shared/resources/ado-resource-uri.ts',
  'src/shared/resources/tool-resource-links.ts',
  'src/shared/schemas/ado-primitives.ts',
  'src/shared/tasks/task-store-core.ts',
  'src/shared/utils/concurrency.ts',
  'src/shared/utils/glob.ts',
  'src/shared/utils/to-json-schema.ts',
  'src/shared/utils/xml-scanner.ts',
  'src/shared/utils/zip-reader.ts',
  'src/cli/env-template.ts',
  'src/cli/pat-scopes.ts',
  'src/transport/http-policy.ts',
  'src/transport/http-security-policy.ts',
  'src/features/analytics/edmx-parser.ts',
  'src/features/analytics/odata-guardrails.ts',
  'src/features/analytics/output-schemas.ts',
  'src/features/analytics/types.ts',
  'src/features/analytics/get-analytics-metrics/metric-presets.ts',
  'src/features/events/output-schemas.ts',
  'src/features/organizations/output-schemas.ts',
  'src/features/pipelines/artifact-mapping.ts',
  'src/features/pipelines/build-changes-core.ts',
  'src/features/pipelines/get-build-test-results/test-results-aggregator.ts',
  'src/features/pipelines/list-my-pending-approvals/my-approvals.ts',
  'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts',
  'src/features/pipelines/output-schemas.ts',
  'src/features/pipelines/pipeline-mutation-core.ts',
  'src/features/pipelines/pipeline-revisions-core.ts',
  'src/features/projects/output-schemas.ts',
  'src/features/pull-requests/get-pull-request-checks/check-mapper.ts',
  'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts',
  'src/features/pull-requests/output-schemas.ts',
  'src/features/pull-requests/pr-comment-core.ts',
  'src/features/pull-requests/pr-commits-core.ts',
  'src/features/repositories/create-commit/commit-staging.ts',
  'src/features/repositories/list-branches/branch-query.ts',
  'src/features/repositories/list-my-branches/my-branches.ts',
  'src/features/repositories/get-all-repositories-tree/tree-builder.ts',
  'src/features/repositories/get-repository-tree/tree-builder.ts',
  'src/features/repositories/output-schemas.ts',
  'src/features/search/output-schemas.ts',
  'src/features/search/search-commits/commit-search-core.ts',
  'src/features/test-plans/output-schemas.ts',
  'src/features/test-plans/test-case-steps-core.ts',
  'src/features/users/output-schemas.ts',
  'src/features/wikis/output-schemas.ts',
  'src/features/work-items/batch-work-items-core.ts',
  'src/features/work-items/comment-update-core.ts',
  'src/features/work-items/dynamic-output-schema.ts',
  'src/features/work-items/form-layout.ts',
  'src/features/work-items/list-my-work-items/my-work-items-query.ts',
  'src/features/work-items/list-work-items/query-result.ts',
  'src/features/work-items/output-schemas.ts',
  'src/features/work-items/pr-link-core.ts',
  'src/features/work-items/saved-query-core.ts',
  'src/features/work-items/vstfs-artifact-uri.ts',
  'src/features/work-items/work-item-patch-core.ts',
  'src/features/work/errors.ts',
  'src/features/work/planning-primitives.ts',
  'src/features/work/backlog-core.ts',
  'src/features/work/capacity-core.ts',
  'src/features/work/iteration-core.ts',
  'src/features/work/output-schemas.ts',
];

export const PURE_CORE_FORBIDDEN_GLOBALS: readonly string[] = [
  'fetch',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'clearTimeout',
  'clearInterval',
  'clearImmediate',
  'queueMicrotask',
  'AbortController',
  'AbortSignal',
  'process',
  'crypto',
  'performance',
  'PerformanceObserver',
  'WebSocket',
  'EventSource',
  'BroadcastChannel',
  'MessageChannel',
  'MessagePort',
  'navigator',
  'localStorage',
  'sessionStorage',
  'globalThis',
  'global',
  'console',
  'eval',
  'Function',
  'require',
  'module',
  'exports',
  '__dirname',
  '__filename',
  'Temporal',
  'Intl',
  'WeakRef',
  'FinalizationRegistry',
  'Reflect',
];

export interface PureCoreForbiddenProperty {
  readonly object: string;
  readonly property: string;
  readonly message: string;
}

export const PURE_CORE_FORBIDDEN_PROPERTIES: readonly PureCoreForbiddenProperty[] =
  [
    {
      object: 'Date',
      property: 'now',
      message:
        'Pure-core modules must receive clock timestamps as explicit parameters.',
    },
    {
      object: 'Math',
      property: 'random',
      message: 'Pure-core modules must remain deterministic.',
    },
    {
      object: 'AbortSignal',
      property: 'timeout',
      message: 'Pure-core modules must not create timers or signals.',
    },
    {
      object: 'Buffer',
      property: 'allocUnsafe',
      message:
        'Pure-core modules must not allocate uninitialized memory buffers.',
    },
    {
      object: 'Buffer',
      property: 'allocUnsafeSlow',
      message:
        'Pure-core modules must not allocate uninitialized memory buffers.',
    },
    {
      object: 'Object',
      property: 'getOwnPropertyDescriptor',
      message:
        'Pure-core modules must not inspect property descriptors to bypass purity guards.',
    },
    {
      object: 'Object',
      property: 'getOwnPropertyDescriptors',
      message:
        'Pure-core modules must not inspect property descriptors to bypass purity guards.',
    },
    {
      object: 'globalThis',
      property: 'fetch',
      message: 'Pure-core modules must not perform network I/O.',
    },
    {
      object: 'globalThis',
      property: 'crypto',
      message: 'Pure-core modules must not access Web Crypto globals.',
    },
    {
      object: 'globalThis',
      property: 'process',
      message: 'Pure-core modules must not access process state.',
    },
    {
      object: 'globalThis',
      property: 'performance',
      message: 'Pure-core modules must not read wall or monotonic clocks.',
    },
    {
      object: 'globalThis',
      property: 'setTimeout',
      message: 'Pure-core modules must not schedule timers.',
    },
    {
      object: 'globalThis',
      property: 'setInterval',
      message: 'Pure-core modules must not schedule timers.',
    },
    {
      object: 'globalThis',
      property: 'setImmediate',
      message: 'Pure-core modules must not schedule timers.',
    },
  ];

export const PURE_CORE_FORBIDDEN_LOCAL_MODULES: readonly string[] = [
  'src/shared/http/http-client.ts',
  'src/shared/http/api-version-client.ts',
  'src/shared/http/vso-rest-client.ts',
  'src/shared/session/azure-devops-session.ts',
  'src/shared/auth/auth-factory.ts',
  'src/shared/logging.ts',
  'src/shared/errors/index.ts',
  'src/transport/http-security.ts',
  'src/transport/http.ts',
  'src/shared/events/polling-watcher.ts',
  'src/shared/events/event-engine.ts',
  'src/features/analytics/odata-transport.ts',
];

export interface PureCoreExternalImportPolicy {
  /**
   * `'*'` permits any runtime binding from this package; a string array
   * permits only those exact named bindings and rejects default, namespace,
   * side-effect, and wildcard re-export forms.
   */
  readonly allowedNamedBindings: '*' | readonly string[];
}

export const PURE_CORE_ALLOWED_EXTERNAL_IMPORTS: Readonly<
  Record<string, PureCoreExternalImportPolicy>
> = {
  zod: { allowedNamedBindings: '*' },
  diff: { allowedNamedBindings: '*' },
  'node:zlib': { allowedNamedBindings: ['inflateRawSync'] },
  'node:path/posix': { allowedNamedBindings: ['matchesGlob'] },
  'node:crypto': {
    allowedNamedBindings: ['createHash', 'createHmac', 'timingSafeEqual'],
  },
};

const FORBIDDEN_NODE_BUILTINS_BASE: readonly string[] = [
  'assert',
  'assert/strict',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'dgram',
  'diagnostics_channel',
  'dns',
  'dns/promises',
  'domain',
  'events',
  'ffi',
  'fs',
  'fs/promises',
  'http',
  'http2',
  'https',
  'inspector',
  'inspector/promises',
  'module',
  'net',
  'os',
  'path',
  'path/win32',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'readline/promises',
  'repl',
  'sea',
  'sqlite',
  'stream',
  'stream/consumers',
  'stream/promises',
  'stream/web',
  'string_decoder',
  'sys',
  'test',
  'test/reporters',
  'timers',
  'timers/promises',
  'tls',
  'trace_events',
  'tty',
  'url',
  'util',
  'util/types',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
];

export const PURE_CORE_FORBIDDEN_OXLINT_PATHS: readonly string[] = [
  ...FORBIDDEN_NODE_BUILTINS_BASE.flatMap((mod) => [mod, `node:${mod}`]),
  'crypto',
  'zlib',
  'path/posix',
  'undici',
  'azure-devops-node-api',
  'typed-rest-client',
  '@azure/identity',
  '@modelcontextprotocol/sdk',
];

export function toPureCoreLocalOxlintPattern(relPath: string): string {
  const parts = relPath.split('/');
  const file = parts[parts.length - 1];
  if (file === 'index.ts' && parts.length >= 2) {
    return `**/${parts[parts.length - 2]}/${file}`;
  }
  return `**/${file}`;
}

export interface PureCoreOxlintImportPattern {
  readonly group: readonly string[];
  readonly allowTypeImports?: boolean;
}

export const PURE_CORE_FORBIDDEN_OXLINT_PATTERNS: readonly PureCoreOxlintImportPattern[] =
  [
    {
      group: ['azure-devops-node-api/**'],
      allowTypeImports: true,
    },
    {
      group: ['typed-rest-client/**'],
      allowTypeImports: true,
    },
    {
      group: ['@modelcontextprotocol/sdk/**'],
      allowTypeImports: true,
    },
    {
      group: ['@azure/identity/**'],
      allowTypeImports: true,
    },
    {
      group: [
        'undici/**',
        'node:readline/**',
        'readline/**',
        'node:inspector/**',
        'inspector/**',
        'node:stream/**',
        'stream/**',
        'node:fs/**',
        'fs/**',
        'node:timers/**',
        'timers/**',
        'node:dns/**',
        'dns/**',
        'node:v8/**',
        'v8/**',
        'node:console/**',
        'console/**',
        'node:test/**',
        'test/**',
      ],
    },
    {
      group: PURE_CORE_FORBIDDEN_LOCAL_MODULES.map(
        toPureCoreLocalOxlintPattern,
      ),
      allowTypeImports: true,
    },
  ];
