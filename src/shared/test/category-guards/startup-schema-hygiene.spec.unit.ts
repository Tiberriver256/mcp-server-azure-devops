import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { z } from 'zod';
import { TOOLSET_NAMES } from '../../config/tool-filter.ts';
import { loadFeatureModules } from '../../../features/toolset-loader.ts';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, 'src');
const FEATURES_ROOT = path.join(SRC_ROOT, 'features');

interface OxcParserApi {
  readonly parseSync: (
    filename: string,
    sourceText: string,
    options?: { readonly lang?: 'js' | 'jsx' | 'ts' | 'tsx' | 'dts' },
  ) => {
    readonly program: unknown;
    readonly errors: ReadonlyArray<{ readonly message: string }>;
  };
  readonly visitorKeys: Readonly<Record<string, readonly string[]>>;
}

interface AjvInstance {
  compile: (schema: Record<string, unknown>) => unknown;
}

interface AjvConstructor {
  new (options?: {
    readonly strict?: boolean;
    readonly allErrors?: boolean;
    readonly logger?: boolean;
  }): AjvInstance;
}

type AstNode = Record<string, unknown> & { readonly type: string };

interface RuntimeImportRecord {
  readonly specifier: string;
  readonly kind: 'import' | 'export-named' | 'export-all' | 'side-effect';
}

interface LazyLoaderCallSite {
  readonly file: string;
  readonly calleeName: 'createLazyLoader' | 'loadLazy';
  readonly distPath: string | null;
  readonly esmImportPath: string | null;
}

const requireFromRepo = createRequire(
  pathToFileURL(path.join(REPO_ROOT, 'package.json')),
);
const { parseSync, visitorKeys } = requireFromRepo(
  'oxc-parser',
) as OxcParserApi;
const AjvModule = requireFromRepo('ajv') as {
  readonly default: AjvConstructor;
};
const Ajv = AjvModule.default;

function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

function getStringLiteralValue(node: unknown): string | null {
  if (!isAstNode(node)) {
    return null;
  }
  if (node.type === 'Literal' && typeof node['value'] === 'string') {
    return node['value'];
  }
  if (node.type === 'TemplateLiteral') {
    const expressions = node['expressions'];
    const quasis = node['quasis'];
    if (
      Array.isArray(expressions) &&
      expressions.length === 0 &&
      Array.isArray(quasis) &&
      quasis.length === 1 &&
      isAstNode(quasis[0]) &&
      typeof quasis[0]['value'] === 'object' &&
      quasis[0]['value'] !== null
    ) {
      const val = quasis[0]['value'] as { cooked?: unknown; raw?: unknown };
      if (typeof val.cooked === 'string') {
        return val.cooked;
      }
      if (typeof val.raw === 'string') {
        return val.raw;
      }
    }
  }
  return null;
}

function parseSourceFile(filePath: string): {
  readonly program: AstNode;
  readonly errors: readonly string[];
} {
  const source = fs.readFileSync(filePath, 'utf8');
  const lang =
    filePath.endsWith('.ts') || filePath.endsWith('.mts') ? 'ts' : 'js';
  const parsed = parseSync(filePath, source, { lang });
  return {
    program: parsed.program as AstNode,
    errors: parsed.errors.map(
      (err) => `${path.relative(REPO_ROOT, filePath)}: ${err.message}`,
    ),
  };
}

function walkAst(node: unknown, visitor: (current: AstNode) => void): void {
  if (!isAstNode(node)) {
    return;
  }
  visitor(node);
  const keys = visitorKeys[node.type];
  if (!keys) {
    return;
  }
  for (const key of keys) {
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        walkAst(item, visitor);
      }
    } else {
      walkAst(child, visitor);
    }
  }
}

function extractStaticRuntimeImports(
  program: AstNode,
): readonly RuntimeImportRecord[] {
  const results: RuntimeImportRecord[] = [];
  const body = Array.isArray(program['body']) ? program['body'] : [];

  for (const stmt of body) {
    if (!isAstNode(stmt)) {
      continue;
    }

    if (stmt.type === 'ImportDeclaration') {
      if (stmt['importKind'] === 'type') {
        continue;
      }
      const specifier = getStringLiteralValue(stmt['source']);
      if (specifier === null) {
        continue;
      }
      const specifiers = Array.isArray(stmt['specifiers'])
        ? stmt['specifiers']
        : [];
      if (specifiers.length === 0) {
        results.push({ specifier, kind: 'side-effect' });
        continue;
      }
      const hasRuntimeSpecifier = specifiers.some(
        (spec) =>
          isAstNode(spec) &&
          !(spec.type === 'ImportSpecifier' && spec['importKind'] === 'type'),
      );
      if (hasRuntimeSpecifier) {
        results.push({ specifier, kind: 'import' });
      }
      continue;
    }

    if (stmt.type === 'ExportNamedDeclaration' && stmt['source'] !== null) {
      if (stmt['exportKind'] === 'type') {
        continue;
      }
      const specifier = getStringLiteralValue(stmt['source']);
      if (specifier === null) {
        continue;
      }
      const specifiers = Array.isArray(stmt['specifiers'])
        ? stmt['specifiers']
        : [];
      const hasRuntimeSpecifier =
        specifiers.length === 0 ||
        specifiers.some(
          (spec) => isAstNode(spec) && spec['exportKind'] !== 'type',
        );
      if (hasRuntimeSpecifier) {
        results.push({ specifier, kind: 'export-named' });
      }
      continue;
    }

    if (stmt.type === 'ExportAllDeclaration') {
      if (stmt['exportKind'] === 'type') {
        continue;
      }
      const specifier = getStringLiteralValue(stmt['source']);
      if (specifier !== null) {
        results.push({ specifier, kind: 'export-all' });
      }
    }
  }

  return results;
}

