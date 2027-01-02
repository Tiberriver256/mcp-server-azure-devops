import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as fc from 'fast-check';
import {
  AuditAction,
  BuildQueryOrder,
  BuildResult,
  BuildStatus,
} from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import {
  CommentThreadStatus,
  CommentType,
  GitPullRequestMergeStrategy,
  GitPullRequestQueryType,
  GitStatusState,
  GitVersionType,
  PullRequestAsyncStatus,
  PullRequestStatus,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { PolicyEvaluationStatus } from 'azure-devops-node-api/interfaces/PolicyInterfaces.js';
import {
  ResultDetails,
  TestOutcome,
} from 'azure-devops-node-api/interfaces/TestInterfaces.js';
import {
  SuiteExpand,
  TestSuiteType,
} from 'azure-devops-node-api/interfaces/TestPlanInterfaces.js';
import {
  BacklogType,
  TimeFrame,
} from 'azure-devops-node-api/interfaces/WorkInterfaces.js';
import {
  FieldType,
  QueryExpand,
  QueryType,
  WorkItemErrorPolicy,
  WorkItemExpand,
  WorkItemRecentActivityType,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { BUILD_QUERY_ORDER_QUEUE_TIME_DESCENDING } from '../../../features/pipelines/run-reference.ts';
import {
  SUITE_EXPAND,
  TEST_SUITE_TYPE,
} from '../../../features/test-plans/helpers.ts';
import {
  commentThreadStatusMapper,
  commentTypeMapper,
  gitVersionTypeMapper,
  pullRequestMergeStrategyMapper,
  pullRequestStatusMapper,
} from '../../enums/index.ts';
import {
  formatToolResult,
  jsonToolResult,
  textToolResult,
} from '../../registry/tool-registry.ts';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, 'src');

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

type AstNode = Record<string, unknown> & { readonly type: string };

const requireFromRepo = createRequire(
  pathToFileURL(path.join(REPO_ROOT, 'package.json')),
);
const { parseSync, visitorKeys } = requireFromRepo(
  'oxc-parser',
) as OxcParserApi;

function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

function unwrapTsExpression(node: unknown): AstNode | null {
  let current = node;
  while (isAstNode(current)) {
    if (
      current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'ParenthesizedExpression'
    ) {
      current = current['expression'];
      continue;
    }
    return current;
  }
  return null;
}

function readLiteralPrimitive(node: unknown): string | number | null {
  const unwrapped = unwrapTsExpression(node);
  if (!unwrapped) {
    return null;
  }
  if (
    unwrapped.type === 'Literal' &&
    (typeof unwrapped['value'] === 'string' ||
      typeof unwrapped['value'] === 'number')
  ) {
    return unwrapped['value'];
  }
  if (
    unwrapped.type === 'UnaryExpression' &&
    unwrapped['operator'] === '-' &&
    isAstNode(unwrapped['argument']) &&
    unwrapped['argument'].type === 'Literal' &&
    typeof unwrapped['argument']['value'] === 'number'
  ) {
    return -unwrapped['argument']['value'];
  }
  return null;
}

function readPropertyKey(prop: AstNode): string | null {
  if (prop['computed'] === true) {
    return null;
  }
  if (isAstNode(prop['key']) && prop['key'].type === 'Identifier') {
    return typeof prop['key']['name'] === 'string' ? prop['key']['name'] : null;
  }
  const lit = readLiteralPrimitive(prop['key']);
  return lit !== null ? String(lit) : null;
}

function extractConstObjectMap(
  relPath: string,
  constName: string,
): Record<string, string | number> {
  const fullPath = path.join(REPO_ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const parsed = parseSync(fullPath, source, { lang: 'ts' });
  assert.deepStrictEqual(
    parsed.errors,
    [],
    `${relPath}: failed to parse with oxc-parser`,
  );

  let found: Record<string, string | number> | null = null;

  function visit(node: unknown): void {
    if (!isAstNode(node) || found !== null) {
      return;
    }
    if (
      node.type === 'VariableDeclarator' &&
      isAstNode(node['id']) &&
      node['id'].type === 'Identifier' &&
      node['id']['name'] === constName
    ) {
      const init = unwrapTsExpression(node['init']);
      if (
        init &&
        init.type === 'ObjectExpression' &&
        Array.isArray(init['properties'])
      ) {
        const result: Record<string, string | number> = {};
        for (const prop of init['properties']) {
          if (!isAstNode(prop) || prop.type !== 'Property') {
            continue;
          }
          const key = readPropertyKey(prop);
          const value = readLiteralPrimitive(prop['value']);
          if (key !== null && value !== null) {
            result[key] = value;
          }
        }
        found = result;
        return;
      }
    }
    const keys = visitorKeys[node.type];
    if (!keys) {
      return;
    }
    for (const key of keys) {
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          visit(item);
        }
      } else {
        visit(child);
      }
    }
  }

  visit(parsed.program);
  assert.ok(
    found !== null,
    `Expected const ${constName} object literal in ${relPath}`,
  );
  return found;
}

