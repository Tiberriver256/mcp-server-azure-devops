import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { PureCoreExternalImportPolicy } from './pure-core-manifest.ts';
import {
  PURE_CORE_ALLOWED_EXTERNAL_IMPORTS,
  PURE_CORE_FORBIDDEN_GLOBALS,
  PURE_CORE_FORBIDDEN_LOCAL_MODULES,
  PURE_CORE_FORBIDDEN_OXLINT_PATHS,
  PURE_CORE_FORBIDDEN_PROPERTIES,
  PURE_CORE_MODULES,
  toPureCoreLocalOxlintPattern,
} from './pure-core-manifest.ts';

export { PURE_CORE_MODULES };

const REPO_ROOT = process.cwd();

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

const requireFromRepo = createRequire(
  pathToFileURL(path.join(REPO_ROOT, 'package.json')),
);
const { parseSync, visitorKeys } = requireFromRepo(
  'oxc-parser',
) as OxcParserApi;

const FORBIDDEN_LOCAL_SUFFIXES: ReadonlySet<string> = new Set(
  PURE_CORE_FORBIDDEN_LOCAL_MODULES,
);

const ALLOWED_EXTERNAL_IMPORTS: ReadonlyMap<
  string,
  PureCoreExternalImportPolicy
> = new Map(Object.entries(PURE_CORE_ALLOWED_EXTERNAL_IMPORTS));

const FORBIDDEN_GLOBAL_IDENTIFIERS: ReadonlySet<string> = new Set(
  PURE_CORE_FORBIDDEN_GLOBALS,
);

const FORBIDDEN_DESTRUCTURED_PROPERTY_KEYS: ReadonlySet<string> = new Set([
  'constructor',
  'require',
  'createRequire',
  'allocUnsafe',
  'allocUnsafeSlow',
  'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors',
]);

const TYPE_ONLY_CHILD_KEYS: ReadonlySet<string> = new Set([
  'typeAnnotation',
  'typeParameters',
  'typeArguments',
  'returnType',
  'superTypeArguments',
  'implements',
]);

const TS_RUNTIME_EXPRESSION_WRAPPERS: ReadonlySet<string> = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
]);

type AstNode = Record<string, unknown> & { readonly type: string };

export interface RuntimeImport {
  readonly specifier: string;
  readonly kind: 'import' | 'export-named' | 'export-all' | 'side-effect';
  readonly hasDefault: boolean;
  readonly hasNamespace: boolean;
  readonly namedBindings: readonly string[];
}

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

function getExportedOrImportedName(node: unknown): string | null {
  if (!isAstNode(node)) {
    return null;
  }
  if (node.type === 'Identifier' && typeof node['name'] === 'string') {
    return node['name'];
  }
  if (node.type === 'Literal' && typeof node['value'] === 'string') {
    return node['value'];
  }
  return null;
}

function unwrapRuntimeExpression(node: unknown): AstNode | null {
  let current = node;
  while (isAstNode(current)) {
    if (
      current.type === 'ChainExpression' ||
      current.type === 'ParenthesizedExpression' ||
      TS_RUNTIME_EXPRESSION_WRAPPERS.has(current.type)
    ) {
      current = current['expression'];
      continue;
    }
    return current;
  }
  return null;
}

function getStaticMemberPropertyName(member: AstNode): string | null {
  if (member['computed'] === true) {
    return getStringLiteralValue(unwrapRuntimeExpression(member['property']));
  }
  if (
    isAstNode(member['property']) &&
    member['property'].type === 'Identifier'
  ) {
    return typeof member['property']['name'] === 'string'
      ? member['property']['name']
      : null;
  }
  return null;
}

function getStaticPropertyKeyName(prop: AstNode): string | null {
  if (prop['computed'] === true) {
    return getStringLiteralValue(unwrapRuntimeExpression(prop['key']));
  }
  if (isAstNode(prop['key']) && prop['key'].type === 'Identifier') {
    return typeof prop['key']['name'] === 'string' ? prop['key']['name'] : null;
  }
  return getStringLiteralValue(prop['key']);
}

function collectPatternBindings(pattern: unknown, target: Set<string>): void {
  if (!isAstNode(pattern)) {
    return;
  }
  switch (pattern.type) {
    case 'Identifier':
      if (typeof pattern['name'] === 'string') {
        target.add(pattern['name']);
      }
      return;
    case 'AssignmentPattern':
      collectPatternBindings(pattern['left'], target);
      return;
    case 'RestElement':
      collectPatternBindings(pattern['argument'], target);
      return;
    case 'TSParameterProperty':
      collectPatternBindings(pattern['parameter'], target);
      return;
    case 'ArrayPattern':
      if (Array.isArray(pattern['elements'])) {
        for (const el of pattern['elements']) {
          collectPatternBindings(el, target);
        }
      }
      return;
    case 'ObjectPattern':
      if (Array.isArray(pattern['properties'])) {
        for (const prop of pattern['properties']) {
          if (!isAstNode(prop)) {
            continue;
          }
          if (prop.type === 'RestElement') {
            collectPatternBindings(prop['argument'], target);
          } else if (prop.type === 'Property') {
            collectPatternBindings(prop['value'], target);
          }
        }
      }
      return;
    default:
      return;
  }
}

function collectStatementScopeBindings(
  statements: readonly unknown[],
  target: Set<string>,
): void {
  for (const stmt of statements) {
    if (!isAstNode(stmt)) {
      continue;
    }
    if (stmt['declare'] === true) {
      continue;
    }
    if (
      stmt.type === 'VariableDeclaration' &&
      Array.isArray(stmt['declarations'])
    ) {
      for (const decl of stmt['declarations']) {
        if (isAstNode(decl)) {
          collectPatternBindings(decl['id'], target);
        }
      }
    } else if (
      (stmt.type === 'FunctionDeclaration' ||
        stmt.type === 'ClassDeclaration') &&
      isAstNode(stmt['id']) &&
      stmt['id'].type === 'Identifier' &&
      typeof stmt['id']['name'] === 'string'
    ) {
      target.add(stmt['id']['name']);
    } else if (
      stmt.type === 'ImportDeclaration' &&
      stmt['importKind'] !== 'type' &&
      Array.isArray(stmt['specifiers'])
    ) {
      for (const spec of stmt['specifiers']) {
        if (!isAstNode(spec)) {
          continue;
        }
        if (spec.type === 'ImportSpecifier' && spec['importKind'] === 'type') {
          continue;
        }
        if (
          isAstNode(spec['local']) &&
          spec['local'].type === 'Identifier' &&
          typeof spec['local']['name'] === 'string'
        ) {
          target.add(spec['local']['name']);
        }
      }
    } else if (
      stmt.type === 'ExportNamedDeclaration' &&
      stmt['exportKind'] !== 'type' &&
      isAstNode(stmt['declaration'])
    ) {
      collectStatementScopeBindings([stmt['declaration']], target);
    } else if (
      stmt.type === 'ExportDefaultDeclaration' &&
      isAstNode(stmt['declaration'])
    ) {
      collectStatementScopeBindings([stmt['declaration']], target);
    }
  }
}

function parseProgram(
  fileLabel: string,
  source: string,
): { readonly program: AstNode; readonly parseErrors: readonly string[] } {
  const parsed = parseSync(fileLabel, source, { lang: 'ts' });
  const parseErrors = parsed.errors.map(
    (err) => `${fileLabel}: parse error: ${err.message}`,
  );
  return {
    program: parsed.program as AstNode,
    parseErrors,
  };
}