function extractAllSpecifiersForGraph(program: AstNode): readonly string[] {
  const specifiers = new Set<string>();
  walkAst(program, (node) => {
    if (
      node.type === 'ImportDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportAllDeclaration'
    ) {
      const spec = getStringLiteralValue(node['source']);
      if (spec !== null) {
        specifiers.add(spec);
      }
      return;
    }

    if (node.type === 'ImportExpression') {
      const spec = getStringLiteralValue(node['source']);
      if (spec !== null) {
        specifiers.add(spec);
      }
      return;
    }

    if (node.type === 'CallExpression' && Array.isArray(node['arguments'])) {
      const callee = node['callee'];
      const isRequire =
        isAstNode(callee) &&
        callee.type === 'Identifier' &&
        callee['name'] === 'require';
      if (isRequire && node['arguments'].length >= 1) {
        const spec = getStringLiteralValue(node['arguments'][0]);
        if (spec !== null) {
          specifiers.add(spec);
        }
      }
    }
  });
  return [...specifiers];
}

function extractLazyLoaderCalls(
  filePath: string,
  program: AstNode,
): readonly LazyLoaderCallSite[] {
  const calls: LazyLoaderCallSite[] = [];
  walkAst(program, (node) => {
    if (node.type !== 'CallExpression' || !isAstNode(node['callee'])) {
      return;
    }
    if (
      node['callee'].type !== 'Identifier' ||
      (node['callee']['name'] !== 'createLazyLoader' &&
        node['callee']['name'] !== 'loadLazy')
    ) {
      return;
    }
    const args = Array.isArray(node['arguments']) ? node['arguments'] : [];
    const distPath = args.length >= 1 ? getStringLiteralValue(args[0]) : null;
    let esmImportPath: string | null = null;
    if (args.length >= 2) {
      walkAst(args[1], (inner) => {
        if (inner.type === 'ImportExpression' && esmImportPath === null) {
          esmImportPath = getStringLiteralValue(inner['source']);
        }
      });
    }
    calls.push({
      file: path.relative(REPO_ROOT, filePath),
      calleeName: node['callee']['name'],
      distPath,
      esmImportPath,
    });
  });
  return calls;
}

function walkFiles(
  dir: string,
  predicate: (filePath: string) => boolean,
  out: string[] = [],
): string[] {
  if (!fs.existsSync(dir)) {
    return out;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, predicate, out);
    } else if (entry.isFile() && predicate(fullPath)) {
      out.push(fullPath);
    }
  }
  return out;
}

function isSourceCodeFile(filePath: string): boolean {
  return (
    filePath.endsWith('.ts') ||
    filePath.endsWith('.mts') ||
    filePath.endsWith('.js') ||
    filePath.endsWith('.mjs')
  );
}

function isNonTestSrcFile(filePath: string): boolean {
  if (!filePath.endsWith('.ts')) {
    return false;
  }
  const rel = path.relative(SRC_ROOT, filePath).replaceAll(path.sep, '/');
  return (
    !rel.includes('.spec.') &&
    !rel.includes('/__test__/') &&
    !rel.startsWith('shared/test/')
  );
}

function isTypesOnlySrcFile(filePath: string): boolean {
  const rel = path.relative(SRC_ROOT, filePath).replaceAll(path.sep, '/');
  return (
    rel.endsWith('/types.ts') ||
    rel === 'types.ts' ||
    rel.startsWith('shared/types/')
  );
}

function resolveRelativeSpecifier(
  fromFile: string,
  specifier: string,
): string | null {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
    return null;
  }
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    base.endsWith('.js') ? `${base.slice(0, -3)}.ts` : '',
    `${base}.ts`,
    path.join(base, 'index.ts'),
  ].filter((candidate) => candidate.length > 0);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