function normalizeEnumLabel(label: string): string {
  return label.toLowerCase().replaceAll('cancelling', 'canceling');
}

function assertNameToNumberMirrorMatchesSdk(
  label: string,
  mirror: Readonly<Record<string, string | number>>,
  sdkEnum: Readonly<Record<string | number, string | number>>,
): void {
  const entries = Object.entries(mirror);
  assert.ok(entries.length > 0, `${label}: mirror must not be empty`);

  const sdkByLower = new Map<string, number>();
  for (const [k, v] of Object.entries(sdkEnum)) {
    if (typeof v === 'number') {
      sdkByLower.set(normalizeEnumLabel(k), v);
    }
  }

  for (const [mirrorKey, mirrorValue] of entries) {
    assert.strictEqual(
      typeof mirrorValue,
      'number',
      `${label}.${mirrorKey}: expected numeric value`,
    );
    const expected = sdkByLower.get(normalizeEnumLabel(mirrorKey));
    assert.strictEqual(
      mirrorValue,
      expected,
      `${label}.${mirrorKey}: mirrored value ${String(mirrorValue)} does not match SDK value ${String(expected)}`,
    );
  }
}

function assertNumberToLabelMirrorMatchesSdk(
  label: string,
  mirror: Readonly<Record<string, string | number>>,
  sdkEnum: Readonly<Record<string | number, string | number>>,
  requireFullCoverage = false,
): void {
  const entries = Object.entries(mirror);
  assert.ok(entries.length > 0, `${label}: mirror must not be empty`);

  for (const [codeKey, labelValue] of entries) {
    const numericCode = Number(codeKey);
    assert.ok(
      Number.isInteger(numericCode),
      `${label}[${codeKey}]: expected integer enum code`,
    );
    assert.strictEqual(
      typeof labelValue,
      'string',
      `${label}[${codeKey}]: expected string label`,
    );
    const sdkName = sdkEnum[numericCode];
    assert.strictEqual(
      typeof sdkName,
      'string',
      `${label}[${codeKey}]: numeric code ${numericCode} does not exist in SDK enum`,
    );
    assert.strictEqual(
      normalizeEnumLabel(labelValue as string),
      normalizeEnumLabel(sdkName as string),
      `${label}[${codeKey}]: mirrored label "${String(labelValue)}" does not match SDK name "${String(sdkName)}"`,
    );
  }

  if (requireFullCoverage) {
    const sdkNumericKeys = Object.entries(sdkEnum)
      .filter(([, v]) => typeof v === 'number')
      .map(([, v]) => String(v))
      .sort();
    const mirrorKeys = Object.keys(mirror).sort();
    assert.deepStrictEqual(
      mirrorKeys,
      sdkNumericKeys,
      `${label}: mirror must cover every numeric value in the SDK enum`,
    );
  }
}

function extractTopLevelNumericConstMapNames(
  filePath: string,
  source: string,
): string[] {
  const parsed = parseSync(filePath, source, { lang: 'ts' });
  if (parsed.errors.length > 0 || !isAstNode(parsed.program)) {
    return [];
  }
  const names: string[] = [];
  const body = Array.isArray(parsed.program['body'])
    ? parsed.program['body']
    : [];
  for (const stmt of body) {
    if (!isAstNode(stmt)) {
      continue;
    }
    const decl =
      stmt.type === 'ExportNamedDeclaration' && isAstNode(stmt['declaration'])
        ? stmt['declaration']
        : stmt;
    if (
      decl.type !== 'VariableDeclaration' ||
      decl['kind'] !== 'const' ||
      !Array.isArray(decl['declarations'])
    ) {
      continue;
    }
    for (const declarator of decl['declarations']) {
      if (
        !isAstNode(declarator) ||
        declarator.type !== 'VariableDeclarator' ||
        !isAstNode(declarator['id']) ||
        declarator['id'].type !== 'Identifier' ||
        typeof declarator['id']['name'] !== 'string'
      ) {
        continue;
      }
      const init = unwrapTsExpression(declarator['init']);
      if (
        !init ||
        init.type !== 'ObjectExpression' ||
        !Array.isArray(init['properties']) ||
        init['properties'].length < 2
      ) {
        continue;
      }
      const props = init['properties'].filter(
        (prop): prop is AstNode => isAstNode(prop) && prop.type === 'Property',
      );
      if (props.length !== init['properties'].length) {
        continue;
      }
      const allNumericValues = props.every(
        (prop) => typeof readLiteralPrimitive(prop['value']) === 'number',
      );
      const allNumericKeysToString = props.every((prop) => {
        const key = readPropertyKey(prop);
        const value = readLiteralPrimitive(prop['value']);
        return key !== null && /^-?\d+$/.test(key) && typeof value === 'string';
      });
      if (allNumericValues || allNumericKeysToString) {
        names.push(declarator['id']['name']);
      }
    }
  }
  return names;
}

function walkTsFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) {
    return out;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(fullPath, out);
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.includes('.spec.')
    ) {
      out.push(fullPath);
    }
  }
  return out;
}