function extractRuntimeImportsFromProgram(
  program: AstNode,
): readonly RuntimeImport[] {
  const results: RuntimeImport[] = [];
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
        results.push({
          specifier,
          kind: 'side-effect',
          hasDefault: false,
          hasNamespace: false,
          namedBindings: [],
        });
        continue;
      }
      let hasDefault = false;
      let hasNamespace = false;
      const namedBindings: string[] = [];
      let runtimeCount = 0;

      for (const spec of specifiers) {
        if (!isAstNode(spec)) {
          continue;
        }
        if (spec.type === 'ImportDefaultSpecifier') {
          hasDefault = true;
          runtimeCount += 1;
        } else if (spec.type === 'ImportNamespaceSpecifier') {
          hasNamespace = true;
          runtimeCount += 1;
        } else if (spec.type === 'ImportSpecifier') {
          if (spec['importKind'] === 'type') {
            continue;
          }
          runtimeCount += 1;
          const importedName = getExportedOrImportedName(spec['imported']);
          if (importedName === 'default') {
            hasDefault = true;
          } else if (importedName !== null) {
            namedBindings.push(importedName);
          }
        }
      }

      if (runtimeCount > 0) {
        results.push({
          specifier,
          kind: 'import',
          hasDefault,
          hasNamespace,
          namedBindings,
        });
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
      if (specifiers.length === 0) {
        results.push({
          specifier,
          kind: 'side-effect',
          hasDefault: false,
          hasNamespace: false,
          namedBindings: [],
        });
        continue;
      }
      let hasDefault = false;
      const namedBindings: string[] = [];
      let runtimeCount = 0;

      for (const spec of specifiers) {
        if (!isAstNode(spec) || spec['exportKind'] === 'type') {
          continue;
        }
        runtimeCount += 1;
        const localName = getExportedOrImportedName(spec['local']);
        if (localName === 'default') {
          hasDefault = true;
        } else if (localName !== null) {
          namedBindings.push(localName);
        }
      }

      if (runtimeCount > 0) {
        results.push({
          specifier,
          kind: 'export-named',
          hasDefault,
          hasNamespace: false,
          namedBindings,
        });
      }
      continue;
    }

    if (stmt.type === 'ExportAllDeclaration') {
      if (stmt['exportKind'] === 'type') {
        continue;
      }
      const specifier = getStringLiteralValue(stmt['source']);
      if (specifier !== null) {
        results.push({
          specifier,
          kind: 'export-all',
          hasDefault: false,
          hasNamespace: true,
          namedBindings: [],
        });
      }
      continue;
    }

    if (
      stmt.type === 'TSImportEqualsDeclaration' &&
      stmt['importKind'] !== 'type' &&
      isAstNode(stmt['moduleReference']) &&
      stmt['moduleReference'].type === 'TSExternalModuleReference'
    ) {
      const specifier = getStringLiteralValue(
        stmt['moduleReference']['expression'],
      );
      if (specifier !== null) {
        results.push({
          specifier,
          kind: 'import',
          hasDefault: true,
          hasNamespace: true,
          namedBindings: [],
        });
      }
    }
  }

  return results;
}

/**
 * Extract all runtime ESM `import` / `export ... from` specifiers using the
 * real `oxc-parser` AST (erased `import type` and `export type` declarations
 * are skipped).
 */
export function extractRuntimeImports(
  source: string,
  fileLabel = 'virtual.ts',
): readonly RuntimeImport[] {
  const { program } = parseProgram(fileLabel, source);
  return extractRuntimeImportsFromProgram(program);
}

function isRelativeLocalSpecifier(specifier: string): boolean {
  return specifier.startsWith('./') || specifier.startsWith('../');
}

function isUnboundIdentifier(
  node: AstNode | null,
  name: string,
  isBound: (ident: string) => boolean,
): boolean {
  return (
    node !== null &&
    node.type === 'Identifier' &&
    node['name'] === name &&
    !isBound(name)
  );
}

/**
 * Audit a single source string for direct purity violations using the real
 * `oxc-parser` AST: fail-closed external runtime imports, dynamic `import()`,
 * `require()`, indirect `.constructor` calls, positive structural allowlists
 * for `Date` and `Math`, and unbound I/O or ambient global references.
 */
