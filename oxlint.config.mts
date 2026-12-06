import * as nodeCrypto from 'node:crypto';
import * as nodePathPosix from 'node:path/posix';
import * as nodeZlib from 'node:zlib';
import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';
import {
  PURE_CORE_ALLOWED_EXTERNAL_IMPORTS,
  PURE_CORE_FORBIDDEN_GLOBALS,
  PURE_CORE_FORBIDDEN_OXLINT_PATHS,
  PURE_CORE_FORBIDDEN_OXLINT_PATTERNS,
  PURE_CORE_FORBIDDEN_PROPERTIES,
  PURE_CORE_MODULES,
} from './src/shared/pure-core-manifest.ts';

function disallowedImportNamesFor(specifier: string, mod: unknown): string[] {
  const policy = PURE_CORE_ALLOWED_EXTERNAL_IMPORTS[specifier];
  const allowed = new Set<string>(
    policy && policy.allowedNamedBindings !== '*'
      ? policy.allowedNamedBindings
      : [],
  );
  const moduleKeys =
    typeof mod === 'object' && mod !== null ? Object.keys(mod) : [];
  const allExports = new Set<string>(['default', ...moduleKeys]);
  return [...allExports].filter((name) => !allowed.has(name)).sort();
}

export default defineConfig({
  ...cloudflare,
  env: {
    ...cloudflare.env,
    builtin: true,
    node: true,
    es6: true,
  },
  ignorePatterns: [
    ...(cloudflare.ignorePatterns ?? []),
    'dist/**/*',
    'project-management/**/*',
    '.pi/**/*',
    '.bb/**/*',
  ],
  rules: {
    ...cloudflare.rules,

    // Carry forward existing project rule choices
    'oxc/number-arg-out-of-range': 'off', // Carried over from previous .oxlintrc.json

    // Stylistic / opinionated @nkzw & unicorn rules that don't match this codebase's conventions
    'no-console': 'error', // Production code must use src/shared/logging.ts (stderr) to never corrupt MCP stdio JSON-RPC
    'object-shorthand': 'off', // Stylistic preference
    'import/no-namespace': 'off', // Namespace imports are used intentionally in feature handlers and mocks
    'typescript/array-type': 'off', // Both T[] and Array<T> are used across the codebase
    'unicorn/catch-error-name': 'off', // Both `error` and `err` are used in catch blocks
    'unicorn/consistent-function-scoping': 'off', // Helper closures inside handlers/tests are intentional
    'unicorn/numeric-separators-style': 'off', // Stylistic preference
    'unicorn/prefer-at': 'off', // Stylistic preference
    'unicorn/prefer-node-protocol': 'off', // Existing Node imports omit the `node:` prefix
    'unicorn/prefer-optional-catch-binding': 'off', // Stylistic preference
    'unicorn/prefer-string-raw': 'off', // Stylistic preference
    'unicorn/prefer-string-replace-all': 'off', // Stylistic preference
    'unicorn/prefer-string-slice': 'off', // Stylistic preference
    'unicorn/prefer-top-level-await': 'off', // Entry point uses explicit main().catch(...) for CJS/Node16 compatibility
    'unicorn/text-encoding-identifier-case': 'off', // Stylistic preference

    // @nkzw custom `quality/*` JS-plugin rules (opinionated style/patterns)
    'quality/no-array-filter-map': 'off',
    'quality/no-chained-type-assertions': 'off',
    'quality/no-conditional-empty-object-spread': 'off',
    'quality/no-known-value-widening': 'off',
    'quality/no-object-parameters': 'off',
    'quality/no-unknown-returns': 'off',
    'quality/no-unknown-type-aliases': 'off',
    'quality/no-unsafe-dictionary-type': 'off',
    'quality/no-widen-then-assert': 'off',

    // Security: avoid attaching raw HTTP/SDK errors to Error.cause where Authorization headers could be logged
    'preserve-caught-error': 'off',
  },
  overrides: [
    ...(cloudflare.overrides ?? []),
    {
      // Carry forward test-file relaxations for this repo's *.spec.{unit,prop,diff,int,e2e}.ts convention
      files: [
        '**/*.spec.unit.ts',
        '**/*.spec.prop.ts',
        '**/*.spec.diff.ts',
        '**/*.spec.int.ts',
        '**/*.spec.e2e.ts',
        'src/shared/test/**/*.ts',
        'tests/**/*.ts',
      ],
      rules: {
        'no-console': 'off',
        'typescript/no-explicit-any': 'off',
        'typescript/no-non-null-assertion': 'off',
        'typescript/no-unsafe-argument': 'off',
        'typescript/no-unsafe-assignment': 'off',
        'typescript/no-unsafe-call': 'off',
        'typescript/no-unsafe-member-access': 'off',
        'typescript/no-unsafe-return': 'off',
        'typescript/no-unsafe-type-assertion': 'off',
        'typescript/only-throw-error': 'off',
        'typescript/unbound-method': 'off',
      },
    },
    {
      // Native node:test E2E suite in .mjs (test() / describe() return Promise<void>)
      files: ['tests/e2e-suite/**/*.mjs'],
      rules: {
        'no-console': 'off',
        'typescript/no-floating-promises': 'off',
        'typescript/no-unsafe-argument': 'off',
        'typescript/no-unsafe-assignment': 'off',
        'typescript/no-unsafe-call': 'off',
        'typescript/no-unsafe-member-access': 'off',
        'typescript/no-unsafe-return': 'off',
      },
    },
    {
      // Pure functional core modules: mechanically block I/O imports and nondeterministic globals
      files: [...PURE_CORE_MODULES],
      rules: {
        'no-restricted-globals': ['error', ...PURE_CORE_FORBIDDEN_GLOBALS],
        'no-restricted-properties': [
          'error',
          ...PURE_CORE_FORBIDDEN_PROPERTIES.map((entry) => ({
            object: entry.object,
            property: entry.property,
            message: entry.message,
          })),
        ],
        'typescript/no-require-imports': 'error',
        'no-restricted-imports': [
          'error',
          {
            paths: [
              ...PURE_CORE_FORBIDDEN_OXLINT_PATHS,
              {
                name: 'node:crypto',
                importNames: disallowedImportNamesFor(
                  'node:crypto',
                  nodeCrypto,
                ),
                message:
                  'Pure-core modules may only import allowlisted deterministic helpers from node:crypto.',
              },
              {
                name: 'node:zlib',
                importNames: disallowedImportNamesFor('node:zlib', nodeZlib),
                message:
                  'Pure-core modules may only import allowlisted deterministic helpers from node:zlib.',
              },
              {
                name: 'node:path/posix',
                importNames: disallowedImportNamesFor(
                  'node:path/posix',
                  nodePathPosix,
                ),
                message:
                  'Pure-core modules may only import allowlisted deterministic helpers from node:path/posix.',
              },
            ],
            patterns: PURE_CORE_FORBIDDEN_OXLINT_PATTERNS.map((pattern) =>
              pattern.allowTypeImports === undefined
                ? { group: [...pattern.group] }
                : {
                    group: [...pattern.group],
                    allowTypeImports: pattern.allowTypeImports,
                  },
            ),
          },
        ],
      },
    },
  ],
});