function mutateEveryNestedContainer(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      mutateEveryNestedContainer(item);
    }
    value.push('__mutated_sentinel__');
    return;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      mutateEveryNestedContainer(record[key]);
      if (typeof record[key] === 'string') {
        record[key] = `${record[key]}_mutated`;
      } else if (typeof record[key] === 'number') {
        record[key] = record[key] + 1;
      } else if (typeof record[key] === 'boolean') {
        record[key] = !record[key];
      }
    }
    record['__injected__'] = true;
  }
}

const jsonLeafArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.string({ maxLength: 16 }),
  fc.integer({ min: -1000, max: 1000 }),
  fc.boolean(),
  fc.constant(null),
);

const nestedRecordArb: fc.Arbitrary<Record<string, unknown>> = fc.dictionary(
  fc
    .string({ minLength: 1, maxLength: 12 })
    .filter(
      (k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype',
    ),
  fc.oneof(
    jsonLeafArb,
    fc.array(jsonLeafArb, { maxLength: 4 }),
    fc.dictionary(
      fc
        .string({ minLength: 1, maxLength: 10 })
        .filter(
          (k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype',
        ),
      fc.oneof(jsonLeafArb, fc.array(jsonLeafArb, { maxLength: 3 })),
      { maxKeys: 4, noNullPrototype: true },
    ),
  ),
  { minKeys: 1, maxKeys: 6, noNullPrototype: true },
);

void describe('Category 1 — Repo-wide SDK Enum Mirror Parity (differential)', () => {
  void it('verifies all local enum mirrors in src/shared/enums, src/server-core, pipelines, test-plans, projects, pull-requests, work-items, and work match azure-devops-node-api 1:1', () => {
    assertNameToNumberMirrorMatchesSdk(
      'src/shared/enums/index.ts#COMMENT_THREAD_STATUS',
      extractConstObjectMap(
        'src/shared/enums/index.ts',
        'COMMENT_THREAD_STATUS',
      ),
      CommentThreadStatus,
    );
    assertNameToNumberMirrorMatchesSdk(
      'src/shared/enums/index.ts#COMMENT_TYPE',
      extractConstObjectMap('src/shared/enums/index.ts', 'COMMENT_TYPE'),
      CommentType,
    );
    assertNameToNumberMirrorMatchesSdk(
      'src/shared/enums/index.ts#PULL_REQUEST_STATUS',
      extractConstObjectMap('src/shared/enums/index.ts', 'PULL_REQUEST_STATUS'),
      PullRequestStatus,
    );
    assertNameToNumberMirrorMatchesSdk(
      'src/shared/enums/index.ts#GIT_PULL_REQUEST_MERGE_STRATEGY',
      extractConstObjectMap(
        'src/shared/enums/index.ts',
        'GIT_PULL_REQUEST_MERGE_STRATEGY',
      ),
      GitPullRequestMergeStrategy,
    );
    assertNameToNumberMirrorMatchesSdk(
      'src/shared/enums/index.ts#GIT_VERSION_TYPE',
      extractConstObjectMap('src/shared/enums/index.ts', 'GIT_VERSION_TYPE'),
      GitVersionType,
    );

    for (const key of commentThreadStatusMapper.keys) {
      assert.strictEqual(
        commentThreadStatusMapper.toEnum(key),
        CommentThreadStatus[
          Object.keys(CommentThreadStatus).find(
            (k) => k.toLowerCase() === key.toLowerCase(),
          ) as keyof typeof CommentThreadStatus
        ],
      );
    }
    for (const key of commentTypeMapper.keys) {
      assert.strictEqual(
        commentTypeMapper.toEnum(key),
        CommentType[
          Object.keys(CommentType).find(
            (k) => k.toLowerCase() === key.toLowerCase(),
          ) as keyof typeof CommentType
        ],
      );
    }
    for (const key of pullRequestStatusMapper.keys) {
      assert.strictEqual(
        pullRequestStatusMapper.toEnum(key),
        PullRequestStatus[
          Object.keys(PullRequestStatus).find(
            (k) => k.toLowerCase() === key.toLowerCase(),
          ) as keyof typeof PullRequestStatus
        ],
      );
    }
    for (const key of pullRequestMergeStrategyMapper.keys) {
      assert.strictEqual(
        pullRequestMergeStrategyMapper.toEnum(key),
        GitPullRequestMergeStrategy[
          Object.keys(GitPullRequestMergeStrategy).find(
            (k) => k.toLowerCase() === key.toLowerCase(),
          ) as keyof typeof GitPullRequestMergeStrategy
        ],
      );
    }
    for (const key of gitVersionTypeMapper.keys) {
      assert.strictEqual(
        gitVersionTypeMapper.toEnum(key),
        GitVersionType[
          Object.keys(GitVersionType).find(
            (k) => k.toLowerCase() === key.toLowerCase(),
          ) as keyof typeof GitVersionType
        ],
      );
    }

    assertNameToNumberMirrorMatchesSdk(
      'src/server-core.ts#GIT_VERSION_TYPE',
      extractConstObjectMap('src/server-core.ts', 'GIT_VERSION_TYPE'),
      GitVersionType,
    );

    assert.strictEqual(
      BUILD_QUERY_ORDER_QUEUE_TIME_DESCENDING,
      BuildQueryOrder.QueueTimeDescending,
    );

    assertNameToNumberMirrorMatchesSdk(
      'src/features/test-plans/helpers.ts#SUITE_EXPAND',
      SUITE_EXPAND,
      SuiteExpand,
    );
    assertNameToNumberMirrorMatchesSdk(
      'src/features/test-plans/helpers.ts#TEST_SUITE_TYPE',
      TEST_SUITE_TYPE,
      TestSuiteType,
    );

    assertNumberToLabelMirrorMatchesSdk(
      'src/features/projects/get-project-details/feature.ts#FIELD_TYPE_NAMES',
      extractConstObjectMap(
        'src/features/projects/get-project-details/feature.ts',
        'FIELD_TYPE_NAMES',
      ),
      FieldType,
      true,
    );

    assertNameToNumberMirrorMatchesSdk(
      'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts#BUILD_STATUS_CODE_MAP',
      extractConstObjectMap(
        'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts',
        'BUILD_STATUS_CODE_MAP',
      ),
      BuildStatus,
    );
    assertNumberToLabelMirrorMatchesSdk(
      'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts#BUILD_STATUS_LABEL_BY_CODE',
      extractConstObjectMap(
        'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts',
        'BUILD_STATUS_LABEL_BY_CODE',
      ),
      BuildStatus,
      true,
    );
    assertNameToNumberMirrorMatchesSdk(
      'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts#BUILD_RESULT_CODE_MAP',
      extractConstObjectMap(
        'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts',
        'BUILD_RESULT_CODE_MAP',
      ),
      BuildResult,
    );
    assertNumberToLabelMirrorMatchesSdk(
      'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts#BUILD_RESULT_LABEL_BY_CODE',
      extractConstObjectMap(
        'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts',
        'BUILD_RESULT_LABEL_BY_CODE',
      ),
      BuildResult,
      true,
    );

    assertNumberToLabelMirrorMatchesSdk(
      'src/features/pipelines/pipeline-revisions-core.ts#AUDIT_ACTION_LABEL_BY_CODE',
      extractConstObjectMap(
        'src/features/pipelines/pipeline-revisions-core.ts',
        'AUDIT_ACTION_LABEL_BY_CODE',
      ),
      AuditAction,
      true,
    );

    assertNameToNumberMirrorMatchesSdk(
      'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts#PR_STATUS_CODE_MAP',
      extractConstObjectMap(
        'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts',
        'PR_STATUS_CODE_MAP',
      ),
      PullRequestStatus,
    );
    assertNumberToLabelMirrorMatchesSdk(
      'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts#PR_STATUS_LABEL_BY_CODE',
      extractConstObjectMap(
        'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts',
        'PR_STATUS_LABEL_BY_CODE',
      ),
      PullRequestStatus,
    );
    assertNumberToLabelMirrorMatchesSdk(
      'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts#MERGE_STATUS_LABEL_BY_CODE',
      extractConstObjectMap(
        'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts',
        'MERGE_STATUS_LABEL_BY_CODE',
      ),
      PullRequestAsyncStatus,
      true,
    );

    assertNumberToLabelMirrorMatchesSdk(
      'src/features/pull-requests/pr-comment-core.ts#COMMENT_TYPE_LABEL_BY_CODE',
      extractConstObjectMap(
        'src/features/pull-requests/pr-comment-core.ts',
        'COMMENT_TYPE_LABEL_BY_CODE',
      ),
      CommentType,
      true,
    );

    assertNameToNumberMirrorMatchesSdk(
      'src/features/pull-requests/pr-commits-core.ts#PR_COMMIT_QUERY_TYPE_CODE',
      extractConstObjectMap(
        'src/features/pull-requests/pr-commits-core.ts',
        'PR_COMMIT_QUERY_TYPE_CODE',
      ),
      GitPullRequestQueryType,
    );
    assertNumberToLabelMirrorMatchesSdk(
      'src/features/pull-requests/pr-commits-core.ts#PR_STATUS_LABEL_BY_CODE',
      extractConstObjectMap(
        'src/features/pull-requests/pr-commits-core.ts',
        'PR_STATUS_LABEL_BY_CODE',
      ),
      PullRequestStatus,
    );
    assertNumberToLabelMirrorMatchesSdk(
      'src/features/pull-requests/pr-commits-core.ts#MERGE_STATUS_LABEL_BY_CODE',
      extractConstObjectMap(
        'src/features/pull-requests/pr-commits-core.ts',
        'MERGE_STATUS_LABEL_BY_CODE',
      ),
      PullRequestAsyncStatus,
      true,
    );

    assertNameToNumberMirrorMatchesSdk(
      'src/features/work-items/batch-work-items-core.ts#BATCH_EXPAND_VALUES',
      extractConstObjectMap(
        'src/features/work-items/batch-work-items-core.ts',
        'BATCH_EXPAND_VALUES',
      ),
      WorkItemExpand,
    );
    assertNameToNumberMirrorMatchesSdk(
      'src/features/work-items/batch-work-items-core.ts#BATCH_ERROR_POLICY_VALUES',
      extractConstObjectMap(
        'src/features/work-items/batch-work-items-core.ts',
        'BATCH_ERROR_POLICY_VALUES',
      ),
      WorkItemErrorPolicy,
    );

    assertNameToNumberMirrorMatchesSdk(
      'src/features/work-items/saved-query-core.ts#SAVED_QUERY_EXPAND_VALUES',
      extractConstObjectMap(
        'src/features/work-items/saved-query-core.ts',
        'SAVED_QUERY_EXPAND_VALUES',
      ),
      QueryExpand,
    );
    assertNumberToLabelMirrorMatchesSdk(
      'src/features/work-items/saved-query-core.ts#QUERY_TYPE_NAMES',
      extractConstObjectMap(
        'src/features/work-items/saved-query-core.ts',
        'QUERY_TYPE_NAMES',
      ),
      QueryType,
      true,
    );

    assertNumberToLabelMirrorMatchesSdk(
      'src/features/work/backlog-core.ts#BACKLOG_TYPE_LABELS',
      extractConstObjectMap(
        'src/features/work/backlog-core.ts',
        'BACKLOG_TYPE_LABELS',
      ),
      BacklogType,
      true,
    );

    assertNumberToLabelMirrorMatchesSdk(
      'src/features/work/iteration-core.ts#TIME_FRAME_LABELS',
      extractConstObjectMap(
        'src/features/work/iteration-core.ts',
        'TIME_FRAME_LABELS',
      ),
      TimeFrame,
      true,
    );

    assertNameToNumberMirrorMatchesSdk(
      'src/features/pipelines/get-build-test-results/test-results-aggregator.ts#TEST_OUTCOME',
      extractConstObjectMap(
        'src/features/pipelines/get-build-test-results/test-results-aggregator.ts',
        'TEST_OUTCOME',
      ),
      TestOutcome,
    );
    assertNameToNumberMirrorMatchesSdk(
      'src/features/pipelines/get-build-test-results/test-results-aggregator.ts#RESULT_DETAILS',
      extractConstObjectMap(
        'src/features/pipelines/get-build-test-results/test-results-aggregator.ts',
        'RESULT_DETAILS',
      ),
      ResultDetails,
    );

    assertNameToNumberMirrorMatchesSdk(
      'src/features/pull-requests/get-pull-request-checks/check-mapper.ts#GIT_STATUS_STATE',
      extractConstObjectMap(
        'src/features/pull-requests/get-pull-request-checks/check-mapper.ts',
        'GIT_STATUS_STATE',
      ),
      GitStatusState,
    );
    assertNameToNumberMirrorMatchesSdk(
      'src/features/pull-requests/get-pull-request-checks/check-mapper.ts#POLICY_EVALUATION_STATUS',
      extractConstObjectMap(
        'src/features/pull-requests/get-pull-request-checks/check-mapper.ts',
        'POLICY_EVALUATION_STATUS',
      ),
      PolicyEvaluationStatus,
    );

    assertNumberToLabelMirrorMatchesSdk(
      'src/features/work-items/list-my-work-items/my-work-items-query.ts#ACTIVITY_TYPE_BY_CODE',
      extractConstObjectMap(
        'src/features/work-items/list-my-work-items/my-work-items-query.ts',
        'ACTIVITY_TYPE_BY_CODE',
      ),
      WorkItemRecentActivityType,
      true,
    );
  });

  void it('ensures every non-test numeric const enum mirror in src/ (by comment or alongside azure-devops-node-api/interfaces/ import) is registered per constant in this parity suite', () => {
    const coveredMaps = new Set([
      'src/shared/enums/index.ts#COMMENT_THREAD_STATUS',
      'src/shared/enums/index.ts#COMMENT_TYPE',
      'src/shared/enums/index.ts#PULL_REQUEST_STATUS',
      'src/shared/enums/index.ts#GIT_PULL_REQUEST_MERGE_STRATEGY',
      'src/shared/enums/index.ts#GIT_VERSION_TYPE',
      'src/server-core.ts#GIT_VERSION_TYPE',
      'src/features/pipelines/get-build-test-results/test-results-aggregator.ts#TEST_OUTCOME',
      'src/features/pipelines/get-build-test-results/test-results-aggregator.ts#RESULT_DETAILS',
      'src/features/test-plans/helpers.ts#SUITE_EXPAND',
      'src/features/test-plans/helpers.ts#TEST_SUITE_TYPE',
      'src/features/projects/get-project-details/feature.ts#FIELD_TYPE_NAMES',
      'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts#BUILD_STATUS_CODE_MAP',
      'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts#BUILD_STATUS_LABEL_BY_CODE',
      'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts#BUILD_RESULT_CODE_MAP',
      'src/features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts#BUILD_RESULT_LABEL_BY_CODE',
      'src/features/pipelines/pipeline-revisions-core.ts#AUDIT_ACTION_LABEL_BY_CODE',
      'src/features/pull-requests/get-pull-request-checks/check-mapper.ts#GIT_STATUS_STATE',
      'src/features/pull-requests/get-pull-request-checks/check-mapper.ts#POLICY_EVALUATION_STATUS',
      'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts#PR_STATUS_CODE_MAP',
      'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts#PR_STATUS_LABEL_BY_CODE',
      'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts#MERGE_STATUS_LABEL_BY_CODE',
      'src/features/pull-requests/pr-comment-core.ts#COMMENT_TYPE_LABEL_BY_CODE',
      'src/features/pull-requests/pr-commits-core.ts#PR_COMMIT_QUERY_TYPE_CODE',
      'src/features/pull-requests/pr-commits-core.ts#PR_STATUS_LABEL_BY_CODE',
      'src/features/pull-requests/pr-commits-core.ts#MERGE_STATUS_LABEL_BY_CODE',
      'src/features/work-items/batch-work-items-core.ts#BATCH_EXPAND_VALUES',
      'src/features/work-items/batch-work-items-core.ts#BATCH_ERROR_POLICY_VALUES',
      'src/features/work-items/list-my-work-items/my-work-items-query.ts#ACTIVITY_TYPE_BY_CODE',
      'src/features/work-items/saved-query-core.ts#SAVED_QUERY_EXPAND_VALUES',
      'src/features/work-items/saved-query-core.ts#QUERY_TYPE_NAMES',
      'src/features/work/backlog-core.ts#BACKLOG_TYPE_LABELS',
      'src/features/work/iteration-core.ts#TIME_FRAME_LABELS',
    ]);

    const nonSdkNumericMaps = new Set([
      'src/features/pull-requests/list-my-pull-requests/my-pull-requests.ts#VOTE_LABEL_BY_NUMBER',
    ]);

    const mirrorCommentPattern =
      /mirror[s]?\s+`[^`]+`\s+from\s+`azure-devops-node-api|Local numeric enum mirrors for `azure-devops-node-api/i;
    const discoveredMaps = new Set<string>();
    const uncovered: string[] = [];

    for (const filePath of walkTsFiles(SRC_ROOT)) {
      const rel = path.relative(REPO_ROOT, filePath).replaceAll(path.sep, '/');
      if (rel.startsWith('src/shared/test/')) {
        continue;
      }
      const source = fs.readFileSync(filePath, 'utf8');
      const hasMirrorComment = mirrorCommentPattern.test(source);
      const hasSdkInterfaceImport = source.includes(
        'azure-devops-node-api/interfaces/',
      );
      if (!hasMirrorComment && !hasSdkInterfaceImport) {
        continue;
      }
      const mapNames = extractTopLevelNumericConstMapNames(filePath, source);
      if (hasMirrorComment && mapNames.length === 0) {
        uncovered.push(rel);
        continue;
      }
      for (const constName of mapNames) {
        const id = `${rel}#${constName}`;
        discoveredMaps.add(id);
        if (!coveredMaps.has(id) && !nonSdkNumericMaps.has(id)) {
          uncovered.push(id);
        }
      }
    }

    assert.deepStrictEqual(
      uncovered,
      [],
      `Found new SDK enum mirror maps not covered by differential parity checks:\n${uncovered.join('\n')}`,
    );

    const staleCovered = [...coveredMaps].filter(
      (id) => !discoveredMaps.has(id),
    );
    assert.deepStrictEqual(
      staleCovered,
      [],
      `Found stale coveredMaps entries no longer present in src/:\n${staleCovered.join('\n')}`,
    );

    const staleAllowlist = [...nonSdkNumericMaps].filter(
      (id) => !discoveredMaps.has(id),
    );
    assert.deepStrictEqual(
      staleAllowlist,
      [],
      `Found stale nonSdkNumericMaps entries no longer present in src/:\n${staleAllowlist.join('\n')}`,
    );
  });
});