export function findDirectPurityViolations(
  fileLabel: string,
  source: string,
): readonly string[] {
  const { program, parseErrors } = parseProgram(fileLabel, source);
  const violations: string[] = [...parseErrors];

  const runtimeImports = extractRuntimeImportsFromProgram(program);
  for (const imp of runtimeImports) {
    if (isRelativeLocalSpecifier(imp.specifier)) {
      continue;
    }
    const policy = ALLOWED_EXTERNAL_IMPORTS.get(imp.specifier);
    if (policy === undefined) {
      violations.push(
        `${fileLabel}: forbidden external runtime import "${imp.specifier}" (not in PURE_CORE_ALLOWED_EXTERNAL_IMPORTS)`,
      );
      continue;
    }
    if (imp.kind === 'side-effect') {
      violations.push(
        `${fileLabel}: forbidden side-effect import from "${imp.specifier}"`,
      );
      continue;
    }
    if (policy.allowedNamedBindings === '*') {
      continue;
    }
    const allowedBindings = new Set(policy.allowedNamedBindings);
    if (imp.kind === 'export-all') {
      violations.push(
        `${fileLabel}: forbidden wildcard re-export from "${imp.specifier}"`,
      );
    } else {
      if (imp.hasDefault) {
        violations.push(
          `${fileLabel}: forbidden default import from "${imp.specifier}"`,
        );
      }
      if (imp.hasNamespace) {
        violations.push(
          `${fileLabel}: forbidden namespace import from "${imp.specifier}"`,
        );
      }
      for (const binding of imp.namedBindings) {
        if (!allowedBindings.has(binding)) {
          violations.push(
            `${fileLabel}: forbidden import binding "${binding}" from "${imp.specifier}"`,
          );
        }
      }
    }
  }

  const scopes: Set<string>[] = [];

  function isBound(name: string): boolean {
    for (let i = scopes.length - 1; i >= 0; i -= 1) {
      if (scopes[i]?.has(name)) {
        return true;
      }
    }
    return false;
  }

  function pushScope(initial?: Set<string>): Set<string> {
    const scope = initial ?? new Set<string>();
    scopes.push(scope);
    return scope;
  }

  function popScope(): void {
    scopes.pop();
  }

  function visitPattern(node: unknown, isBinding: boolean): void {
    if (!isAstNode(node)) {
      return;
    }
    if (Array.isArray(node['decorators'])) {
      for (const dec of node['decorators']) {
        visitNode(dec);
      }
    }
    switch (node.type) {
      case 'Identifier':
        if (!isBinding) {
          visitNode(node);
        }
        return;
      case 'AssignmentPattern':
        visitPattern(node['left'], isBinding);
        visitNode(node['right']);
        return;
      case 'RestElement':
        visitPattern(node['argument'], isBinding);
        return;
      case 'TSParameterProperty':
        visitPattern(node['parameter'], isBinding);
        return;
      case 'ArrayPattern':
        if (Array.isArray(node['elements'])) {
          for (const el of node['elements']) {
            visitPattern(el, isBinding);
          }
        }
        return;
      case 'ObjectPattern':
        if (Array.isArray(node['properties'])) {
          for (const prop of node['properties']) {
            if (!isAstNode(prop)) {
              continue;
            }
            if (prop.type === 'RestElement') {
              visitPattern(prop['argument'], isBinding);
            } else if (prop.type === 'Property') {
              const keyName = getStaticPropertyKeyName(prop);
              if (
                keyName !== null &&
                FORBIDDEN_DESTRUCTURED_PROPERTY_KEYS.has(keyName)
              ) {
                violations.push(
                  `${fileLabel}: forbidden destructured property "${keyName}"`,
                );
              }
              if (prop['computed'] === true) {
                visitNode(prop['key']);
              }
              visitPattern(prop['value'], isBinding);
            }
          }
        }
        return;
      default:
        visitNode(node);
    }
  }

  function visitChildrenFallback(node: AstNode): void {
    const keys = visitorKeys[node.type];
    if (!keys) {
      return;
    }
    for (const key of keys) {
      if (TYPE_ONLY_CHILD_KEYS.has(key)) {
        continue;
      }
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          visitNode(item);
        }
      } else {
        visitNode(child);
      }
    }
  }

  function visitNode(raw: unknown): void {
    if (!isAstNode(raw)) {
      return;
    }
    const node = raw;

    if (node['declare'] === true) {
      return;
    }

    if (node.type.startsWith('TS')) {
      if (TS_RUNTIME_EXPRESSION_WRAPPERS.has(node.type)) {
        visitNode(node['expression']);
        return;
      }
      if (node.type === 'TSExportAssignment') {
        visitNode(node['expression']);
        return;
      }
      if (
        node.type === 'TSImportEqualsDeclaration' &&
        node['importKind'] !== 'type' &&
        isAstNode(node['moduleReference']) &&
        node['moduleReference'].type === 'TSExternalModuleReference'
      ) {
        violations.push(`${fileLabel}: forbidden TypeScript require() import`);
        return;
      }
      if (node.type === 'TSParameterProperty') {
        if (Array.isArray(node['decorators'])) {
          for (const dec of node['decorators']) {
            visitNode(dec);
          }
        }
        visitPattern(node['parameter'], true);
        return;
      }
      return;
    }

    switch (node.type) {
      case 'Program': {
        const scope = pushScope();
        const body = Array.isArray(node['body']) ? node['body'] : [];
        collectStatementScopeBindings(body, scope);
        for (const stmt of body) {
          visitNode(stmt);
        }
        popScope();
        return;
      }

      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'MetaProperty':
      case 'BreakStatement':
      case 'ContinueStatement':
        return;

      case 'ExportNamedDeclaration': {
        if (node['exportKind'] === 'type') {
          return;
        }
        if (node['source'] !== null) {
          return;
        }
        if (node['declaration'] !== null) {
          visitNode(node['declaration']);
          return;
        }
        if (Array.isArray(node['specifiers'])) {
          for (const spec of node['specifiers']) {
            if (isAstNode(spec) && spec['exportKind'] !== 'type') {
              visitNode(spec['local']);
            }
          }
        }
        return;
      }

      case 'ExportDefaultDeclaration': {
        visitNode(node['declaration']);
        return;
      }

      case 'VariableDeclaration': {
        if (Array.isArray(node['declarations'])) {
          for (const decl of node['declarations']) {
            if (isAstNode(decl)) {
              visitPattern(decl['id'], true);
              visitNode(decl['init']);
            }
          }
        }
        return;
      }

      case 'BlockStatement': {
        const scope = pushScope();
        const body = Array.isArray(node['body']) ? node['body'] : [];
        collectStatementScopeBindings(body, scope);
        for (const stmt of body) {
          visitNode(stmt);
        }
        popScope();
        return;
      }

      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        if (node['body'] === null || node['body'] === undefined) {
          return;
        }
        const scope = pushScope();
        if (
          node.type === 'FunctionExpression' &&
          isAstNode(node['id']) &&
          node['id'].type === 'Identifier' &&
          typeof node['id']['name'] === 'string'
        ) {
          scope.add(node['id']['name']);
        }
        const params = Array.isArray(node['params']) ? node['params'] : [];
        for (const param of params) {
          collectPatternBindings(param, scope);
        }
        for (const param of params) {
          visitPattern(param, true);
        }
        visitNode(node['body']);
        popScope();
        return;
      }

      case 'ClassDeclaration':
      case 'ClassExpression': {
        const scope = pushScope();
        if (
          isAstNode(node['id']) &&
          node['id'].type === 'Identifier' &&
          typeof node['id']['name'] === 'string'
        ) {
          scope.add(node['id']['name']);
        }
        visitNode(node['superClass']);
        if (Array.isArray(node['decorators'])) {
          for (const dec of node['decorators']) {
            visitNode(dec);
          }
        }
        visitNode(node['body']);
        popScope();
        return;
      }

      case 'MethodDefinition':
      case 'PropertyDefinition':
      case 'AccessorProperty': {
        if (Array.isArray(node['decorators'])) {
          for (const dec of node['decorators']) {
            visitNode(dec);
          }
        }
        if (node['computed'] === true) {
          visitNode(node['key']);
        }
        visitNode(node['value']);
        return;
      }

      case 'StaticBlock': {
        const scope = pushScope();
        const body = Array.isArray(node['body']) ? node['body'] : [];
        collectStatementScopeBindings(body, scope);
        for (const stmt of body) {
          visitNode(stmt);
        }
        popScope();
        return;
      }

      case 'ForStatement': {
        const scope = pushScope();
        if (
          isAstNode(node['init']) &&
          node['init'].type === 'VariableDeclaration'
        ) {
          collectStatementScopeBindings([node['init']], scope);
        }
        visitNode(node['init']);
        visitNode(node['test']);
        visitNode(node['update']);
        visitNode(node['body']);
        popScope();
        return;
      }

      case 'ForInStatement':
      case 'ForOfStatement': {
        const scope = pushScope();
        if (
          isAstNode(node['left']) &&
          node['left'].type === 'VariableDeclaration'
        ) {
          collectStatementScopeBindings([node['left']], scope);
          visitNode(node['left']);
        } else {
          visitPattern(node['left'], false);
        }
        visitNode(node['right']);
        visitNode(node['body']);
        popScope();
        return;
      }

      case 'CatchClause': {
        const scope = pushScope();
        if (node['param'] !== null && node['param'] !== undefined) {
          collectPatternBindings(node['param'], scope);
          visitPattern(node['param'], true);
        }
        visitNode(node['body']);
        popScope();
        return;
      }

      case 'SwitchStatement': {
        visitNode(node['discriminant']);
        const scope = pushScope();
        const cases = Array.isArray(node['cases']) ? node['cases'] : [];
        for (const switchCase of cases) {
          if (
            isAstNode(switchCase) &&
            Array.isArray(switchCase['consequent'])
          ) {
            collectStatementScopeBindings(switchCase['consequent'], scope);
          }
        }
        for (const switchCase of cases) {
          if (isAstNode(switchCase)) {
            visitNode(switchCase['test']);
            if (Array.isArray(switchCase['consequent'])) {
              for (const stmt of switchCase['consequent']) {
                visitNode(stmt);
              }
            }
          }
        }
        popScope();
        return;
      }

      case 'LabeledStatement': {
        visitNode(node['body']);
        return;
      }

      case 'AssignmentExpression': {
        visitPattern(node['left'], false);
        visitNode(node['right']);
        return;
      }

      case 'ObjectExpression': {
        if (Array.isArray(node['properties'])) {
          for (const prop of node['properties']) {
            if (!isAstNode(prop)) {
              continue;
            }
            if (prop.type === 'SpreadElement') {
              visitNode(prop['argument']);
            } else if (prop.type === 'Property') {
              if (prop['computed'] === true) {
                visitNode(prop['key']);
              }
              visitNode(prop['value']);
            }
          }
        }
        return;
      }

      case 'ImportExpression': {
        violations.push(`${fileLabel}: forbidden dynamic import() expression`);
        visitNode(node['source']);
        return;
      }

      case 'BinaryExpression': {
        visitNode(node['left']);
        if (!(
          node['operator'] === 'instanceof' &&
          isAstNode(node['right']) &&
          isUnboundIdentifier(node['right'], 'Date', isBound)
        )) {
          visitNode(node['right']);
        }
        return;
      }

      case 'CallExpression': {
        const callee = unwrapRuntimeExpression(node['callee']);
        let handledDirectCallee = false;

        if (
          isAstNode(node['callee']) &&
          node['callee'].type === 'MemberExpression' &&
          node['callee']['computed'] !== true &&
          node['callee']['optional'] !== true &&
          isAstNode(node['callee']['object']) &&
          isUnboundIdentifier(node['callee']['object'], 'Date', isBound) &&
          isAstNode(node['callee']['property']) &&
          node['callee']['property'].type === 'Identifier' &&
          (node['callee']['property']['name'] === 'parse' ||
            node['callee']['property']['name'] === 'UTC')
        ) {
          handledDirectCallee = true;
        } else if (callee !== null && callee.type === 'Identifier') {
          if (
            callee['name'] === 'require' ||
            callee['name'] === 'createRequire'
          ) {
            violations.push(`${fileLabel}: forbidden ${callee['name']}() call`);
            handledDirectCallee = true;
          } else if (callee['name'] === 'Date' && !isBound('Date')) {
            violations.push(
              `${fileLabel}: forbidden bare Date() call (reads wall-clock time)`,
            );
            handledDirectCallee = true;
          }
        } else if (callee !== null && callee.type === 'MemberExpression') {
          const propName = getStaticMemberPropertyName(callee);
          if (propName === 'require' || propName === 'createRequire') {
            violations.push(`${fileLabel}: forbidden *.${propName}() call`);
          }
        }

        if (!handledDirectCallee) {
          visitNode(node['callee']);
        }
        if (Array.isArray(node['arguments'])) {
          for (const arg of node['arguments']) {
            visitNode(arg);
          }
        }
        return;
      }

      case 'NewExpression': {
        let handledDirectCallee = false;

        if (
          isAstNode(node['callee']) &&
          isUnboundIdentifier(node['callee'], 'Date', isBound)
        ) {
          const args = Array.isArray(node['arguments'])
            ? node['arguments']
            : [];
          if (args.length === 0) {
            violations.push(
              `${fileLabel}: forbidden new Date() without arguments`,
            );
          } else if (
            args.some((arg) => isAstNode(arg) && arg.type === 'SpreadElement')
          ) {
            violations.push(`${fileLabel}: forbidden new Date(...spread) call`);
          } else if (args.length === 1) {
            const firstArg = unwrapRuntimeExpression(args[0]);
            const isUndefinedArg =
              isUnboundIdentifier(firstArg, 'undefined', isBound) ||
              (firstArg !== null &&
                firstArg.type === 'UnaryExpression' &&
                firstArg['operator'] === 'void');
            if (isUndefinedArg) {
              violations.push(
                `${fileLabel}: forbidden new Date(undefined) call`,
              );
            }
          }
          handledDirectCallee = true;
        }

        if (!handledDirectCallee) {
          visitNode(node['callee']);
        }
        if (Array.isArray(node['arguments'])) {
          for (const arg of node['arguments']) {
            visitNode(arg);
          }
        }
        return;
      }

      case 'MemberExpression': {
        const obj = unwrapRuntimeExpression(node['object']);
        const propName = getStaticMemberPropertyName(node);
        let skipObjectVisit = false;

        if (propName === 'constructor') {
          violations.push(
            `${fileLabel}: forbidden indirect constructor access (*.constructor)`,
          );
        } else if (propName === 'require' || propName === 'createRequire') {
          violations.push(
            `${fileLabel}: forbidden *.${propName} property access`,
          );
        } else if (
          propName === 'allocUnsafe' ||
          propName === 'allocUnsafeSlow'
        ) {
          const receiver = isUnboundIdentifier(obj, 'Buffer', isBound)
            ? 'Buffer'
            : '*';
          violations.push(
            `${fileLabel}: forbidden uninitialized buffer allocation ${receiver}.${propName}`,
          );
          if (receiver === 'Buffer') {
            skipObjectVisit = true;
          }
        } else if (
          isUnboundIdentifier(obj, 'Buffer', isBound) &&
          node['computed'] === true &&
          propName === null
        ) {
          violations.push(
            `${fileLabel}: forbidden dynamic computed property access on Buffer`,
          );
          skipObjectVisit = true;
        } else if (
          propName === 'getOwnPropertyDescriptor' ||
          propName === 'getOwnPropertyDescriptors'
        ) {
          const receiver = isUnboundIdentifier(obj, 'Object', isBound)
            ? 'Object'
            : '*';
          violations.push(
            `${fileLabel}: forbidden descriptor reflection ${receiver}.${propName}`,
          );
          if (receiver === 'Object') {
            skipObjectVisit = true;
          }
        } else if (
          node['computed'] !== true &&
          isAstNode(node['object']) &&
          isUnboundIdentifier(node['object'], 'Math', isBound) &&
          isAstNode(node['property']) &&
          node['property'].type === 'Identifier' &&
          typeof node['property']['name'] === 'string'
        ) {
          if (node['property']['name'] === 'random') {
            violations.push(
              `${fileLabel}: forbidden nondeterministic Math.random`,
            );
          }
          skipObjectVisit = true;
        } else if (
          isUnboundIdentifier(obj, 'Date', isBound) &&
          propName === 'now'
        ) {
          violations.push(`${fileLabel}: forbidden nondeterministic Date.now`);
          skipObjectVisit = true;
        } else if (
          isUnboundIdentifier(obj, 'Math', isBound) &&
          propName === 'random'
        ) {
          violations.push(
            `${fileLabel}: forbidden nondeterministic Math.random`,
          );
          skipObjectVisit = true;
        } else if (
          isUnboundIdentifier(obj, 'AbortSignal', isBound) &&
          propName === 'timeout'
        ) {
          violations.push(
            `${fileLabel}: forbidden timer call AbortSignal.timeout`,
          );
          skipObjectVisit = true;
        }

        if (!skipObjectVisit) {
          visitNode(node['object']);
        }
        if (node['computed'] === true) {
          visitNode(node['property']);
        }
        return;
      }

      case 'Identifier': {
        if (typeof node['name'] === 'string' && !isBound(node['name'])) {
          if (FORBIDDEN_GLOBAL_IDENTIFIERS.has(node['name'])) {
            violations.push(
              `${fileLabel}: forbidden nondeterministic/I/O global "${node['name']}"`,
            );
          } else if (node['name'] === 'Date') {
            violations.push(
              `${fileLabel}: forbidden unbound Date reference (only new Date(value), Date.parse(...), Date.UTC(...), and instanceof Date are allowed)`,
            );
          } else if (node['name'] === 'Math') {
            violations.push(
              `${fileLabel}: forbidden unbound Math reference (only non-computed Math.<member> except Math.random is allowed)`,
            );
          }
        }
        return;
      }

      default:
        visitChildrenFallback(node);
    }
  }

  visitNode(program);
  return violations;
}