interface ZodDefLike {
  readonly type?: string;
  readonly innerType?: ZodSchemaLike;
  readonly in?: ZodSchemaLike;
  readonly out?: ZodSchemaLike;
  readonly schema?: ZodSchemaLike;
  readonly defaultValue?: unknown;
  readonly element?: ZodSchemaLike;
  readonly options?: readonly ZodSchemaLike[];
  readonly left?: ZodSchemaLike;
  readonly right?: ZodSchemaLike;
  readonly valueType?: ZodSchemaLike;
  readonly items?: readonly ZodSchemaLike[];
  readonly rest?: ZodSchemaLike | null;
  readonly shape?: Readonly<Record<string, ZodSchemaLike>>;
}

interface ZodSchemaLike {
  readonly def?: ZodDefLike;
  readonly shape?: Readonly<Record<string, ZodSchemaLike>>;
}

function unwrapToZodObject(schema: z.ZodType): ZodSchemaLike | null {
  let current: ZodSchemaLike | undefined = schema;
  while (current?.def) {
    if (current.def.type === 'object') {
      return current;
    }
    if (current.def.innerType) {
      current = current.def.innerType;
      continue;
    }
    if (current.def.in) {
      current = current.def.in;
      continue;
    }
    if (current.def.schema) {
      current = current.def.schema;
      continue;
    }
    break;
  }
  return null;
}

function extractZodDefault(
  field: ZodSchemaLike,
):
  | { readonly hasDefault: true; readonly value: unknown }
  | { readonly hasDefault: false } {
  let current: ZodSchemaLike | undefined = field;
  while (current?.def) {
    if (current.def.type === 'default' || current.def.type === 'prefault') {
      const raw = current.def.defaultValue;
      return {
        hasDefault: true,
        value: typeof raw === 'function' ? (raw as () => unknown)() : raw,
      };
    }
    if (current.def.innerType) {
      current = current.def.innerType;
      continue;
    }
    if (current.def.in) {
      current = current.def.in;
      continue;
    }
    break;
  }
  return { hasDefault: false };
}

function findWrappedPipeOrTransform(
  schema: ZodSchemaLike | undefined,
): 'pipe' | 'transform' | null {
  let current = schema;
  const visited = new Set<ZodSchemaLike>();
  while (current?.def && !visited.has(current)) {
    visited.add(current);
    if (current.def.type === 'pipe' || current.def.type === 'transform') {
      return current.def.type;
    }
    if (current.def.innerType) {
      current = current.def.innerType;
      continue;
    }
    if (current.def.schema) {
      current = current.def.schema;
      continue;
    }
    break;
  }
  return null;
}

function collectDefaultOverTransformViolations(
  schema: ZodSchemaLike | undefined,
  label: string,
  violations: string[],
  seen: Set<ZodSchemaLike> = new Set(),
): void {
  if (!schema?.def || seen.has(schema)) {
    return;
  }
  seen.add(schema);

  const def = schema.def;
  if (def.type === 'default') {
    const wrapped = findWrappedPipeOrTransform(def.innerType);
    if (wrapped !== null) {
      violations.push(
        `${label}: .default(...) wraps a '${wrapped}' node (use .prefault(...) instead)`,
      );
    }
  }

  if (def.innerType) {
    collectDefaultOverTransformViolations(
      def.innerType,
      label,
      violations,
      seen,
    );
  }
  if (def.in) {
    collectDefaultOverTransformViolations(def.in, label, violations, seen);
  }
  if (def.out) {
    collectDefaultOverTransformViolations(def.out, label, violations, seen);
  }
  if (def.schema) {
    collectDefaultOverTransformViolations(def.schema, label, violations, seen);
  }
  if (def.type === 'object') {
    const shape = schema.shape ?? def.shape;
    if (shape) {
      for (const [key, child] of Object.entries(shape)) {
        collectDefaultOverTransformViolations(
          child,
          `${label}.${key}`,
          violations,
          seen,
        );
      }
    }
  }
  if (def.element) {
    collectDefaultOverTransformViolations(
      def.element,
      `${label}[]`,
      violations,
      seen,
    );
  }
  if (Array.isArray(def.options)) {
    for (let i = 0; i < def.options.length; i += 1) {
      collectDefaultOverTransformViolations(
        def.options[i],
        `${label}|option[${i}]`,
        violations,
        seen,
      );
    }
  }
  if (def.left) {
    collectDefaultOverTransformViolations(
      def.left,
      `${label}&left`,
      violations,
      seen,
    );
  }
  if (def.right) {
    collectDefaultOverTransformViolations(
      def.right,
      `${label}&right`,
      violations,
      seen,
    );
  }
  if (def.valueType) {
    collectDefaultOverTransformViolations(
      def.valueType,
      `${label}.<value>`,
      violations,
      seen,
    );
  }
  if (Array.isArray(def.items)) {
    for (let i = 0; i < def.items.length; i += 1) {
      collectDefaultOverTransformViolations(
        def.items[i],
        `${label}[${i}]`,
        violations,
        seen,
      );
    }
  }
  if (def.rest) {
    collectDefaultOverTransformViolations(
      def.rest,
      `${label}[...rest]`,
      violations,
      seen,
    );
  }
}