void describe('Category 1 — Output Defensive-Isolation & Boundary Safety', () => {
  void it('proves mutating any nested object or array in structuredContent never mutates caller-owned inputs', async () => {
    await fc.assert(
      fc.property(nestedRecordArb, (input) => {
        const snapshot = structuredClone(input);

        const jsonRes = jsonToolResult(input);
        assert.ok(jsonRes.structuredContent);
        mutateEveryNestedContainer(jsonRes.structuredContent);
        assert.deepStrictEqual(
          input,
          snapshot,
          'jsonToolResult structuredContent mutation leaked into caller input',
        );

        const textRes = textToolResult(input, 'raw');
        assert.ok(textRes.structuredContent);
        mutateEveryNestedContainer(textRes.structuredContent);
        assert.deepStrictEqual(
          input,
          snapshot,
          'textToolResult structuredContent mutation leaked into caller input',
        );

        const formattedRes = formatToolResult(input, {
          includeStructuredContent: true,
        });
        assert.ok(formattedRes.structuredContent);
        mutateEveryNestedContainer(formattedRes.structuredContent);
        assert.deepStrictEqual(
          input,
          snapshot,
          'formatToolResult structuredContent mutation leaked into caller input',
        );
      }),
      { numRuns: 100 },
    );
  });

  void it('proves enumerable getters on plain input objects are evaluated at most once during jsonToolResult and textToolResult', () => {
    let topLevelReads = 0;
    let nestedReads = 0;

    const nested: Record<string, unknown> = {};
    Object.defineProperty(nested, 'computed', {
      enumerable: true,
      get() {
        nestedReads += 1;
        return `nested-${nestedReads}`;
      },
    });

    const input: Record<string, unknown> = { nested };
    Object.defineProperty(input, 'title', {
      enumerable: true,
      get() {
        topLevelReads += 1;
        return `top-${topLevelReads}`;
      },
    });

    const res = jsonToolResult(input);
    assert.strictEqual(
      topLevelReads,
      1,
      `jsonToolResult evaluated top-level getter ${topLevelReads} times (expected 1)`,
    );
    assert.strictEqual(
      nestedReads,
      1,
      `jsonToolResult evaluated nested getter ${nestedReads} times (expected 1)`,
    );
    assert.strictEqual(res.structuredContent?.['title'], 'top-1');
    const firstContent = res.content[0];
    assert.ok(firstContent !== undefined);
    assert.deepStrictEqual(
      JSON.parse(firstContent.text),
      res.structuredContent,
    );

    let textReads = 0;
    const textInput: Record<string, unknown> = {};
    Object.defineProperty(textInput, 'summary', {
      enumerable: true,
      get() {
        textReads += 1;
        return `summary-${textReads}`;
      },
    });

    const textRes = textToolResult(textInput, 'raw payload');
    assert.strictEqual(
      textReads,
      1,
      `textToolResult evaluated getter ${textReads} times (expected 1)`,
    );
    assert.strictEqual(textRes.structuredContent?.['summary'], 'summary-1');
  });

  void it('proves enumerable getters on plain input objects are evaluated at most once during formatToolResult with includeStructuredContent', () => {
    let getterReads = 0;
    const input: Record<string, unknown> = {};
    Object.defineProperty(input, 'dynamicValue', {
      enumerable: true,
      get() {
        getterReads += 1;
        return `val-${getterReads}`;
      },
    });

    const res = formatToolResult(input, { includeStructuredContent: true });
    assert.strictEqual(
      getterReads,
      1,
      `formatToolResult evaluated getter ${getterReads} times (expected 1 — single-pass normalization must feed both text and structuredContent)`,
    );
    assert.strictEqual(res.structuredContent?.['dynamicValue'], 'val-1');
    const firstFormatted = res.content[0];
    assert.ok(firstFormatted !== undefined);
    assert.deepStrictEqual(
      JSON.parse(firstFormatted.text),
      res.structuredContent,
    );
  });

  void it('proves own __proto__ keys cannot pollute Object.prototype and are safely neutralized across tool result formatters', () => {
    const payload = JSON.parse(
      '{"__proto__":{"pollutedCategory1":true},"nested":{"__proto__":{"nestedPolluted":true},"ok":1}}',
    ) as Record<string, unknown>;

    const results = [
      jsonToolResult(payload),
      textToolResult(payload, 'verbatim'),
      formatToolResult(payload, { includeStructuredContent: true }),
    ];

    for (const res of results) {
      assert.strictEqual(
        Object.hasOwn(Object.prototype, 'pollutedCategory1'),
        false,
        'Object.prototype must not be polluted by top-level __proto__',
      );
      assert.strictEqual(
        Object.hasOwn(Object.prototype, 'nestedPolluted'),
        false,
        'Object.prototype must not be polluted by nested __proto__',
      );
      assert.ok(res.structuredContent);
      assert.strictEqual(
        Object.getPrototypeOf(res.structuredContent),
        Object.prototype,
        'structuredContent must keep standard Object.prototype',
      );
      assert.strictEqual(
        Object.hasOwn(res.structuredContent, '__proto__'),
        true,
        'own __proto__ key must be preserved as a safe own data property',
      );
      const nested = res.structuredContent['nested'] as Record<string, unknown>;
      assert.strictEqual(
        Object.getPrototypeOf(nested),
        Object.prototype,
        'nested object must keep standard Object.prototype',
      );
      assert.strictEqual(
        Object.hasOwn(nested, '__proto__'),
        true,
        'nested own __proto__ key must be preserved as a safe own data property',
      );
      assert.strictEqual(
        (res.structuredContent as { pollutedCategory1?: unknown })
          .pollutedCategory1,
        undefined,
      );
    }
  });

  void it('proves toJSON getters are read once, receive the JSON.stringify key argument, and boxed primitives unbox identically to JSON.stringify', () => {
    const createSingleReadPayload = () => {
      let rootToJsonReads = 0;
      let nestedToJsonReads = 0;
      const nested: Record<string, unknown> = {};
      Object.defineProperty(nested, 'toJSON', {
        configurable: true,
        enumerable: false,
        get() {
          nestedToJsonReads += 1;
          return (key: string) => ({
            nestedKey: key,
            readCount: nestedToJsonReads,
          });
        },
      });
      const root: Record<string, unknown> = {};
      Object.defineProperty(root, 'toJSON', {
        configurable: true,
        enumerable: false,
        get() {
          rootToJsonReads += 1;
          return (key: string) => ({
            rootKey: key,
            child: nested,
          });
        },
      });
      return {
        root,
        getReads: () => ({ rootToJsonReads, nestedToJsonReads }),
      };
    };

    const jsonCase = createSingleReadPayload();
    const jsonRes = jsonToolResult(jsonCase.root);
    assert.deepStrictEqual(jsonCase.getReads(), {
      rootToJsonReads: 1,
      nestedToJsonReads: 1,
    });
    assert.deepStrictEqual(jsonRes.structuredContent, {
      rootKey: '',
      child: { nestedKey: 'child', readCount: 1 },
    });

    const textCase = createSingleReadPayload();
    const textRes = textToolResult(textCase.root, 'raw');
    assert.deepStrictEqual(textCase.getReads(), {
      rootToJsonReads: 1,
      nestedToJsonReads: 1,
    });
    assert.deepStrictEqual(textRes.structuredContent, {
      rootKey: '',
      child: { nestedKey: 'child', readCount: 1 },
    });

    const formatCase = createSingleReadPayload();
    const formatRes = formatToolResult(formatCase.root, {
      includeStructuredContent: true,
    });
    assert.deepStrictEqual(formatCase.getReads(), {
      rootToJsonReads: 1,
      nestedToJsonReads: 1,
    });
    assert.deepStrictEqual(formatRes.structuredContent, {
      rootKey: '',
      child: { nestedKey: 'child', readCount: 1 },
    });

    const keyAwareItem = {
      toJSON(key: string) {
        return `key:${key}`;
      },
    };
    const keyPayload: Record<string, unknown> = {
      namedProp: keyAwareItem,
      items: [keyAwareItem, keyAwareItem],
    };
    const serializedKeyPayload = JSON.stringify(keyPayload);
    const expectedKeyPayload = JSON.parse(serializedKeyPayload) as Record<
      string,
      unknown
    >;
    assert.deepStrictEqual(
      jsonToolResult(keyPayload).structuredContent,
      expectedKeyPayload,
    );
    assert.deepStrictEqual(
      formatToolResult(keyPayload, { includeStructuredContent: true })
        .structuredContent,
      expectedKeyPayload,
    );

    const boxedPayload: Record<string, unknown> = {
      str: Object('hi'),
      num: Object(42),
      nan: Object(Number.NaN),
      inf: Object(Number.POSITIVE_INFINITY),
      yes: Object(true),
      no: Object(false),
      taggedStr: Object.assign(Object('hi') as object, {
        [Symbol.toStringTag]: 'Custom',
      }),
      taggedNum: Object.assign(Object(42) as object, {
        [Symbol.toStringTag]: 'Custom',
      }),
      taggedBool: Object.assign(Object(true) as object, {
        [Symbol.toStringTag]: 'Custom',
      }),
      arr: [Object('a'), Object(7), Object(false)],
    };
    const serializedBoxed = JSON.stringify(boxedPayload);
    const expectedBoxed = JSON.parse(serializedBoxed) as Record<
      string,
      unknown
    >;
    for (const res of [
      jsonToolResult(boxedPayload),
      textToolResult(boxedPayload, 'raw'),
      formatToolResult(boxedPayload, { includeStructuredContent: true }),
    ]) {
      assert.deepStrictEqual(res.structuredContent, expectedBoxed);
    }
    const boxedContent = jsonToolResult(boxedPayload).content[0];
    assert.ok(boxedContent !== undefined);
    assert.deepStrictEqual(JSON.parse(boxedContent.text), expectedBoxed);

    const boxedBigIntPayloads: Array<Record<string, unknown>> = [
      { value: Object(1n) },
      {
        value: Object.defineProperty(Object(1n), Symbol.toStringTag, {
          value: 'Custom',
          configurable: true,
        }),
      },
    ];
    for (const bigIntPayload of boxedBigIntPayloads) {
      assert.throws(() => JSON.stringify(bigIntPayload), {
        name: 'TypeError',
        message: /BigInt/,
      });
      assert.throws(() => jsonToolResult(bigIntPayload), {
        name: 'TypeError',
        message: /BigInt/,
      });
      assert.throws(() => textToolResult(bigIntPayload, 'raw'), {
        name: 'TypeError',
        message: /BigInt/,
      });
      assert.throws(
        () =>
          formatToolResult(bigIntPayload, { includeStructuredContent: true }),
        {
          name: 'TypeError',
          message: /BigInt/,
        },
      );
    }
  });
});