/**
 * Collect every local `.ts` module transitively imported at runtime from a root
 * module (excluding the root itself).
 */
export function collectTransitiveLocalImports(
  rootRelPath: string,
  readFile: (relPath: string) => string,
): ReadonlySet<string> {
  const normalizedRoot = rootRelPath.replace(/\\/g, '/');
  const visited = new Set<string>();
  const transitive = new Set<string>();

  function walk(relPath: string): void {
    const normalized = relPath.replace(/\\/g, '/');
    if (visited.has(normalized)) {
      return;
    }
    visited.add(normalized);
    if (normalized !== normalizedRoot) {
      transitive.add(normalized);
    }

    const source = readFile(normalized);
    const runtimeImports = extractRuntimeImports(source, normalized);
    const dir = path.posix.dirname(normalized);
    for (const imp of runtimeImports) {
      if (isRelativeLocalSpecifier(imp.specifier)) {
        const target = path.posix.normalize(
          path.posix.join(dir, imp.specifier),
        );
        walk(target);
      }
    }
  }

  walk(normalizedRoot);
  return transitive;
}

/**
 * Audit a pure-core file AND its entire transitive local import graph against
 * purity boundaries.
 */
export function auditPureModuleGraph(
  rootRelPath: string,
  readFile: (relPath: string) => string,
): readonly string[] {
  const violations: string[] = [];
  const visited = new Set<string>();

  function walk(relPath: string, chain: readonly string[]): void {
    const normalized = relPath.replace(/\\/g, '/');
    if (FORBIDDEN_LOCAL_SUFFIXES.has(normalized)) {
      violations.push(
        `Transitive forbidden local import: ${[...chain, normalized].join(' -> ')}`,
      );
      return;
    }
    if (visited.has(normalized)) {
      return;
    }
    visited.add(normalized);

    const source = readFile(normalized);
    const direct = findDirectPurityViolations(normalized, source);
    for (const v of direct) {
      violations.push(chain.length > 0 ? `${chain.join(' -> ')} -> ${v}` : v);
    }

    const runtimeImports = extractRuntimeImports(source, normalized);
    const dir = path.posix.dirname(normalized);
    for (const imp of runtimeImports) {
      if (isRelativeLocalSpecifier(imp.specifier)) {
        const target = path.posix.normalize(
          path.posix.join(dir, imp.specifier),
        );
        walk(target, [...chain, normalized]);
      }
    }
  }

  walk(rootRelPath, []);
  return violations;
}