function classifyForbiddenStartupImport(spec: string): string | null {
  if (spec.endsWith('/feature.ts') || spec.endsWith('/feature.js')) {
    return `statically imports handler module "${spec}" (must use createLazyLoader)`;
  }
  if (spec.includes('event-engine') && !spec.includes('event-engine-core')) {
    return `statically imports EventEngine runtime "${spec}" (must use createLazyLoader)`;
  }
  if (
    spec === 'azure-devops-node-api' ||
    spec.startsWith('azure-devops-node-api/')
  ) {
    return `statically imports azure-devops-node-api runtime "${spec}" (type-only imports only)`;
  }
  return null;
}

void describe('Category 1 — Lazy Startup & Import-Graph Contract', () => {
  void it('verifies every feature-module.ts transitive static runtime import graph has zero handlers, EventEngine, or SDK runtime imports at any depth', () => {
    const featureDirs = fs
      .readdirSync(FEATURES_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    assert.deepStrictEqual(
      featureDirs,
      [...TOOLSET_NAMES].sort(),
      'Every registered toolset must have a matching directory under src/features/',
    );

    const parseErrors: string[] = [];
    const violations: string[] = [];
    const parsedCache = new Map<
      string,
      { readonly program: AstNode; readonly errors: readonly string[] }
    >();
    const allTransitiveFiles = new Set<string>();

    const getParsed = (filePath: string) => {
      const cached = parsedCache.get(filePath);
      if (cached) {
        return cached;
      }
      const parsed = parseSourceFile(filePath);
      parsedCache.set(filePath, parsed);
      parseErrors.push(...parsed.errors);
      return parsed;
    };

    for (const dir of featureDirs) {
      const modulePath = path.join(FEATURES_ROOT, dir, 'feature-module.ts');
      const indexPath = path.join(FEATURES_ROOT, dir, 'index.ts');
      assert.ok(
        fs.existsSync(modulePath),
        `Missing feature-module.ts for toolset ${dir}`,
      );
      assert.ok(
        fs.existsSync(indexPath),
        `Missing index.ts for toolset ${dir}`,
      );

      getParsed(indexPath);

      const relModule = path.relative(REPO_ROOT, modulePath);
      const visited = new Set<string>();
      const queue: Array<{ readonly file: string; readonly chain: string }> = [
        { file: modulePath, chain: relModule },
      ];

      while (queue.length > 0) {
        const current = queue.shift();
        if (!current || visited.has(current.file)) {
          continue;
        }
        visited.add(current.file);
        allTransitiveFiles.add(current.file);

        const parsed = getParsed(current.file);
        const runtimeImports = extractStaticRuntimeImports(parsed.program);
        for (const imp of runtimeImports) {
          const spec = imp.specifier;
          const forbiddenReason = classifyForbiddenStartupImport(spec);
          if (forbiddenReason !== null) {
            violations.push(`${current.chain}: ${forbiddenReason}`);
          }
          const resolved = resolveRelativeSpecifier(current.file, spec);
          if (resolved && !visited.has(resolved)) {
            const relNext = path.relative(REPO_ROOT, resolved);
            queue.push({
              file: resolved,
              chain: `${current.chain} -> ${relNext}`,
            });
          }
        }
      }
    }

    assert.ok(
      allTransitiveFiles.size >= 50,
      `Expected transitive static runtime graph across 13 feature modules to visit at least 50 files, visited ${allTransitiveFiles.size}`,
    );
    assert.deepStrictEqual(parseErrors, [], 'Feature files must parse cleanly');
    assert.deepStrictEqual(
      violations,
      [],
      `Found eager startup import violations:\n${violations.join('\n')}`,
    );
  });

  void it('verifies compiled dist/server-core.js cold-import plus loadFeatureModules(all toolsets) loads zero forbidden runtime modules', (t) => {
    const distServerCorePath = path.join(REPO_ROOT, 'dist', 'server-core.js');
    if (!fs.existsSync(distServerCorePath)) {
      t.skip('dist/server-core.js is not built yet');
      return;
    }

    const probeScript = [
      '(async () => {',
      "  require('./dist/server-core.js');",
      "  const { loadFeatureModules } = require('./dist/features/toolset-loader.js');",
      "  const { TOOLSET_NAMES } = require('./dist/shared/config/tool-filter.js');",
      '  const modules = await loadFeatureModules(TOOLSET_NAMES);',
      '  const loaded = Object.keys(require.cache);',
      '  process.stdout.write(JSON.stringify({ moduleCount: modules.length, loaded }));',
      '})().catch((err) => {',
      '  console.error(err);',
      '  process.exit(1);',
      '});',
    ].join('\n');

    const raw = execFileSync(process.execPath, ['-e', probeScript], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    const parsed = JSON.parse(raw) as {
      readonly moduleCount: number;
      readonly loaded: readonly string[];
    };

    assert.strictEqual(
      parsed.moduleCount,
      TOOLSET_NAMES.length,
      `Expected all ${TOOLSET_NAMES.length} compiled toolset modules to load`,
    );
    assert.ok(
      parsed.loaded.length > 0,
      'Expected cold dist require.cache to record loaded modules',
    );

    const forbidden = parsed.loaded.filter((modPath) => {
      const normalized = modPath.replaceAll(path.sep, '/');
      if (normalized.includes('/node_modules/azure-devops-node-api/')) {
        return true;
      }
      if (
        normalized.includes('/dist/shared/events/event-engine') &&
        !normalized.includes('/dist/shared/events/event-engine-core')
      ) {
        return true;
      }
      if (/\/dist\/features\/.*\/feature\.js$/.test(normalized)) {
        return true;
      }
      return false;
    });

    assert.deepStrictEqual(
      forbidden,
      [],
      `Cold dist/ startup loaded forbidden runtime modules:\n${forbidden.join('\n')}`,
    );
  });

  void it('verifies every createLazyLoader and loadLazy relative path across src/ uses explicit extensions and resolves to an existing .ts file on disk', () => {
    const srcFiles = walkFiles(SRC_ROOT, isNonTestSrcFile).filter(
      (filePath) =>
        path.relative(REPO_ROOT, filePath).replaceAll(path.sep, '/') !==
        'src/shared/lazy-load.ts',
    );
    const allCalls: LazyLoaderCallSite[] = [];
    const errors: string[] = [];

    for (const filePath of srcFiles) {
      const { program, errors: parseErrors } = parseSourceFile(filePath);
      errors.push(...parseErrors);
      const calls = extractLazyLoaderCalls(filePath, program);
      allCalls.push(...calls);

      for (const call of calls) {
        if (call.esmImportPath !== null) {
          if (
            call.esmImportPath.startsWith('./') ||
            call.esmImportPath.startsWith('../')
          ) {
            if (!call.esmImportPath.endsWith('.ts')) {
              errors.push(
                `${call.file}: ${call.calleeName} ESM import "${call.esmImportPath}" must have an explicit .ts extension`,
              );
            } else {
              const resolvedEsm = path.resolve(
                path.dirname(filePath),
                call.esmImportPath,
              );
              if (!fs.existsSync(resolvedEsm)) {
                errors.push(
                  `${call.file}: ${call.calleeName} ESM import "${call.esmImportPath}" does not exist on disk (${path.relative(REPO_ROOT, resolvedEsm)})`,
                );
              }
              if (
                call.distPath !== null &&
                (call.distPath.startsWith('./') ||
                  call.distPath.startsWith('../'))
              ) {
                if (!call.distPath.endsWith('.js')) {
                  errors.push(
                    `${call.file}: ${call.calleeName} CJS dist path "${call.distPath}" must have an explicit .js extension`,
                  );
                } else {
                  const expectedSrcFromDist = path.resolve(
                    SRC_ROOT,
                    `${call.distPath.slice(0, -3)}.ts`,
                  );
                  if (expectedSrcFromDist !== resolvedEsm) {
                    errors.push(
                      `${call.file}: ${call.calleeName} dist path "${call.distPath}" maps to ${path.relative(REPO_ROOT, expectedSrcFromDist)}, but ESM import resolves to ${path.relative(REPO_ROOT, resolvedEsm)}`,
                    );
                  }
                }
              }
            }
          }
        } else {
          errors.push(
            `${call.file}: ${call.calleeName} call is missing a static literal dynamic import() specifier`,
          );
        }
      }
    }

    assert.ok(
      allCalls.length >= 100,
      `Expected at least 100 lazy loader sites across src/, found ${allCalls.length}`,
    );
    assert.deepStrictEqual(
      errors,
      [],
      `Lazy loader path resolution violations:\n${errors.join('\n')}`,
    );
  });

  void it('verifies all 106 tools expose valid AJV Draft-07 inputSchema, valid object-rooted outputSchema, description, and annotations before any handler runs', async () => {
    const modules = await loadFeatureModules(TOOLSET_NAMES);
    const tools = modules.flatMap((mod) => mod.tools);

    assert.strictEqual(
      tools.length,
      106,
      `Expected 106 registered tools across all 13 toolsets, found ${tools.length}`,
    );

    const ajv = new Ajv({ strict: false, allErrors: true, logger: false });
    const seenNames = new Set<string>();
    const failures: string[] = [];

    for (const tool of tools) {
      if (seenNames.has(tool.name)) {
        failures.push(`Duplicate tool name: ${tool.name}`);
      }
      seenNames.add(tool.name);

      const def = tool.toDefinition();

      if (
        typeof def.description !== 'string' ||
        def.description.trim().length === 0
      ) {
        failures.push(`${tool.name}: description must be non-empty`);
      }

      if (
        !def.annotations ||
        typeof def.annotations.title !== 'string' ||
        def.annotations.title.trim().length === 0 ||
        typeof def.annotations.readOnlyHint !== 'boolean' ||
        typeof def.annotations.destructiveHint !== 'boolean' ||
        typeof def.annotations.idempotentHint !== 'boolean' ||
        typeof def.annotations.openWorldHint !== 'boolean'
      ) {
        failures.push(`${tool.name}: incomplete MCP tool annotations`);
      }

      try {
        ajv.compile(def.inputSchema);
      } catch (error) {
        failures.push(
          `${tool.name}: inputSchema failed AJV Draft-07 compile: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      if (!def.outputSchema) {
        failures.push(`${tool.name}: missing outputSchema`);
      } else {
        if (def.outputSchema['type'] !== 'object') {
          failures.push(
            `${tool.name}: outputSchema root type must be "object", got ${String(def.outputSchema['type'])}`,
          );
        }
        try {
          ajv.compile(def.outputSchema);
        } catch (error) {
          failures.push(
            `${tool.name}: outputSchema failed AJV Draft-07 compile: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }

    assert.deepStrictEqual(
      failures,
      [],
      `Tool metadata/schema contract violations:\n${failures.join('\n')}`,
    );
  });
});

void describe('Category 1 — Dead-File & Config Hygiene Guardrail', () => {
  void it('verifies every non-test, non-types .ts file in src/ is reachable from production entrypoints (except explicit test/barrel allowlist)', () => {
    const srcFiles = walkFiles(SRC_ROOT, (f) => f.endsWith('.ts'));
    const specFilesInSrc = srcFiles.filter((f) => f.includes('.spec.'));
    const testFiles = walkFiles(
      path.join(REPO_ROOT, 'tests'),
      isSourceCodeFile,
    );
    const scriptFiles = walkFiles(
      path.join(REPO_ROOT, 'scripts'),
      isSourceCodeFile,
    );

    const walkReachable = (entrypoints: readonly string[]): Set<string> => {
      const visited = new Set<string>();
      const queue = [...entrypoints];
      while (queue.length > 0) {
        const current = queue.pop();
        if (!current || visited.has(current)) {
          continue;
        }
        visited.add(current);
        const { program } = parseSourceFile(current);
        for (const spec of extractAllSpecifiersForGraph(program)) {
          const resolved = resolveRelativeSpecifier(current, spec);
          if (resolved && !visited.has(resolved)) {
            queue.push(resolved);
          }
        }
      }
      return visited;
    };

    const productionEntrypoints = [
      path.join(SRC_ROOT, 'index.ts'),
      path.join(SRC_ROOT, 'server.ts'),
      path.join(SRC_ROOT, 'server-core.ts'),
      path.join(FEATURES_ROOT, 'toolset-loader.ts'),
    ].filter((filePath) => fs.existsSync(filePath));

    const testAndScriptEntrypoints = [
      path.join(REPO_ROOT, 'oxlint.config.mts'),
      ...specFilesInSrc,
      ...testFiles,
      ...scriptFiles,
    ].filter((filePath) => fs.existsSync(filePath));

    const productionReachable = walkReachable(productionEntrypoints);
    const testReachable = walkReachable(testAndScriptEntrypoints);

    const TEST_OR_BARREL_ALLOWLIST = new Set([
      'src/shared/events/index.ts',
      'src/shared/pure-core-manifest.ts',
    ]);

    const productionCandidates = srcFiles.filter(
      (f) => isNonTestSrcFile(f) && !isTypesOnlySrcFile(f),
    );

    const unreachableFromProduction = productionCandidates
      .filter((f) => !productionReachable.has(f))
      .map((f) => path.relative(REPO_ROOT, f).replaceAll(path.sep, '/'))
      .filter((rel) => !TEST_OR_BARREL_ALLOWLIST.has(rel))
      .sort();

    assert.deepStrictEqual(
      unreachableFromProduction,
      [],
      `Found dead production files in src/ not reachable from production entrypoints:\n${unreachableFromProduction.join('\n')}`,
    );

    const staleAllowlistEntries: string[] = [];
    for (const rel of TEST_OR_BARREL_ALLOWLIST) {
      const abs = path.join(REPO_ROOT, rel);
      if (!fs.existsSync(abs)) {
        staleAllowlistEntries.push(`${rel}: file does not exist`);
      } else if (productionReachable.has(abs)) {
        staleAllowlistEntries.push(
          `${rel}: now reachable from production; remove from TEST_OR_BARREL_ALLOWLIST`,
        );
      } else if (!testReachable.has(abs)) {
        staleAllowlistEntries.push(
          `${rel}: not reachable from tests or scripts either`,
        );
      }
    }

    assert.deepStrictEqual(
      staleAllowlistEntries,
      [],
      `Stale TEST_OR_BARREL_ALLOWLIST entries:\n${staleAllowlistEntries.join('\n')}`,
    );
  });

  void it('verifies package.json has no dead top-level release-please key and .github/release-please-config.json owns manifest mode', () => {
    const pkgPath = path.join(REPO_ROOT, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<
      string,
      unknown
    >;

    assert.strictEqual(
      Object.hasOwn(pkg, 'release-please'),
      false,
      'package.json must not contain a dead top-level "release-please" config key',
    );

    const rpConfigPath = path.join(
      REPO_ROOT,
      '.github',
      'release-please-config.json',
    );
    assert.ok(
      fs.existsSync(rpConfigPath),
      '.github/release-please-config.json must exist to own manifest mode',
    );
    const rpConfig = JSON.parse(
      fs.readFileSync(rpConfigPath, 'utf8'),
    ) as Record<string, unknown>;
    assert.ok(
      typeof rpConfig['packages'] === 'object' && rpConfig['packages'] !== null,
      '.github/release-please-config.json must declare a "packages" map',
    );
  });
});

void describe('Category 1 — Breaking Schema-Default & Output-Contract Pinning', () => {
  void it('pins critical behavioral defaults and pagination bounds across key tools', async () => {
    const modules = await loadFeatureModules(TOOLSET_NAMES);
    const byName = new Map(
      modules.flatMap((mod) => mod.tools).map((tool) => [tool.name, tool]),
    );

    const getProps = (
      toolName: string,
    ): Readonly<Record<string, Record<string, unknown>>> => {
      const tool = byName.get(toolName);
      assert.ok(tool, `Expected tool ${toolName} to be registered`);
      const def = tool.toDefinition();
      return (def.inputSchema['properties'] ?? {}) as Record<
        string,
        Record<string, unknown>
      >;
    };

    const searchCodeProps = getProps('search_code');
    assert.strictEqual(searchCodeProps['includeContent']?.['default'], true);
    assert.strictEqual(searchCodeProps['includeSnippet']?.['default'], true);
    assert.strictEqual(searchCodeProps['top']?.['default'], 100);
    assert.strictEqual(searchCodeProps['top']?.['minimum'], 1);
    assert.strictEqual(searchCodeProps['top']?.['maximum'], 1000);
    assert.strictEqual(searchCodeProps['skip']?.['default'], 0);
    assert.strictEqual(searchCodeProps['skip']?.['minimum'], 0);

    const searchCommitsProps = getProps('search_commits');
    assert.strictEqual(searchCommitsProps['top']?.['default'], 25);
    assert.strictEqual(searchCommitsProps['top']?.['minimum'], 1);
    assert.strictEqual(searchCommitsProps['top']?.['maximum'], 1000);
    assert.strictEqual(searchCommitsProps['skip']?.['default'], 0);
    assert.strictEqual(searchCommitsProps['includeFacets']?.['default'], false);

    const searchWikiProps = getProps('search_wiki');
    assert.strictEqual(searchWikiProps['top']?.['default'], 100);
    assert.strictEqual(searchWikiProps['top']?.['minimum'], 1);
    assert.strictEqual(searchWikiProps['top']?.['maximum'], 1000);
    assert.strictEqual(searchWikiProps['skip']?.['default'], 0);
    assert.strictEqual(searchWikiProps['includeFacets']?.['default'], true);

    const searchWorkItemsProps = getProps('search_work_items');
    assert.strictEqual(searchWorkItemsProps['top']?.['default'], 100);
    assert.strictEqual(searchWorkItemsProps['top']?.['minimum'], 1);
    assert.strictEqual(searchWorkItemsProps['top']?.['maximum'], 1000);
    assert.strictEqual(searchWorkItemsProps['skip']?.['default'], 0);
    assert.strictEqual(
      searchWorkItemsProps['includeFacets']?.['default'],
      true,
    );

    const listMyWorkItemsProps = getProps('list_my_work_items');
    assert.strictEqual(listMyWorkItemsProps['mode']?.['default'], 'assigned');
    assert.strictEqual(listMyWorkItemsProps['top']?.['default'], 50);
    assert.strictEqual(listMyWorkItemsProps['top']?.['minimum'], 1);
    assert.strictEqual(listMyWorkItemsProps['top']?.['maximum'], 200);
    assert.strictEqual(listMyWorkItemsProps['skip']?.['default'], 0);
    assert.strictEqual(listMyWorkItemsProps['skip']?.['minimum'], 0);

    const listWorkItemsTool = byName.get('list_work_items');
    assert.ok(listWorkItemsTool, 'Expected list_work_items to be registered');
    const listWorkItemsDef = listWorkItemsTool.toDefinition();
    const listWorkItemsProps = (listWorkItemsDef.inputSchema['properties'] ??
      {}) as Record<string, Record<string, unknown>>;
    const listWorkItemsRequired = new Set(
      Array.isArray(listWorkItemsDef.inputSchema['required'])
        ? (listWorkItemsDef.inputSchema['required'] as string[])
        : [],
    );
    assert.strictEqual(listWorkItemsProps['top']?.['type'], 'number');
    assert.strictEqual(listWorkItemsProps['skip']?.['type'], 'number');
    assert.strictEqual(listWorkItemsRequired.has('top'), false);
    assert.strictEqual(listWorkItemsRequired.has('skip'), false);

    const getPipelineRunProps = getProps('get_pipeline_run');
    assert.strictEqual(
      getPipelineRunProps['includeArtifactFiles']?.['default'],
      false,
    );

    const listPipelineRunsProps = getProps('list_pipeline_runs');
    assert.strictEqual(listPipelineRunsProps['top']?.['default'], 50);
    assert.strictEqual(listPipelineRunsProps['top']?.['minimum'], 1);
    assert.strictEqual(listPipelineRunsProps['top']?.['maximum'], 100);
    assert.strictEqual(
      listPipelineRunsProps['orderBy']?.['default'],
      'createdDate desc',
    );
  });

  void it('verifies every tool field with a Zod .default(...) or .prefault(...) emits a matching JSON Schema default, stays optional, and never wraps pipe/transform in .default(...)', async () => {
    const modules = await loadFeatureModules(TOOLSET_NAMES);
    const tools = modules.flatMap((mod) => mod.tools);

    let checkedDefaults = 0;
    const checkedFields = new Set<string>();
    const mismatches: string[] = [];
    const defaultOverTransformViolations: string[] = [];

    for (const tool of tools) {
      collectDefaultOverTransformViolations(
        tool.schema,
        tool.name,
        defaultOverTransformViolations,
      );

      const obj = unwrapToZodObject(tool.schema);
      assert.ok(
        obj?.shape,
        `${tool.name}: expected root input schema to unwrap to a ZodObject`,
      );
      const def = tool.toDefinition();
      const props = (def.inputSchema['properties'] ?? {}) as Record<
        string,
        Record<string, unknown>
      >;
      const required = new Set(
        Array.isArray(def.inputSchema['required'])
          ? (def.inputSchema['required'] as string[])
          : [],
      );

      for (const [key, fieldSchema] of Object.entries(obj.shape)) {
        const zodDefault = extractZodDefault(fieldSchema);
        if (!zodDefault.hasDefault) {
          continue;
        }
        checkedDefaults += 1;
        checkedFields.add(`${tool.name}.${key}`);

        if (required.has(key)) {
          mismatches.push(
            `${tool.name}.${key}: has Zod default/prefault(${JSON.stringify(zodDefault.value)}) but is marked required in inputSchema`,
          );
        }

        const jsonProp = props[key];
        const jsonDefault = jsonProp ? jsonProp['default'] : undefined;
        if (JSON.stringify(jsonDefault) !== JSON.stringify(zodDefault.value)) {
          mismatches.push(
            `${tool.name}.${key}: Zod default is ${JSON.stringify(zodDefault.value)}, but JSON Schema emitted default=${JSON.stringify(jsonDefault)}`,
          );
        }
      }
    }

    assert.ok(
      checkedDefaults >= 74,
      `Expected at least 74 Zod .default(...)/.prefault(...) fields across 106 tools, checked ${checkedDefaults}`,
    );
    for (const expectedPrefaultField of [
      'get_file_content.path',
      'get_repository_tree.path',
      'create_wiki.mappedPath',
      'create_wiki_page.pagePath',
    ]) {
      assert.ok(
        checkedFields.has(expectedPrefaultField),
        `Expected .prefault(...) field ${expectedPrefaultField} to be actively verified`,
      );
    }
    assert.deepStrictEqual(
      mismatches,
      [],
      `Zod default/prefault vs JSON Schema default mismatches:\n${mismatches.join('\n')}`,
    );
    assert.deepStrictEqual(
      defaultOverTransformViolations,
      [],
      `Found Zod .default(...) wrapping pipe/transform nodes across tool schemas:\n${defaultOverTransformViolations.join('\n')}`,
    );
  });
});