void describe('pure functional core CI boundary guardrails', () => {
  const readRepoFile = (relPath: string): string =>
    fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');

  void it('every registered pure-core module exists and has zero direct or transitive I/O or nondeterminism violations', () => {
    const allViolations: string[] = [];
    for (const relPath of PURE_CORE_MODULES) {
      assert.ok(
        fs.existsSync(path.join(REPO_ROOT, relPath)),
        `Registered pure-core module missing: ${relPath}`,
      );
      allViolations.push(...auditPureModuleGraph(relPath, readRepoFile));
    }

    assert.deepEqual(allViolations, []);
  });

  void it('transitive completeness: every local runtime import of a pure-core module is itself registered in PURE_CORE_MODULES', () => {
    const registered = new Set(PURE_CORE_MODULES);
    const unregistered: string[] = [];

    for (const rootPath of PURE_CORE_MODULES) {
      const deps = collectTransitiveLocalImports(rootPath, readRepoFile);
      for (const dep of deps) {
        if (!registered.has(dep)) {
          unregistered.push(`${rootPath} -> ${dep}`);
        }
      }
    }

    assert.deepEqual(unregistered, []);
  });

  void it('oxlint parity: oxlint.config.mts pure-core override matches manifest files and purity rules', async () => {
    interface OxlintRestrictedPropertyEntry {
      readonly object?: string;
      readonly property?: string;
    }

    interface OxlintRestrictedImportPathEntry {
      readonly name?: string;
      readonly importNames?: readonly string[];
    }

    interface OxlintRestrictedImportPatternEntry {
      readonly group?: readonly string[];
      readonly allowTypeImports?: boolean;
    }

    interface OxlintRestrictedImportsOptions {
      readonly paths?: ReadonlyArray<string | OxlintRestrictedImportPathEntry>;
      readonly patterns?: ReadonlyArray<OxlintRestrictedImportPatternEntry>;
    }

    interface OxlintConfigShape {
      readonly overrides?: ReadonlyArray<{
        readonly files?: readonly string[];
        readonly rules?: Readonly<Record<string, unknown>>;
      }>;
    }

    const configUrl = pathToFileURL(
      path.join(REPO_ROOT, 'oxlint.config.mts'),
    ).href;
    const loaded = (await import(configUrl)) as {
      readonly default: OxlintConfigShape;
    };
    const overrides = loaded.default.overrides ?? [];
    const pureOverride = overrides.find(
      (entry) =>
        entry.rules !== undefined &&
        'no-restricted-globals' in entry.rules &&
        'no-restricted-imports' in entry.rules,
    );

    assert.ok(
      pureOverride !== undefined,
      'Expected pure-core override in oxlint.config.mts',
    );
    const oxlintFiles = [...(pureOverride.files ?? [])].sort();
    const manifestFiles = [...PURE_CORE_MODULES].sort();
    assert.deepEqual(oxlintFiles, manifestFiles);
    assert.equal(new Set(manifestFiles).size, manifestFiles.length);

    const rules = pureOverride.rules!;

    const restrictedGlobalsRule = rules['no-restricted-globals'];
    assert.ok(
      Array.isArray(restrictedGlobalsRule) &&
        restrictedGlobalsRule[0] === 'error',
      'Expected no-restricted-globals rule set to error',
    );
    const configuredGlobals = new Set<string>(
      restrictedGlobalsRule
        .slice(1)
        .map((entry: unknown) =>
          typeof entry === 'string'
            ? entry
            : typeof entry === 'object' &&
                entry !== null &&
                'name' in entry &&
                typeof (entry as { name?: unknown }).name === 'string'
              ? (entry as { name: string }).name
              : '',
        ),
    );
    assert.deepEqual(
      [...configuredGlobals].sort(),
      [...PURE_CORE_FORBIDDEN_GLOBALS].sort(),
      'Expected oxlint no-restricted-globals to match PURE_CORE_FORBIDDEN_GLOBALS',
    );

    const restrictedPropsRule = rules['no-restricted-properties'];
    assert.ok(
      Array.isArray(restrictedPropsRule) && restrictedPropsRule[0] === 'error',
      'Expected no-restricted-properties rule set to error',
    );
    const propEntries = restrictedPropsRule.slice(
      1,
    ) as readonly OxlintRestrictedPropertyEntry[];
    for (const requiredProp of [
      ...PURE_CORE_FORBIDDEN_PROPERTIES,
      { object: 'Date', property: 'now' },
      { object: 'Math', property: 'random' },
      { object: 'AbortSignal', property: 'timeout' },
      { object: 'Buffer', property: 'allocUnsafe' },
      { object: 'Buffer', property: 'allocUnsafeSlow' },
      { object: 'Object', property: 'getOwnPropertyDescriptor' },
      { object: 'Object', property: 'getOwnPropertyDescriptors' },
    ]) {
      assert.ok(
        propEntries.some(
          (entry) =>
            entry.object === requiredProp.object &&
            entry.property === requiredProp.property,
        ),
        `Expected oxlint no-restricted-properties to block ${requiredProp.object}.${requiredProp.property}`,
      );
    }

    assert.equal(
      rules['typescript/no-require-imports'],
      'error',
      'Expected typescript/no-require-imports to be error',
    );

    const restrictedImportsRule = rules['no-restricted-imports'];
    assert.ok(
      Array.isArray(restrictedImportsRule) &&
        restrictedImportsRule[0] === 'error' &&
        typeof restrictedImportsRule[1] === 'object' &&
        restrictedImportsRule[1] !== null,
      'Expected no-restricted-imports rule set to error with options object',
    );
    const importOpts =
      restrictedImportsRule[1] as OxlintRestrictedImportsOptions;
    const rawPaths = importOpts.paths ?? [];
    const stringPaths = new Set<string>(
      rawPaths.filter((entry): entry is string => typeof entry === 'string'),
    );

    for (const requiredPath of [
      ...PURE_CORE_FORBIDDEN_OXLINT_PATHS,
      'crypto',
      'zlib',
      'path',
      'node:path',
      'path/posix',
      'node:v8',
      'v8',
      'node:console',
      'console',
      'node:async_hooks',
      'node:diagnostics_channel',
      'node:repl',
      'node:wasi',
      'node:trace_events',
      'node:ffi',
      'node:test',
      'node:sea',
      'node:domain',
      'node:fs',
      'node:http',
    ]) {
      assert.ok(
        stringPaths.has(requiredPath),
        `Expected oxlint no-restricted-imports.paths to include "${requiredPath}"`,
      );
    }

    for (const restrictedBuiltinSpec of [
      'node:crypto',
      'node:zlib',
      'node:path/posix',
    ] as const) {
      const policy = PURE_CORE_ALLOWED_EXTERNAL_IMPORTS[restrictedBuiltinSpec];
      assert.ok(
        policy !== undefined && policy.allowedNamedBindings !== '*',
        `Expected explicit allowlist for "${restrictedBuiltinSpec}" in PURE_CORE_ALLOWED_EXTERNAL_IMPORTS`,
      );
      const allowedSet = new Set(policy.allowedNamedBindings);
      const builtinEntry = rawPaths.find(
        (entry): entry is OxlintRestrictedImportPathEntry =>
          typeof entry === 'object' &&
          entry !== null &&
          entry.name === restrictedBuiltinSpec,
      );
      assert.ok(
        builtinEntry !== undefined,
        `Expected oxlint no-restricted-imports.paths entry for "${restrictedBuiltinSpec}"`,
      );
      const blockedNames = new Set(builtinEntry.importNames ?? []);
      const loadedMod = (await import(restrictedBuiltinSpec)) as object;
      const expectedDisallowed = [
        ...new Set(['default', ...Object.keys(loadedMod)]),
      ].filter((name) => !allowedSet.has(name));

      for (const forbiddenName of expectedDisallowed) {
        assert.ok(
          blockedNames.has(forbiddenName),
          `Expected oxlint ${restrictedBuiltinSpec} importNames to block "${forbiddenName}"`,
        );
      }
      for (const allowedName of allowedSet) {
        assert.ok(
          !blockedNames.has(allowedName),
          `Expected oxlint ${restrictedBuiltinSpec} importNames to allow "${allowedName}"`,
        );
      }
    }

    const patternEntries = importOpts.patterns ?? [];
    const allPatternGroups = new Set<string>();
    const typeAwarePatternGroups = new Set<string>();
    for (const entry of patternEntries) {
      for (const glob of entry.group ?? []) {
        allPatternGroups.add(glob);
        if (entry.allowTypeImports === true) {
          typeAwarePatternGroups.add(glob);
        }
      }
    }

    for (const requiredSdkPattern of [
      'azure-devops-node-api/**',
      'typed-rest-client/**',
      '@modelcontextprotocol/sdk/**',
      '@azure/identity/**',
    ]) {
      assert.ok(
        typeAwarePatternGroups.has(requiredSdkPattern),
        `Expected oxlint no-restricted-imports.patterns to block "${requiredSdkPattern}" with allowTypeImports: true`,
      );
    }

    for (const requiredRuntimePattern of [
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
    ]) {
      assert.ok(
        allPatternGroups.has(requiredRuntimePattern),
        `Expected oxlint no-restricted-imports.patterns to block "${requiredRuntimePattern}"`,
      );
    }

    for (const localModule of PURE_CORE_FORBIDDEN_LOCAL_MODULES) {
      const expectedPattern = toPureCoreLocalOxlintPattern(localModule);
      assert.ok(
        typeAwarePatternGroups.has(expectedPattern),
        `Expected oxlint no-restricted-imports.patterns to block local module pattern "${expectedPattern}" for ${localModule}`,
      );
    }
  });

  void it('canary: catches a Date.now() leak appended after the odd-quote regex in edmx-parser.ts', () => {
    const edmxPath = 'src/features/analytics/edmx-parser.ts';
    const edmxSource = readRepoFile(edmxPath);
    const mutated = `${edmxSource}\nexport const leak = () => Date.now();\n`;

    const violations = findDirectPurityViolations(edmxPath, mutated);
    assert.ok(
      violations.some((v) => v.includes('Date.now')),
      `Expected Date.now violation after odd-quote regex in ${edmxPath}, got: ${JSON.stringify(violations)}`,
    );
  });

  void it('exhaustive adversarial self-test: catches all bypass vectors and allows clean pure code', () => {
    const mustFlagCases: readonly {
      readonly name: string;
      readonly source: string;
      readonly expectedSubstring?: string;
    }[] = [
      {
        name: 'template literal ${Date.now()}',
        source: 'export const s = `ts=${Date.now()}`;',
        expectedSubstring: 'Date.now',
      },
      {
        name: 'template literal ${fetch(u)}',
        source: 'export const s = (u: string) => `${fetch(u)}`;',
        expectedSubstring: 'fetch',
      },
      {
        name: 'global Web Crypto crypto.randomUUID()',
        source: 'export const id = () => crypto.randomUUID();',
        expectedSubstring: 'crypto',
      },
      {
        name: 'default node:crypto import',
        source: "import c from 'node:crypto';\nexport const x = c;",
        expectedSubstring: 'default import',
      },
      {
        name: 'namespace node:crypto import',
        source: "import * as c from 'node:crypto';\nexport const x = c;",
        expectedSubstring: 'namespace import',
      },
      {
        name: 'non-allowlisted named node:crypto import',
        source:
          "import { randomUUID } from 'node:crypto';\nexport const id = () => randomUUID();",
        expectedSubstring: 'randomUUID',
      },
      {
        name: 'export * from node:crypto',
        source: "export * from 'node:crypto';",
        expectedSubstring: 'wildcard re-export',
      },
      {
        name: 'bare reference const fn = Date.now',
        source: 'export const fn = Date.now;',
        expectedSubstring: 'Date.now',
      },
      {
        name: 'bare reference const r = Math.random',
        source: 'export const r = Math.random;',
        expectedSubstring: 'Math.random',
      },
      {
        name: 'bare reference const f = fetch',
        source: 'export const f = fetch;',
        expectedSubstring: 'fetch',
      },
      {
        name: 'bare Date() call without new',
        source: 'export const nowStr = () => Date();',
        expectedSubstring: 'Date()',
      },
      {
        name: 'new Date() without arguments',
        source: 'export const d = () => new Date();',
        expectedSubstring: 'new Date()',
      },
      {
        name: 'new Date(...[]) spread arguments',
        source: 'export const d = () => new Date(...[]);',
        expectedSubstring: 'new Date(...spread)',
      },
      {
        name: 'new Date(undefined)',
        source: 'export const d = () => new Date(undefined);',
        expectedSubstring: 'new Date(undefined)',
      },
      {
        name: 'new Date(void 0)',
        source: 'export const d = () => new Date(void 0);',
        expectedSubstring: 'new Date(undefined)',
      },
      {
        name: 'optional chaining Date?.now?.()',
        source: 'export const t = () => Date?.now?.();',
        expectedSubstring: 'Date.now',
      },
      {
        name: "computed bracket lookup globalThis['fetch']",
        source: "export const f = globalThis['fetch'];",
        expectedSubstring: 'globalThis',
      },
      {
        name: "computed bracket lookup Date['now']",
        source: "export const fn = Date['now'];",
        expectedSubstring: 'Date.now',
      },
      {
        name: "computed bracket lookup Math['random']",
        source: "export const fn = Math['random'];",
        expectedSubstring: 'Math.random',
      },
      {
        name: 'globalThis.crypto',
        source: 'export const c = globalThis.crypto;',
        expectedSubstring: 'globalThis',
      },
      {
        name: 'globalThis aliasing const g = globalThis; g.fetch(u)',
        source:
          'export const run = (u: string) => { const g = globalThis; return g.fetch(u); };',
        expectedSubstring: 'globalThis',
      },
      {
        name: 'globalThis destructuring const { fetch } = globalThis',
        source: 'export const { fetch: f } = globalThis;',
        expectedSubstring: 'globalThis',
      },
      {
        name: 'globalThis self-chaining globalThis.globalThis.fetch(u)',
        source:
          'export const run = (u: string) => globalThis.globalThis.fetch(u);',
        expectedSubstring: 'globalThis',
      },
      {
        name: 'globalThis.Date[k]()',
        source:
          'export const run = (k: "now") => (globalThis.Date as unknown as Record<string, () => number>)[k]();',
        expectedSubstring: 'globalThis',
      },
      {
        name: "Reflect.get(globalThis, 'fetch')",
        source: "export const f = Reflect.get(globalThis, 'fetch');",
        expectedSubstring: 'globalThis',
      },
      {
        name: 'global aliasing const g = global',
        source: 'export const g = global;',
        expectedSubstring: 'global',
      },
      {
        name: 'Date destructuring const { now } = Date; now()',
        source:
          'export const t = () => { const { now } = Date; return now(); };',
        expectedSubstring: 'Date',
      },
      {
        name: 'Math destructuring const { random } = Math; random()',
        source:
          'export const r = () => { const { random } = Math; return random(); };',
        expectedSubstring: 'Math',
      },
      {
        name: 'Date aliasing const D = Date; new D()',
        source: 'export const d = () => { const D = Date; return new D(); };',
        expectedSubstring: 'Date',
      },
      {
        name: 'Math aliasing const M = Math; M.random()',
        source:
          'export const r = () => { const M = Math; return M.random(); };',
        expectedSubstring: 'Math',
      },
      {
        name: 'indirect call (0, Date)()',
        source: 'export const t = () => (0, Date)();',
        expectedSubstring: 'Date',
      },
      {
        name: 'indirect construct new (0, Date)()',
        source: 'export const d = () => new (0, Date)();',
        expectedSubstring: 'Date',
      },
      {
        name: 'Date.call(null)',
        source: 'export const t = () => Date.call(null);',
        expectedSubstring: 'Date',
      },
      {
        name: 'Date.apply(null, [])',
        source: 'export const t = () => Date.apply(null, []);',
        expectedSubstring: 'Date',
      },
      {
        name: 'Date.bind(null)()',
        source: 'export const t = () => Date.bind(null)();',
        expectedSubstring: 'Date',
      },
      {
        name: 'Reflect.construct(Date, [])',
        source: 'export const d = () => Reflect.construct(Date, []);',
        expectedSubstring: 'Date',
      },
      {
        name: "Reflect.get(Date, 'now')",
        source: "export const fn = Reflect.get(Date, 'now');",
        expectedSubstring: 'Date',
      },
      {
        name: "Reflect.get(Math, 'random')",
        source: "export const fn = Reflect.get(Math, 'random');",
        expectedSubstring: 'Math',
      },
      {
        name: "computed Date['parse']",
        source: "export const t = () => Date['parse']('2025-01-01');",
        expectedSubstring: 'Date',
      },
      {
        name: 'aliased Date.parse reference',
        source: 'export const parseFn = Date.parse;',
        expectedSubstring: 'Date',
      },
      {
        name: "computed Math['floor']",
        source: "export const n = () => Math['floor'](1.5);",
        expectedSubstring: 'Math',
      },
      {
        name: 'AbortSignal.timeout(10)',
        source: 'export const s = () => AbortSignal.timeout(10);',
        expectedSubstring: 'AbortSignal.timeout',
      },
      {
        name: 'performance.timeOrigin',
        source: 'export const p = () => performance.timeOrigin;',
        expectedSubstring: 'performance',
      },
      {
        name: 'process.cwd()',
        source: 'export const cwd = () => process.cwd();',
        expectedSubstring: 'process',
      },
      {
        name: 'console.log(1)',
        source: 'export const log = () => console.log(1);',
        expectedSubstring: 'console',
      },
      {
        name: "new BroadcastChannel('x')",
        source: "export const ch = () => new BroadcastChannel('x');",
        expectedSubstring: 'BroadcastChannel',
      },
      {
        name: "indirect Function constructor (() => {}).constructor('return process')()",
        source:
          "export const p = () => (() => {}).constructor('return process')();",
        expectedSubstring: 'constructor',
      },
      {
        name: "computed indirect Function constructor (() => {})['constructor']('return 1')()",
        source:
          "export const p = () => (() => {})['constructor']('return 1')();",
        expectedSubstring: 'constructor',
      },
      {
        name: 'template-key indirect Function constructor',
        source:
          "export const p = () => (() => {})[`constructor`]('return 1')();",
        expectedSubstring: 'constructor',
      },
      {
        name: "new indirect Function constructor new ((() => {}).constructor)('return 1')()",
        source:
          "export const p = () => new ((() => {}).constructor)('return 1')();",
        expectedSubstring: 'constructor',
      },
      {
        name: 'aliased indirect Function constructor const C = (() => {}).constructor',
        source:
          "export const p = () => { const C = (() => {}).constructor; return C('return 1')(); };",
        expectedSubstring: 'constructor',
      },
      {
        name: "require('node:fs')",
        source: "export const fsMod = require('node:fs');",
        expectedSubstring: 'require()',
      },
      {
        name: "member m.require('node:fs')",
        source:
          "export const load = (m: { require: (s: string) => unknown }) => m.require('node:fs');",
        expectedSubstring: 'require()',
      },
      {
        name: 'createRequire(url)',
        source: 'export const makeReq = () => createRequire("file:///a.ts");',
        expectedSubstring: 'createRequire()',
      },
      {
        name: 'dynamic import with template literal import(`node:fs`)',
        source: 'export const load = () => import(`node:fs`);',
        expectedSubstring: 'dynamic import()',
      },
      {
        name: 'dynamic import with variable import(mod)',
        source: 'export const load = (mod: string) => import(mod);',
        expectedSubstring: 'dynamic import()',
      },
      {
        name: "dynamic import('node:os')",
        source: "export const load = () => import('node:os');",
        expectedSubstring: 'dynamic import()',
      },
      {
        name: "static import from 'node:os'",
        source: "import os from 'node:os';\nexport const h = os.hostname;",
        expectedSubstring: 'node:os',
      },
      {
        name: "dynamic import('node:http2')",
        source: "export const load = () => import('node:http2');",
        expectedSubstring: 'dynamic import()',
      },
      {
        name: "static import from 'node:http2'",
        source: "import http2 from 'node:http2';\nexport const h = http2;",
        expectedSubstring: 'node:http2',
      },
      {
        name: "dynamic import('node:timers/promises')",
        source: "export const load = () => import('node:timers/promises');",
        expectedSubstring: 'dynamic import()',
      },
      {
        name: "static import from 'node:timers/promises'",
        source:
          "import { setTimeout as delay } from 'node:timers/promises';\nexport const d = delay;",
        expectedSubstring: 'node:timers/promises',
      },
      {
        name: "dynamic import('node:perf_hooks')",
        source: "export const load = () => import('node:perf_hooks');",
        expectedSubstring: 'dynamic import()',
      },
      {
        name: "static import from 'node:perf_hooks'",
        source:
          "import { performance as perf } from 'node:perf_hooks';\nexport const p = perf;",
        expectedSubstring: 'node:perf_hooks',
      },
      {
        name: "dynamic import('node:module')",
        source: "export const load = () => import('node:module');",
        expectedSubstring: 'dynamic import()',
      },
      {
        name: "static import from 'node:module'",
        source:
          "import { createRequire } from 'node:module';\nexport const r = createRequire;",
        expectedSubstring: 'node:module',
      },
      {
        name: "static import from 'node:v8'",
        source: "import v8 from 'node:v8';\nexport const h = v8;",
        expectedSubstring: 'node:v8',
      },
      {
        name: "static import from 'node:console'",
        source:
          "import { Console } from 'node:console';\nexport const c = Console;",
        expectedSubstring: 'node:console',
      },
      {
        name: "static import from 'node:async_hooks'",
        source:
          "import { AsyncLocalStorage } from 'node:async_hooks';\nexport const als = AsyncLocalStorage;",
        expectedSubstring: 'node:async_hooks',
      },
      {
        name: "static import from 'node:ffi'",
        source: "import ffi from 'node:ffi';\nexport const f = ffi;",
        expectedSubstring: 'node:ffi',
      },
      {
        name: "transitive dependency import '@azure/core-rest-pipeline'",
        source:
          "import { createDefaultHttpClient } from '@azure/core-rest-pipeline';\nexport const c = createDefaultHttpClient;",
        expectedSubstring: '@azure/core-rest-pipeline',
      },
      {
        name: "unlisted third-party import 'express'",
        source: "import express from 'express';\nexport const app = express;",
        expectedSubstring: 'express',
      },
      {
        name: "disallowed named binding import { resolve } from 'node:path/posix'",
        source:
          "import { resolve } from 'node:path/posix';\nexport const r = resolve;",
        expectedSubstring: 'resolve',
      },
      {
        name: "default import from 'node:path/posix'",
        source: "import p from 'node:path/posix';\nexport const r = p;",
        expectedSubstring: 'default import',
      },
      {
        name: "namespace import from 'node:path/posix'",
        source: "import * as p from 'node:path/posix';\nexport const r = p;",
        expectedSubstring: 'namespace import',
      },
      {
        name: "forbidden import { posix } from 'node:path'",
        source: "import { posix } from 'node:path';\nexport const r = posix;",
        expectedSubstring: 'node:path',
      },
      {
        name: "forbidden import { posix } from 'path'",
        source: "import { posix } from 'path';\nexport const r = posix;",
        expectedSubstring: '"path"',
      },
      {
        name: "disallowed named binding import { gunzipSync } from 'node:zlib'",
        source:
          "import { gunzipSync } from 'node:zlib';\nexport const g = gunzipSync;",
        expectedSubstring: 'gunzipSync',
      },
      {
        name: "export * from 'node:zlib'",
        source: "export * from 'node:zlib';",
        expectedSubstring: 'wildcard re-export',
      },
      {
        name: "empty named re-export export {} from 'node:fs'",
        source: "export {} from 'node:fs';",
        expectedSubstring: 'node:fs',
      },
      {
        name: "empty named re-export export {} from 'data:text/javascript,'",
        source: "export {} from 'data:text/javascript,';",
        expectedSubstring: 'data:text/javascript,',
      },
      {
        name: "empty named re-export export {} from 'zod'",
        source: "export {} from 'zod';",
        expectedSubstring: 'side-effect',
      },
      {
        name: "aliased CJS require: const load = require; load('node:fs')",
        source:
          "export const run = () => { const load = require; return load('node:fs'); };",
        expectedSubstring: 'require',
      },
      {
        name: "CJS module.require alias: const load = module.require; load('node:fs')",
        source:
          "export const run = () => { const load = module.require; return load('node:fs'); };",
        expectedSubstring: 'module',
      },
      {
        name: 'non-called member property access m.require',
        source: 'export const getReq = (m: { require: unknown }) => m.require;',
        expectedSubstring: 'require',
      },
      {
        name: 'non-called member property access m.createRequire',
        source:
          'export const getCr = (m: { createRequire: unknown }) => m.createRequire;',
        expectedSubstring: 'createRequire',
      },
      {
        name: 'destructured CJS module require: const { require: load } = module',
        source: 'export const { require: load } = module;',
        expectedSubstring: 'require',
      },
      {
        name: 'CJS __dirname and __filename globals',
        source: 'export const d = __dirname; export const f = __filename;',
        expectedSubstring: '__dirname',
      },
      {
        name: 'CJS exports global',
        source: 'export const e = exports;',
        expectedSubstring: 'exports',
      },
      {
        name: 'Node 24/26 Temporal.Now.instant()',
        source: 'export const now = () => Temporal.Now.instant();',
        expectedSubstring: 'Temporal',
      },
      {
        name: 'ambient Intl.DateTimeFormat()',
        source: 'export const fmt = () => new Intl.DateTimeFormat();',
        expectedSubstring: 'Intl',
      },
      {
        name: 'Buffer.allocUnsafe(16)',
        source: 'export const buf = () => Buffer.allocUnsafe(16);',
        expectedSubstring: 'Buffer.allocUnsafe',
      },
      {
        name: "computed Buffer['allocUnsafe'](16)",
        source: "export const buf = () => Buffer['allocUnsafe'](16);",
        expectedSubstring: 'Buffer.allocUnsafe',
      },
      {
        name: 'Buffer.allocUnsafeSlow(16)',
        source: 'export const buf = () => Buffer.allocUnsafeSlow(16);',
        expectedSubstring: 'Buffer.allocUnsafeSlow',
      },
      {
        name: 'destructured Buffer allocUnsafe',
        source: 'export const { allocUnsafe } = Buffer;',
        expectedSubstring: 'allocUnsafe',
      },
      {
        name: 'new MessageChannel()',
        source: 'export const ch = () => new MessageChannel();',
        expectedSubstring: 'MessageChannel',
      },
      {
        name: 'MessagePort global',
        source: 'export const mp = MessagePort;',
        expectedSubstring: 'MessagePort',
      },
      {
        name: 'new WeakRef({})',
        source: 'export const wr = () => new WeakRef({});',
        expectedSubstring: 'WeakRef',
      },
      {
        name: 'new FinalizationRegistry(() => {})',
        source: 'export const fr = () => new FinalizationRegistry(() => {});',
        expectedSubstring: 'FinalizationRegistry',
      },
      {
        name: "destructured Function constructor const { constructor: Fn } = () => {}; Fn('return 1')()",
        source:
          "export const run = () => { const { constructor: Fn } = () => {}; return Fn('return 1')(); };",
        expectedSubstring: 'constructor',
      },
      {
        name: "computed destructured constructor const { ['constructor']: Fn } = () => {}",
        source:
          "export const run = () => { const { ['constructor']: Fn } = () => {}; return Fn; };",
        expectedSubstring: 'constructor',
      },
      {
        name: 'destructured Date constructor const { constructor: D } = new Date(0); D.now()',
        source:
          'export const run = () => { const { constructor: D } = new Date(0); return (D as typeof Date).now(); };',
        expectedSubstring: 'constructor',
      },
      {
        name: "Object.getOwnPropertyDescriptor(Object.getPrototypeOf(() => {}), 'constructor')",
        source:
          "export const d = () => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(() => {}), 'constructor');",
        expectedSubstring: 'getOwnPropertyDescriptor',
      },
      {
        name: "computed Object['getOwnPropertyDescriptor'](obj, 'x')",
        source:
          "export const d = (obj: object) => Object['getOwnPropertyDescriptor'](obj, 'x');",
        expectedSubstring: 'getOwnPropertyDescriptor',
      },
      {
        name: 'Object.getOwnPropertyDescriptors(obj)',
        source:
          'export const d = (obj: object) => Object.getOwnPropertyDescriptors(obj);',
        expectedSubstring: 'getOwnPropertyDescriptors',
      },
      {
        name: "Reflect global Reflect.get(obj, 'a')",
        source:
          "export const v = (obj: Record<string, unknown>) => Reflect.get(obj, 'a');",
        expectedSubstring: 'Reflect',
      },
      {
        name: 'TSExportAssignment export = { now: () => Date.now() }',
        source: 'export = { now: () => Date.now() };',
        expectedSubstring: 'Date.now',
      },
      {
        name: 'TSParameterProperty decorator with Date.now()',
        source:
          'const dec = (_t: unknown) => () => {};\nexport class Box { constructor(@dec(Date.now()) public readonly value: number) {} }',
        expectedSubstring: 'Date.now',
      },
      {
        name: "file: URL import 'file:///etc/passwd'",
        source: "import 'file:///etc/passwd';",
        expectedSubstring: 'file:///etc/passwd',
      },
      {
        name: "data: URL import 'data:text/javascript,'",
        source: "import 'data:text/javascript,';",
        expectedSubstring: 'data:text/javascript,',
      },
      {
        name: "absolute path import '/etc/passwd'",
        source: "import '/etc/passwd';",
        expectedSubstring: '/etc/passwd',
      },
      {
        name: "prototype-key package name import 'toString'",
        source: "import 'toString';",
        expectedSubstring: 'toString',
      },
      {
        name: "same-line const a=1;import 'node:fs'",
        source: "export const a=1;import 'node:fs';",
        expectedSubstring: 'node:fs',
      },
      {
        name: 'globalThis dynamic computed key',
        source:
          'export const get = (k: string) => (globalThis as Record<string, unknown>)[k];',
        expectedSubstring: 'globalThis',
      },
      {
        name: 'eval() and new Function()',
        source:
          "export const run = () => [eval('1'), new Function('return 1')];",
        expectedSubstring: 'eval',
      },
    ];

    for (const tc of mustFlagCases) {
      const violations = findDirectPurityViolations(
        `virtual/${tc.name}.ts`,
        tc.source,
      );
      assert.ok(
        violations.length > 0,
        `Expected violation for case "${tc.name}", got none`,
      );
      if (tc.expectedSubstring !== undefined) {
        assert.ok(
          violations.some((v) => v.includes(tc.expectedSubstring!)),
          `Case "${tc.name}" expected substring "${tc.expectedSubstring}", got: ${JSON.stringify(violations)}`,
        );
      }
    }

    const virtualFiles: Record<string, string> = {
      'src/pure-transitive.ts':
        "import { x } from './helper-barrel.ts';\nexport { x };\n",
      'src/pure-empty-reexport-transitive.ts':
        "export {} from './shared/http/http-client.ts';\n",
      'src/helper-barrel.ts':
        "import { HttpClient } from './shared/http/http-client.ts';\nexport const x = HttpClient;\n",
      'src/pure-clean.ts': [
        "import type { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces.js';",
        "import type { ToolContext } from './shared/session/azure-devops-session.ts';",
        "import { z } from 'zod';",
        "import { applyPatch } from 'diff';",
        "import { inflateRawSync } from 'node:zlib';",
        "import { matchesGlob } from 'node:path/posix';",
        "import { createHash, createHmac, timingSafeEqual } from 'node:crypto';",
        '// Mentioning fetch() or Date.now() or process.env in comments is ignored',
        "export const note = 'fetch() and new Date() in a string literal are ignored';",
        'export const regexWithOddQuotes = /"([^"]*)"|\'([^\']*)\'/g;',
        'export function parseMs(ms: number): string { return new Date(ms).toISOString(); }',
        'export function parseIso(str: string): number { return Date.parse(str); }',
        'export function utcMs(y: number): number { return Date.UTC(y, 0, 1); }',
        'export function isDateValue(v: unknown): boolean { return v instanceof Date; }',
        'export function clamp(n: number): number { return Math.max(0, Math.floor(n)); }',
        'export function safeBuf(s: string): Buffer { return Buffer.from(s, "utf8"); }',
        'export function localShadow(process: string): string { const x = { process: 1 }; return process + String(x.process); }',
        'export type Pr = GitPullRequest;',
        'export type Ctx = ToolContext;',
        'export { z, applyPatch, inflateRawSync, matchesGlob, createHash, createHmac, timingSafeEqual };',
      ].join('\n'),
    };
    const readVirtual = (relPath: string): string => {
      const content = virtualFiles[relPath];
      assert.ok(content !== undefined, `Unexpected read: ${relPath}`);
      return content;
    };

    assert.ok(
      auditPureModuleGraph('src/pure-transitive.ts', readVirtual).some((v) =>
        v.includes('src/shared/http/http-client.ts'),
      ),
      'Expected transitive barrel leak to flag src/shared/http/http-client.ts',
    );
    assert.ok(
      auditPureModuleGraph(
        'src/pure-empty-reexport-transitive.ts',
        readVirtual,
      ).some((v) => v.includes('src/shared/http/http-client.ts')),
      'Expected empty re-export transitive leak to flag src/shared/http/http-client.ts',
    );
    assert.deepEqual(
      auditPureModuleGraph('src/pure-clean.ts', readVirtual),
      [],
    );
  });
});
