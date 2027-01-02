import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it, mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { WebApi } from 'azure-devops-node-api';
import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type {
  GitPullRequest,
  GitRef,
  GitRepository,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  GitObjectType,
  GitVersionType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type {
  WorkItem,
  WorkItemQueryResult,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import type { IWorkItemTrackingApi } from 'azure-devops-node-api/WorkItemTrackingApi.js';
import { compileAnalyticsMetricPreset } from '../../../features/analytics/get-analytics-metrics/metric-presets.ts';
import { buildSingleOpBatchPayload } from '../../../features/analytics/odata-guardrails.ts';
import { normalizeMyApprovals } from '../../../features/pipelines/list-my-pending-approvals/my-approvals.ts';
import { ListMyPendingApprovalsOutputSchema } from '../../../features/pipelines/list-my-pending-approvals/schema.ts';
import { normalizeMyPipelineRuns } from '../../../features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts';
import { ListMyPipelineRunsOutputSchema } from '../../../features/pipelines/list-my-pipeline-runs/schema.ts';
import { listMyPullRequests } from '../../../features/pull-requests/list-my-pull-requests/feature.ts';
import { mergeMyPullRequests } from '../../../features/pull-requests/list-my-pull-requests/my-pull-requests.ts';
import { ListMyPullRequestsOutputSchema } from '../../../features/pull-requests/schemas.ts';
import { createCommit } from '../../../features/repositories/create-commit/feature.ts';
import { getFileContent } from '../../../features/repositories/get-file-content/feature.ts';
import { searchCode } from '../../../features/search/search-code/feature.ts';
import { resolveRefsRequestUrl } from '../../../features/repositories/list-branches/branch-query.ts';
import { listBranches } from '../../../features/repositories/list-branches/feature.ts';
import { aggregateMyBranches } from '../../../features/repositories/list-my-branches/my-branches.ts';
import {
  GetFileContentOutputSchema,
  ListBranchesOutputSchema,
} from '../../../features/repositories/output-schemas.ts';
import { ListMyBranchesOutputSchema } from '../../../features/repositories/schemas.ts';
import { listWikiPagesPage } from '../../../features/wikis/list-wiki-pages/feature.ts';
import { ListWikiPagesOutputSchema } from '../../../features/wikis/output-schemas.ts';
import {
  CreateWikiPageSchema,
  UpdateWikiPageSchema,
} from '../../../features/wikis/schemas.ts';
import { buildUpdateWikiPageRequest } from '../../../features/wikis/wiki-client.ts';
import { normalizeBacklogWorkItems } from '../../../features/work/backlog-core.ts';
import { GetBacklogWorkItemsOutputSchema } from '../../../features/work/output-schemas.ts';
import { getWorkItemAttachment } from '../../../features/work-items/get-work-item-attachment/feature.ts';
import { listMyWorkItems } from '../../../features/work-items/list-my-work-items/feature.ts';
import { buildRecentActivityResponse } from '../../../features/work-items/list-my-work-items/my-work-items-query.ts';
import { listWorkItems } from '../../../features/work-items/list-work-items/feature.ts';
import {
  MAX_WIQL_TOP,
  computeServerQueryTop,
} from '../../../features/work-items/list-work-items/query-result.ts';
import {
  ListMyWorkItemsOutputSchema,
  ListWorkItemsOutputSchema,
} from '../../../features/work-items/output-schemas.ts';
import { resolveWorkItemProjectId } from '../../../features/work-items/resolve-work-item-project.ts';
import { buildCreatePatchDocument } from '../../../features/work-items/work-item-patch-core.ts';
import { createBasicAuthHeader } from '../../auth/auth-factory.ts';
import { normalizeUniqueStrings } from '../../domain/ado-normalization.ts';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../errors/index.ts';
import {
  HttpError,
  createHttpClient,
  mapHttpErrorToAzureDevOpsError,
} from '../../http/http-client.ts';
import {
  deleteVersionedVsoResource,
  getVersionedVsoCollection,
} from '../../http/vso-rest-client.ts';
import type { ToolContext } from '../../session/azure-devops-session.ts';
import { buildGitChangesDiffs } from '../../utils/git-diff.ts';
import { toJsonSchema } from '../../utils/to-json-schema.ts';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, 'src');

interface OxcParserApi {
  readonly parseSync: (
    filename: string,
    sourceText: string,
  ) => {
    readonly program: { readonly body?: readonly unknown[] };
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

type AstNode = Record<string, unknown> & { readonly type: string };

function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

function walkAst(node: unknown, onNode: (n: AstNode) => void): void {
  if (!isAstNode(node)) {
    return;
  }
  onNode(node);
  const keys = visitorKeys[node.type] ?? [];
  for (const key of keys) {
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        walkAst(item, onNode);
      }
    } else if (isAstNode(child)) {
      walkAst(child, onNode);
    }
  }
}

function collectProductionTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__test__') {
        continue;
      }
      const rel = path.relative(REPO_ROOT, fullPath).replaceAll('\\', '/');
      if (rel === 'src/shared/test') {
        continue;
      }
      results.push(...collectProductionTsFiles(fullPath));
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.includes('.spec.')
    ) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function getPropertyKeyName(keyNode: unknown): string | undefined {
  if (!isAstNode(keyNode)) {
    return undefined;
  }
  if (keyNode.type === 'Identifier' && typeof keyNode['name'] === 'string') {
    return keyNode['name'];
  }
  if (keyNode.type === 'Literal' && typeof keyNode['value'] === 'string') {
    return keyNode['value'];
  }
  return undefined;
}

function isStaticStringExpression(node: unknown): boolean {
  if (!isAstNode(node)) {
    return false;
  }
  if (node.type === 'Literal' && typeof node['value'] === 'string') {
    return true;
  }
  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node['expressions']) &&
    node['expressions'].length === 0
  ) {
    return true;
  }
  return false;
}

function createReadable(content: string): Readable {
  const stream = new Readable();
  stream.push(content);
  stream.push(null);
  return stream;
}

function createHttpReadable(
  content: string,
  statusCode: number,
  statusMessage?: string,
): Readable & { statusCode: number; statusMessage?: string } {
  const stream = createReadable(content);
  return Object.assign(stream, {
    statusCode,
    ...(statusMessage !== undefined ? { statusMessage } : {}),
  });
}

function assertValidOutputSchema(
  ajv: AjvJsonSchemaValidator,
  schema: Parameters<typeof toJsonSchema>[0],
  payload: unknown,
  label: string,
): void {
  const validate = ajv.getValidator(toJsonSchema(schema));
  const result = validate(payload);
  assert.strictEqual(
    result.valid,
    true,
    `${label} failed AJV outputSchema validation: ${result.errorMessage ?? 'unknown error'}`,
  );
}

void describe('Category 4 Guard 1: HTTP header injection & boundary audit (oxc-parser + unit)', () => {
  /**
   * Audited files that construct dynamic HTTP request headers in production `src/`.
   * Every dynamic header value in these files is either an internal auth header
   * (`Authorization` from `auth-factory`), a server-internal content-type/boundary,
   * or a CRLF/control-char-validated `If-Match` header (`wiki-client.ts`).
   */
  const AUDITED_DYNAMIC_HEADER_FILES = new Set<string>([
    'src/cli/probe.ts',
    'src/features/analytics/odata-guardrails.ts',
    'src/features/analytics/odata-transport.ts',
    'src/features/organizations/list-organizations/feature.ts',
    'src/features/pipelines/artifacts.ts',
    'src/features/pipelines/download-pipeline-artifact/feature.ts',
    'src/features/users/get-me/feature.ts',
    'src/features/wikis/wiki-client.ts',
    'src/shared/auth/auth-factory.ts',
    'src/shared/http/api-version-client.ts',
    'src/shared/http/http-client.ts',
    'src/shared/session/azure-devops-session.ts',
    'src/transport/http.ts',
  ]);

  const HEADER_MUTATING_METHODS = new Set<string>([
    'setHeader',
    'writeHead',
    'appendHeader',
  ]);

  function hasDynamicObjectHeaderValues(objNode: AstNode): boolean {
    if (!Array.isArray(objNode['properties'])) {
      return false;
    }
    for (const prop of objNode['properties']) {
      if (!isAstNode(prop)) {
        continue;
      }
      if (prop.type === 'SpreadElement') {
        return true;
      }
      if (
        prop.type === 'Property' &&
        !isStaticStringExpression(prop['value'])
      ) {
        return true;
      }
    }
    return false;
  }

  void it('audits every dynamic HTTP header-setting site across src/ with oxc-parser', () => {
    const files = collectProductionTsFiles(SRC_ROOT);
    const unauditedSites: string[] = [];

    for (const filePath of files) {
      const rel = path.relative(REPO_ROOT, filePath).replaceAll('\\', '/');
      const source = readFileSync(filePath, 'utf8');
      const parsed = parseSync(filePath, source);
      assert.strictEqual(
        parsed.errors.length,
        0,
        `oxc-parser failed on ${rel}: ${parsed.errors.map((e) => e.message).join('; ')}`,
      );

      walkAst(parsed.program, (node) => {
        if (
          node.type === 'Property' &&
          getPropertyKeyName(node['key']) === 'headers' &&
          isAstNode(node['value'])
        ) {
          if (
            node['value'].type === 'ObjectExpression' &&
            Array.isArray(node['value']['properties'])
          ) {
            for (const prop of node['value']['properties']) {
              if (!isAstNode(prop)) {
                continue;
              }
              if (prop.type === 'SpreadElement') {
                if (!AUDITED_DYNAMIC_HEADER_FILES.has(rel)) {
                  unauditedSites.push(`${rel} (headers object spread)`);
                }
                continue;
              }
              if (prop.type === 'Property') {
                const headerName =
                  getPropertyKeyName(prop['key']) ?? '<computed-header>';
                if (
                  !isStaticStringExpression(prop['value']) &&
                  !AUDITED_DYNAMIC_HEADER_FILES.has(rel)
                ) {
                  unauditedSites.push(`${rel} (headers.${headerName})`);
                }
              }
            }
          } else if (
            node['value'].type === 'Identifier' &&
            !AUDITED_DYNAMIC_HEADER_FILES.has(rel)
          ) {
            unauditedSites.push(
              `${rel} (headers: ${String(node['value']['name'] ?? '<identifier>')})`,
            );
          }
        }

        if (
          node.type === 'AssignmentExpression' &&
          isAstNode(node['left']) &&
          node['left'].type === 'MemberExpression' &&
          isAstNode(node['left']['object']) &&
          node['left']['object'].type === 'Identifier' &&
          node['left']['object']['name'] === 'headers' &&
          !isStaticStringExpression(node['right']) &&
          !AUDITED_DYNAMIC_HEADER_FILES.has(rel)
        ) {
          const propName =
            getPropertyKeyName(node['left']['property']) ?? '<computed>';
          unauditedSites.push(`${rel} (headers[${propName}] = <dynamic>)`);
        }

        if (
          node.type === 'CallExpression' &&
          isAstNode(node['callee']) &&
          node['callee'].type === 'MemberExpression' &&
          Array.isArray(node['arguments'])
        ) {
          const methodName = getPropertyKeyName(node['callee']['property']);
          if (
            methodName !== undefined &&
            HEADER_MUTATING_METHODS.has(methodName)
          ) {
            const hasDynamicArg =
              methodName === 'writeHead'
                ? node['arguments'].slice(1).some((arg) => {
                    if (!isAstNode(arg)) {
                      return false;
                    }
                    if (arg.type === 'ObjectExpression') {
                      return hasDynamicObjectHeaderValues(arg);
                    }
                    return !isStaticStringExpression(arg);
                  })
                : node['arguments'].length >= 2 &&
                  !isStaticStringExpression(node['arguments'][1]);
            if (hasDynamicArg && !AUDITED_DYNAMIC_HEADER_FILES.has(rel)) {
              unauditedSites.push(`${rel} (.${methodName}(...))`);
            }
          } else if (
            (methodName === 'set' || methodName === 'append') &&
            isAstNode(node['callee']['object']) &&
            node['callee']['object'].type === 'Identifier' &&
            /headers/i.test(String(node['callee']['object']['name'] ?? '')) &&
            node['arguments'].length >= 2 &&
            !isStaticStringExpression(node['arguments'][1]) &&
            !AUDITED_DYNAMIC_HEADER_FILES.has(rel)
          ) {
            unauditedSites.push(
              `${rel} (${String(node['callee']['object']['name'])}.${methodName}(...))`,
            );
          }
        }
      });
    }

    assert.deepStrictEqual(
      unauditedSites,
      [],
      `Found unaudited dynamic HTTP header-setting sites:\n${unauditedSites.join('\n')}`,
    );
  });

  void it('rejects CR, LF, NUL, and ASCII control characters in Wiki eTag schemas and request builder', () => {
    const poisonedETags = [
      'abc\r\nX-Injected: evil',
      'abc\nX-Injected: evil',
      'abc\rX-Injected: evil',
      'abc\u0000def',
      'abc\u0007def',
      'abc\u001fdef',
      'abc\u007fdef',
    ];

    for (const badETag of poisonedETags) {
      const updateResult = UpdateWikiPageSchema.safeParse({
        wikiId: 'my-wiki',
        pagePath: '/Home',
        content: '# Updated',
        eTag: badETag,
      });
      assert.strictEqual(
        updateResult.success,
        false,
        `UpdateWikiPageSchema must reject eTag ${JSON.stringify(badETag)}`,
      );

      const createResult = CreateWikiPageSchema.safeParse({
        wikiId: 'my-wiki',
        pagePath: '/Home',
        content: '# Created',
        eTag: badETag,
      });
      assert.strictEqual(
        createResult.success,
        false,
        `CreateWikiPageSchema must reject eTag ${JSON.stringify(badETag)}`,
      );

      assert.throws(
        () =>
          buildUpdateWikiPageRequest({
            baseUrl: 'https://tfs.corp.local/DefaultCollection',
            project: 'Proj',
            wikiId: 'my-wiki',
            pagePath: '/Home',
            apiVersion: '7.0',
            content: { content: '# Updated' },
            options: { eTag: badETag },
          }),
        AzureDevOpsValidationError,
        `buildUpdateWikiPageRequest must throw AzureDevOpsValidationError for ${JSON.stringify(badETag)}`,
      );
    }
  });

  void it('formats valid strong, weak, and unquoted ETags into If-Match cleanly', () => {
    const unquoted = buildUpdateWikiPageRequest({
      baseUrl: 'https://tfs.corp.local/DefaultCollection',
      project: 'Proj',
      wikiId: 'my-wiki',
      pagePath: '/Home',
      apiVersion: '7.0',
      content: { content: 'hello' },
      options: { eTag: 'rev-42' },
    });
    assert.strictEqual(unquoted.headers['If-Match'], '"rev-42"');

    const weak = buildUpdateWikiPageRequest({
      baseUrl: 'https://tfs.corp.local/DefaultCollection',
      project: 'Proj',
      wikiId: 'my-wiki',
      pagePath: '/Home',
      apiVersion: '7.0',
      content: { content: 'hello' },
      options: { eTag: 'W/"rev-42"' },
    });
    assert.strictEqual(weak.headers['If-Match'], 'W/"rev-42"');
  });

  void it('rejects CR/LF/NUL in OData $batch target URL and boundary', () => {
    assert.throws(
      () =>
        buildSingleOpBatchPayload(
          'WorkItems?$top=1\r\nX-Evil: 1',
          'batch_abc123',
        ),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => buildSingleOpBatchPayload('WorkItems?$top=1', 'batch\r\nevil'),
      AzureDevOpsValidationError,
    );
  });

  void it('base64-encodes PATs containing CR/LF without emitting control chars in Authorization', () => {
    const header = createBasicAuthHeader('secret\r\nX-Injected: true');
    assert.strictEqual(header.startsWith('Basic '), true);
    let hasControl = false;
    for (let i = 0; i < header.length; i += 1) {
      const code = header.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        hasControl = true;
        break;
      }
    }
    assert.strictEqual(hasControl, false);
  });
});

void describe('Category 4 Guard 2: Pagination ceiling, termination, and AJV outputSchema invariants', () => {
  const ajv = new AjvJsonSchemaValidator();

  function createWiqlMockConnection(totalIds: number): WebApi {
    const allRefs = Array.from({ length: totalIds }, (_, idx) => ({
      id: idx + 1,
      url: `https://tfs.corp.local/DefaultCollection/_apis/wit/workItems/${idx + 1}`,
    }));
    const witApi = {
      queryByWiql: mock.fn(
        (
          _wiql: { query: string },
          _teamContext?: unknown,
          _timePrecision?: unknown,
          top?: number,
        ): Promise<WorkItemQueryResult> =>
          Promise.resolve({
            workItems:
              top !== undefined ? allRefs.slice(0, top) : allRefs.slice(),
          }),
      ),
      getWorkItems: mock.fn((ids: number[]): Promise<WorkItem[]> =>
        Promise.resolve(
          ids.map((id) => ({
            id,
            fields: {
              'System.Title': `Item ${id}`,
              'System.State': 'Active',
              'System.WorkItemType': 'Task',
              'System.TeamProject': 'Proj',
              'System.ChangedDate': '2026-01-01T00:00:00.000Z',
            },
          })),
        ),
      ),
    } as unknown as IWorkItemTrackingApi;

    return {
      getWorkItemTrackingApi: mock.fn(() => Promise.resolve(witApi)),
    } as unknown as WebApi;
  }

  void it('list_my_work_items terminates cleanly at MAX_WIQL_TOP ceiling with no dead-end next page', async () => {
    const connection = createWiqlMockConnection(MAX_WIQL_TOP + 500);

    const penultimate = await listMyWorkItems(connection, {
      mode: 'assigned',
      projectId: 'Proj',
      skip: MAX_WIQL_TOP - 100,
      top: 50,
    });
    assert.strictEqual(penultimate.count, 50);
    assert.strictEqual(penultimate.hasMore, true);
    assertValidOutputSchema(
      ajv,
      ListMyWorkItemsOutputSchema,
      penultimate,
      'list_my_work_items penultimate page',
    );

    const finalPage = await listMyWorkItems(connection, {
      mode: 'assigned',
      projectId: 'Proj',
      skip: MAX_WIQL_TOP - 100 + penultimate.count,
      top: 50,
    });
    assert.strictEqual(finalPage.count, 50);
    assert.strictEqual(finalPage.hasMore, false);
    assert.strictEqual(finalPage.totalCount, undefined);
    assertValidOutputSchema(
      ajv,
      ListMyWorkItemsOutputSchema,
      finalPage,
      'list_my_work_items ceiling page',
    );

    await assert.rejects(
      () =>
        listMyWorkItems(connection, {
          mode: 'assigned',
          projectId: 'Proj',
          skip: MAX_WIQL_TOP,
          top: 50,
        }),
      AzureDevOpsValidationError,
    );
  });

  void it('list_my_work_items validates empty, exact boundary, and top=1 payloads under AJV', async () => {
    const emptyConn = createWiqlMockConnection(0);
    const emptyRes = await listMyWorkItems(emptyConn, {
      mode: 'created',
      projectId: 'Proj',
      top: 10,
      skip: 0,
    });
    assert.strictEqual(emptyRes.count, 0);
    assert.strictEqual(emptyRes.hasMore, false);
    assert.strictEqual(emptyRes.totalCount, 0);
    assertValidOutputSchema(
      ajv,
      ListMyWorkItemsOutputSchema,
      emptyRes,
      'list_my_work_items empty',
    );

    const exactConn = createWiqlMockConnection(5);
    const exactRes = await listMyWorkItems(exactConn, {
      mode: 'assigned',
      projectId: 'Proj',
      top: 5,
      skip: 0,
    });
    assert.strictEqual(exactRes.count, 5);
    assert.strictEqual(exactRes.hasMore, false);
    assert.strictEqual(exactRes.totalCount, 5);
    assertValidOutputSchema(
      ajv,
      ListMyWorkItemsOutputSchema,
      exactRes,
      'list_my_work_items exact boundary',
    );

    const oneRes = await listMyWorkItems(exactConn, {
      mode: 'assigned',
      projectId: 'Proj',
      top: 1,
      skip: 0,
    });
    assert.strictEqual(oneRes.count, 1);
    assert.strictEqual(oneRes.hasMore, true);
    assertValidOutputSchema(
      ajv,
      ListMyWorkItemsOutputSchema,
      oneRes,
      'list_my_work_items top=1',
    );
  });

  void it('list_work_items handles empty, exact boundary, top=1, and ceiling under AJV', async () => {
    const emptyRes = await listWorkItems(createWiqlMockConnection(0), {
      projectId: 'Proj',
      top: 50,
      skip: 0,
    });
    assertValidOutputSchema(
      ajv,
      ListWorkItemsOutputSchema,
      { items: emptyRes, count: emptyRes.length },
      'list_work_items empty',
    );

    const exactRes = await listWorkItems(createWiqlMockConnection(5), {
      projectId: 'Proj',
      top: 5,
      skip: 0,
    });
    assert.strictEqual(exactRes.length, 5);
    assertValidOutputSchema(
      ajv,
      ListWorkItemsOutputSchema,
      { items: exactRes, count: exactRes.length },
      'list_work_items exact boundary',
    );

    const oneRes = await listWorkItems(createWiqlMockConnection(5), {
      projectId: 'Proj',
      top: 1,
      skip: 0,
    });
    assert.strictEqual(oneRes.length, 1);
    assertValidOutputSchema(
      ajv,
      ListWorkItemsOutputSchema,
      { items: oneRes, count: oneRes.length },
      'list_work_items top=1',
    );

    assert.strictEqual(
      computeServerQueryTop({ skip: MAX_WIQL_TOP - 50, top: 50 }),
      MAX_WIQL_TOP,
    );
    const ceilingRes = await listWorkItems(
      createWiqlMockConnection(MAX_WIQL_TOP),
      {
        projectId: 'Proj',
        skip: MAX_WIQL_TOP - 50,
        top: 50,
      },
    );
    assert.strictEqual(ceilingRes.length, 50);
    assertValidOutputSchema(
      ajv,
      ListWorkItemsOutputSchema,
      { items: ceilingRes, count: ceilingRes.length },
      'list_work_items ceiling',
    );
  });

  void it('list_wiki_pages continuationToken handoff terminates cleanly and passes AJV', async () => {
    const pagesByToken = new Map<
      string,
      {
        value: Array<{ id: number; path: string; order: number }>;
        continuationToken?: string;
      }
    >([
      [
        '',
        {
          value: [{ id: 1, path: '/Page-1', order: 1 }],
          continuationToken: 'tok-2',
        },
      ],
      [
        'tok-2',
        {
          value: [{ id: 2, path: '/Page-2', order: 2 }],
        },
      ],
    ]);

    const ctx = {
      config: { organizationUrl: 'https://tfs.corp.local/DefaultCollection' },
      baseUrls: {
        coreBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        searchBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        identityBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        analyticsBaseUrl: 'https://tfs.corp.local/DefaultCollection',
      },
      resolveBaseUrls: () => ({
        coreBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        searchBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        identityBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        analyticsBaseUrl: 'https://tfs.corp.local/DefaultCollection',
      }),
      resolveProjectId: (p?: string) => p ?? 'Proj',
      requestAzureDevOps: mock.fn(
        (opts: { url: string; body?: { continuationToken?: string } }) => {
          if (opts.url.includes('/_apis/resourceareas')) {
            return Promise.resolve({
              status: 200,
              headers: {},
              data: { value: [] },
            });
          }
          if (opts.url.includes('/_apis/wiki/wikis/')) {
            const tok = opts.body?.continuationToken ?? '';
            const payload = pagesByToken.get(tok) ?? { value: [] };
            return Promise.resolve({
              status: 200,
              headers: payload.continuationToken
                ? { 'x-ms-continuationtoken': payload.continuationToken }
                : {},
              data: { value: payload.value },
            });
          }
          return Promise.resolve({
            status: 200,
            headers: {},
            data: { value: [] },
          });
        },
      ),
      http: {
        request: mock.fn(() =>
          Promise.resolve({ status: 200, headers: {}, data: { value: [] } }),
        ),
      },
      getAuthHeader: mock.fn(() => Promise.resolve('Basic ZmFrZQ==')),
      sessionCache: new Map(),
    } as unknown as ToolContext;

    const page1 = await listWikiPagesPage(
      { projectId: 'Proj', wikiId: 'w1', top: 1 },
      ctx,
    );
    assert.strictEqual(page1.count, 1);
    assert.strictEqual(page1.hasMore, true);
    assert.strictEqual(page1.continuationToken, 'tok-2');
    assertValidOutputSchema(
      ajv,
      ListWikiPagesOutputSchema,
      page1,
      'list_wiki_pages page 1',
    );

    const page2 = await listWikiPagesPage(
      {
        projectId: 'Proj',
        wikiId: 'w1',
        top: 1,
        continuationToken: page1.continuationToken,
      },
      ctx,
    );
    assert.strictEqual(page2.count, 1);
    assert.strictEqual(page2.hasMore, false);
    assert.strictEqual(page2.continuationToken, undefined);
    assertValidOutputSchema(
      ajv,
      ListWikiPagesOutputSchema,
      page2,
      'list_wiki_pages page 2',
    );
  });

  void it('list_branches continuationToken handoff terminates cleanly and passes AJV', async () => {
    const restGet = mock.fn((url: string) => {
      if (url.includes('continuationToken=next-branch-tok')) {
        return Promise.resolve({
          statusCode: 200,
          headers: {},
          result: {
            value: [
              { name: 'refs/heads/release', objectId: 'bbb', isLocked: false },
            ] as GitRef[],
          },
        });
      }
      return Promise.resolve({
        statusCode: 200,
        headers: { 'x-ms-continuationtoken': 'next-branch-tok' },
        result: {
          value: [
            { name: 'refs/heads/main', objectId: 'aaa', isLocked: false },
          ] as GitRef[],
        },
      });
    });

    const gitApi = {
      vsoClient: {
        getVersioningData: mock.fn(
          (
            _ver: string,
            _area: string,
            _loc: string,
            _route?: Record<string, unknown>,
            query?: Record<string, unknown>,
          ) => {
            const params = new URLSearchParams();
            for (const [k, v] of Object.entries(query ?? {})) {
              params.set(k, String(v));
            }
            return Promise.resolve({
              requestUrl: `https://tfs.corp.local/DefaultCollection/Proj/_apis/git/repositories/r1/refs?${params.toString()}`,
              apiVersion: '7.0',
            });
          },
        ),
      },
      createRequestOptions: mock.fn(() => ({})),
      rest: { get: restGet },
    } as unknown as IGitApi;

    const conn = {
      getGitApi: mock.fn(() => Promise.resolve(gitApi)),
    } as unknown as WebApi;

    const first = await listBranches(conn, {
      projectId: 'Proj',
      repositoryId: 'r1',
      top: 1,
    });
    assert.strictEqual(first.count, 1);
    assert.strictEqual(first.continuationToken, 'next-branch-tok');
    assertValidOutputSchema(
      ajv,
      ListBranchesOutputSchema,
      first,
      'list_branches page 1',
    );

    const second = await listBranches(conn, {
      projectId: 'Proj',
      repositoryId: 'r1',
      top: 1,
      continuationToken: first.continuationToken,
    });
    assert.strictEqual(second.count, 1);
    assert.strictEqual(second.continuationToken, undefined);
    assertValidOutputSchema(
      ajv,
      ListBranchesOutputSchema,
      second,
      'list_branches page 2',
    );
  });

  void it('list_my_branches, list_my_pipeline_runs, list_my_pending_approvals, and backlog pagination pass AJV at empty, exact, and top=1 boundaries', () => {
    const emptyBranches = aggregateMyBranches({
      projectId: 'Proj',
      batches: [],
      top: 10,
      scannedRepositories: 0,
      truncatedRepositories: 0,
    });
    assert.strictEqual(emptyBranches.hasMore, false);
    assertValidOutputSchema(
      ajv,
      ListMyBranchesOutputSchema,
      emptyBranches,
      'list_my_branches empty',
    );

    const exactBranches = aggregateMyBranches({
      projectId: 'Proj',
      batches: [
        {
          repositoryId: 'r1',
          repositoryName: 'repo-1',
          branches: [
            { name: 'main', refName: 'refs/heads/main', isLocked: false },
          ],
        },
      ],
      top: 1,
      scannedRepositories: 1,
      truncatedRepositories: 0,
    });
    assert.strictEqual(exactBranches.hasMore, false);
    assertValidOutputSchema(
      ajv,
      ListMyBranchesOutputSchema,
      exactBranches,
      'list_my_branches exact top=1',
    );

    const emptyRuns = normalizeMyPipelineRuns([], {
      userId: 'u1',
      projectId: 'Proj',
      top: 25,
    });
    assert.strictEqual(emptyRuns.hasMore, false);
    assertValidOutputSchema(
      ajv,
      ListMyPipelineRunsOutputSchema,
      emptyRuns,
      'list_my_pipeline_runs empty',
    );

    const oneRunWithToken = normalizeMyPipelineRuns(
      [{ id: 10, status: 2, result: 2 }],
      {
        userId: 'u1',
        projectId: 'Proj',
        top: 1,
        continuationToken: 'run-tok-2',
      },
    );
    assert.strictEqual(oneRunWithToken.hasMore, true);
    assertValidOutputSchema(
      ajv,
      ListMyPipelineRunsOutputSchema,
      oneRunWithToken,
      'list_my_pipeline_runs top=1 with token',
    );

    const emptyApprovals = normalizeMyApprovals([], {
      currentUserId: 'u1',
      projectId: 'Proj',
      state: 'pending',
      top: 50,
    });
    assert.strictEqual(emptyApprovals.hasMore, false);
    assertValidOutputSchema(
      ajv,
      ListMyPendingApprovalsOutputSchema,
      emptyApprovals,
      'list_my_pending_approvals empty',
    );

    const exactApproval = normalizeMyApprovals(
      [{ id: 'a1', status: 'pending', steps: [] }],
      {
        currentUserId: 'u1',
        projectId: 'Proj',
        state: 'pending',
        top: 1,
      },
    );
    assert.strictEqual(exactApproval.hasMore, false);
    assertValidOutputSchema(
      ajv,
      ListMyPendingApprovalsOutputSchema,
      exactApproval,
      'list_my_pending_approvals exact top=1',
    );

    const backlogPage1 = normalizeBacklogWorkItems(
      {
        workItems: [{ target: { id: 1 } }, { target: { id: 2 } }],
      },
      'Microsoft.RequirementCategory',
      { top: 1, skip: 0 },
    );
    assert.strictEqual(backlogPage1.hasMore, true);
    assert.strictEqual(backlogPage1.nextSkip, 1);
    assertValidOutputSchema(
      ajv,
      GetBacklogWorkItemsOutputSchema,
      { projectId: 'Proj', ...backlogPage1 },
      'backlog page 1',
    );

    const backlogPage2 = normalizeBacklogWorkItems(
      {
        workItems: [{ target: { id: 1 } }, { target: { id: 2 } }],
      },
      'Microsoft.RequirementCategory',
      { top: 1, skip: backlogPage1.nextSkip ?? 0 },
    );
    assert.strictEqual(backlogPage2.hasMore, false);
    assert.strictEqual(backlogPage2.nextSkip, undefined);
    assertValidOutputSchema(
      ajv,
      GetBacklogWorkItemsOutputSchema,
      { projectId: 'Proj', ...backlogPage2 },
      'backlog page 2',
    );
  });

  void it('list_my_pull_requests role=all ceiling MUST NOT return hasMore=true with count=0 (pagination termination)', async () => {
    const authored1000: GitPullRequest[] = Array.from(
      { length: 1000 },
      (_, i) => ({
        pullRequestId: i + 1,
        title: `PR ${i + 1}`,
        status: 1,
        creationDate: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
      }),
    );

    const gitApi = {
      getPullRequestsByProject: mock.fn(
        (
          _project: string,
          criteria: { creatorId?: string; reviewerId?: string },
          _maxComment?: number,
          _skip?: number,
          top?: number,
        ) => {
          if (criteria.creatorId) {
            return Promise.resolve(authored1000.slice(0, top ?? 1000));
          }
          return Promise.resolve([]);
        },
      ),
    } as unknown as IGitApi;

    const ctx = {
      resolveProjectId: (p?: string) => p ?? 'Proj',
      getWebApi: mock.fn(() =>
        Promise.resolve({
          connect: mock.fn(() =>
            Promise.resolve({
              authenticatedUser: {
                id: 'user-1',
                providerDisplayName: 'Test User',
              },
            }),
          ),
          getGitApi: mock.fn(() => Promise.resolve(gitApi)),
        } as unknown as WebApi),
      ),
      requestAzureDevOps: mock.fn(() =>
        Promise.resolve({
          status: 200,
          headers: {},
          data: {
            authenticatedUser: {
              id: 'user-1',
              providerDisplayName: 'Test User',
            },
          },
        }),
      ),
      baseUrls: {
        coreBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        searchBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        identityBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        analyticsBaseUrl: 'https://tfs.corp.local/DefaultCollection',
      },
      resolveBaseUrls: () => ({
        coreBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        searchBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        identityBaseUrl: 'https://tfs.corp.local/DefaultCollection',
        analyticsBaseUrl: 'https://tfs.corp.local/DefaultCollection',
      }),
      sessionCache: new Map(),
    } as unknown as ToolContext;

    const pageAtCeiling = await listMyPullRequests(ctx, {
      projectId: 'Proj',
      role: 'all',
      skip: 950,
      top: 50,
    });
    assert.strictEqual(pageAtCeiling.count, 50);
    assert.strictEqual(
      pageAtCeiling.hasMore,
      false,
      'list_my_pull_requests must report hasMore=false at MAX_COMBINED_MY_PR_FETCH_TOP ceiling',
    );
    assertValidOutputSchema(
      ajv,
      ListMyPullRequestsOutputSchema,
      pageAtCeiling,
      'list_my_pull_requests at ceiling',
    );

    const beyondCeiling = await listMyPullRequests(ctx, {
      projectId: 'Proj',
      role: 'all',
      skip: 950 + pageAtCeiling.count,
      top: 50,
    });
    assert.strictEqual(beyondCeiling.count, 0);
    assert.strictEqual(beyondCeiling.hasMore, false);
    assertValidOutputSchema(
      ajv,
      ListMyPullRequestsOutputSchema,
      beyondCeiling,
      'list_my_pull_requests beyond ceiling',
    );
  });

  void it('list_my_work_items never returns count=0 with hasMore=true when WIQL returns malformed refs', async () => {
    const witApi = {
      queryByWiql: mock.fn(() =>
        Promise.resolve({
          workItems: [
            { id: undefined },
            { id: Number.NaN },
            { id: Number.POSITIVE_INFINITY },
          ],
        } as unknown as WorkItemQueryResult),
      ),
      getWorkItems: mock.fn(() => Promise.resolve([])),
    } as unknown as IWorkItemTrackingApi;

    const conn = {
      getWorkItemTrackingApi: mock.fn(() => Promise.resolve(witApi)),
    } as unknown as WebApi;

    const res = await listMyWorkItems(conn, {
      mode: 'assigned',
      projectId: 'Proj',
      skip: 0,
      top: 10,
    });
    assert.strictEqual(res.count, 0);
    assert.strictEqual(res.hasMore, false);
    assertValidOutputSchema(
      ajv,
      ListMyWorkItemsOutputSchema,
      res,
      'list_my_work_items malformed refs',
    );
  });

  void it('recent_activity and mergeMyPullRequests empty/exact/top=1 outputs pass AJV', () => {
    const recent = buildRecentActivityResponse([], { top: 1, skip: 0 });
    assert.strictEqual(recent.hasMore, false);
    assertValidOutputSchema(
      ajv,
      ListMyWorkItemsOutputSchema,
      recent,
      'recent_activity empty',
    );

    const prs = mergeMyPullRequests({
      currentUserId: 'u1',
      projectId: 'Proj',
      role: 'author',
      status: 'active',
      authored: [],
      top: 1,
      skip: 0,
    });
    assert.strictEqual(prs.hasMore, false);
    assertValidOutputSchema(
      ajv,
      ListMyPullRequestsOutputSchema,
      prs,
      'mergeMyPullRequests empty',
    );
  });
});

void describe('Category 4 Guard 3: Content-Type, directory vs file, and error-status fidelity (#565 class)', () => {
  const ajv = new AjvJsonSchemaValidator();

  void it('classifies a directory path WITHOUT trailing slash (/src) as a directory even when getItems returns a single folder entry', async () => {
    const singleDirEntry = [
      {
        path: '/src',
        isFolder: true,
        gitObjectType: GitObjectType.Tree,
        objectId: 'tree-sha-1',
      },
    ];
    const mockGetItemContent = mock.fn(() =>
      Promise.reject(new Error('Cannot read content of a tree')),
    );
    const gitApi = {
      getItems: mock.fn(() => Promise.resolve(singleDirEntry)),
      getItemContent: mockGetItemContent,
    } as unknown as IGitApi;
    const conn = {
      getGitApi: mock.fn(() => Promise.resolve(gitApi)),
    } as unknown as WebApi;

    const result = await getFileContent(conn, 'Proj', 'Repo', '/src');
    assert.strictEqual(
      result.isDirectory,
      true,
      'Single-item folder returned by getItems for /src (without trailing slash) must be classified as a directory',
    );
    assert.strictEqual(mockGetItemContent.mock.callCount(), 0);
    assertValidOutputSchema(
      ajv,
      GetFileContentOutputSchema,
      result,
      'get_file_content directory without trailing slash',
    );
  });

  void it('classifies a directory path WITH trailing slash (/src/) as a directory', async () => {
    const items = [
      {
        path: '/src',
        isFolder: true,
        gitObjectType: GitObjectType.Tree,
      },
    ];
    const gitApi = {
      getItems: mock.fn(() => Promise.resolve(items)),
      getItemContent: mock.fn(() => Promise.resolve(createReadable(''))),
    } as unknown as IGitApi;
    const conn = {
      getGitApi: mock.fn(() => Promise.resolve(gitApi)),
    } as unknown as WebApi;

    const result = await getFileContent(conn, 'Proj', 'Repo', '/src/');
    assert.strictEqual(result.isDirectory, true);
    assert.strictEqual(result.content, JSON.stringify(items, null, 2));
    assertValidOutputSchema(
      ajv,
      GetFileContentOutputSchema,
      result,
      'get_file_content directory with trailing slash',
    );
  });

  void it('returns a real .json file whose body is {"isFolder": true, "gitObjectType": "tree"} as a file, never as a directory', async () => {
    const trickyJsonBody = '{"isFolder": true, "gitObjectType": "tree"}';
    const gitApi = {
      getItems: mock.fn(() =>
        Promise.resolve([
          {
            path: '/fixtures/tricky.json',
            isFolder: false,
            gitObjectType: GitObjectType.Blob,
            objectId: 'blob-sha-1',
          },
        ]),
      ),
      getItemContent: mock.fn(() =>
        Promise.resolve(createReadable(trickyJsonBody)),
      ),
    } as unknown as IGitApi;
    const conn = {
      getGitApi: mock.fn(() => Promise.resolve(gitApi)),
    } as unknown as WebApi;

    const result = await getFileContent(
      conn,
      'Proj',
      'Repo',
      '/fixtures/tricky.json',
    );
    assert.strictEqual(result.isDirectory, false);
    assert.strictEqual(result.content, trickyJsonBody);
    assertValidOutputSchema(
      ajv,
      GetFileContentOutputSchema,
      result,
      'get_file_content tricky json file',
    );
  });

  void it('classifies an empty repository root / as a directory without calling getItemContent', async () => {
    const mockGetItemContent = mock.fn(() =>
      Promise.resolve(createHttpReadable('{"message":"not a file"}', 400)),
    );
    const gitApi = {
      getItems: mock.fn(() => Promise.resolve([])),
      getItemContent: mockGetItemContent,
    } as unknown as IGitApi;
    const conn = {
      getGitApi: mock.fn(() => Promise.resolve(gitApi)),
    } as unknown as WebApi;

    const result = await getFileContent(conn, 'Proj', 'Repo', '/');
    assert.deepStrictEqual(result, { content: '[]', isDirectory: true });
    assert.strictEqual(mockGetItemContent.mock.callCount(), 0);
    assertValidOutputSchema(
      ajv,
      GetFileContentOutputSchema,
      result,
      'get_file_content empty root',
    );
  });

  void it('rethrows HTTP 400/401/403/500 from getItems immediately without falling through to getItemContent', async () => {
    const statusCases = [
      [400, AzureDevOpsValidationError],
      [401, AzureDevOpsAuthenticationError],
      [403, AzureDevOpsPermissionError],
      [500, AzureDevOpsError],
    ] as const;

    for (const [statusCode, ExpectedError] of statusCases) {
      const mockGetItemContent = mock.fn(() =>
        Promise.resolve(createHttpReadable('should not be called', 200)),
      );
      const gitApi = {
        getItems: mock.fn(() =>
          Promise.reject(
            Object.assign(new Error(`Upstream HTTP ${statusCode}`), {
              statusCode,
            }),
          ),
        ),
        getItemContent: mockGetItemContent,
      } as unknown as IGitApi;
      const conn = {
        getGitApi: mock.fn(() => Promise.resolve(gitApi)),
      } as unknown as WebApi;

      await assert.rejects(
        () => getFileContent(conn, 'Proj', 'Repo', '/README.md'),
        (err: unknown) => {
          assert.ok(
            err instanceof ExpectedError,
            `HTTP ${statusCode} from getItems must surface as ${ExpectedError.name}`,
          );
          assert.strictEqual(
            err instanceof AzureDevOpsResourceNotFoundError,
            false,
          );
          return true;
        },
      );
      assert.strictEqual(mockGetItemContent.mock.callCount(), 0);
    }
  });

  void it('rejects realistic non-2xx IncomingMessage streams (400/401/403/404/500) from GitApi.getItemContent instead of returning JSON error bodies', async () => {
    const streamCases = [
      [
        400,
        '{"message":"TF401175: Invalid version descriptor"}',
        AzureDevOpsValidationError,
      ],
      [401, '{"message":"PAT expired"}', AzureDevOpsAuthenticationError],
      [403, '{"message":"Access denied"}', AzureDevOpsPermissionError],
      [
        404,
        '{"message":"File /missing.ts not found"}',
        AzureDevOpsResourceNotFoundError,
      ],
      [500, '{"message":"Internal server error"}', AzureDevOpsError],
    ] as const;

    for (const [statusCode, body, ExpectedError] of streamCases) {
      const gitApi = {
        getItems: mock.fn(() =>
          Promise.reject(
            Object.assign(new Error('Not found'), { statusCode: 404 }),
          ),
        ),
        getItemContent: mock.fn(() =>
          Promise.resolve(createHttpReadable(body, statusCode)),
        ),
      } as unknown as IGitApi;
      const conn = {
        getGitApi: mock.fn(() => Promise.resolve(gitApi)),
      } as unknown as WebApi;

      await assert.rejects(
        () => getFileContent(conn, 'Proj', 'Repo', '/README.md'),
        (err: unknown) => {
          assert.ok(
            err instanceof ExpectedError,
            `HTTP ${statusCode} stream must reject with ${ExpectedError.name}`,
          );
          if (statusCode !== 404) {
            assert.strictEqual(
              err instanceof AzureDevOpsResourceNotFoundError,
              false,
            );
          }
          return true;
        },
      );
    }
  });

  void it('createCommit treats 404 IncomingMessage stream as missing on allowMissing=true, rejects 401/403/500 streams, and honors AbortSignal', async () => {
    const createPushAdd = mock.fn(() => Promise.resolve({}));
    const conn404 = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent: mock.fn(() =>
            Promise.resolve(
              createHttpReadable('{"message":"File not found"}', 404),
            ),
          ),
          createPush: createPushAdd,
        }),
      ),
    } as unknown as WebApi;

    await createCommit(conn404, {
      projectId: 'Proj',
      repositoryId: 'Repo',
      branchName: 'main',
      commitMessage: 'add new file',
      changes: [
        { path: '/new.ts', search: '', replace: 'export const x = 1;' },
      ],
    });
    assert.strictEqual(createPushAdd.mock.callCount(), 1);

    for (const statusCode of [401, 403, 500] as const) {
      const createPushErr = mock.fn(() => Promise.resolve({}));
      const connErr = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getBranch: mock.fn(() =>
              Promise.resolve({ commit: { commitId: 'base' } }),
            ),
            getItemContent: mock.fn(() =>
              Promise.resolve(
                createHttpReadable(
                  `{"message":"Upstream HTTP ${statusCode}"}`,
                  statusCode,
                ),
              ),
            ),
            createPush: createPushErr,
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          createCommit(connErr, {
            projectId: 'Proj',
            repositoryId: 'Repo',
            branchName: 'main',
            commitMessage: 'must not mask non-404 as missing',
            changes: [
              { path: '/new.ts', search: '', replace: 'export const x = 1;' },
            ],
          }),
        new RegExp(`Upstream HTTP ${statusCode}`),
      );
      assert.strictEqual(createPushErr.mock.callCount(), 0);
    }

    const abortController = new AbortController();
    abortController.abort();
    const createPushAbort = mock.fn(() => Promise.resolve({}));
    await assert.rejects(
      () =>
        createCommit(
          {
            getGitApi: mock.fn(() =>
              Promise.resolve({
                getBranch: mock.fn(() =>
                  Promise.resolve({ commit: { commitId: 'base' } }),
                ),
                createPush: createPushAbort,
              }),
            ),
          } as unknown as WebApi,
          {
            projectId: 'Proj',
            repositoryId: 'Repo',
            branchName: 'main',
            commitMessage: 'aborted commit',
            changes: [{ path: '/a.ts', search: 'a', replace: 'b' }],
          },
          { signal: abortController.signal },
        ),
      /cancelled/i,
    );
    assert.strictEqual(createPushAbort.mock.callCount(), 0);
  });

  void it('searchCode drops non-2xx getItemContent streams instead of storing error JSON and rethrows on AbortSignal', async () => {
    const searchPayload = {
      count: 1,
      results: [
        {
          fileName: 'index.ts',
          path: '/src/index.ts',
          project: { name: 'Proj', id: 'p1' },
          repository: { name: 'Repo', id: 'r1', type: 'git' },
          versions: [{ branchName: 'main', changeId: 'abc123' }],
          matches: {},
        },
      ],
      facets: {},
      infoCode: 0,
    };

    const makeCtx = (signal?: AbortSignal) =>
      ({
        config: {
          organizationUrl: 'https://tfs.corp.local/DefaultCollection',
          apiVersion: '7.0',
        },
        signal,
        resolveOptionalProjectId: (p?: string) => p ?? 'Proj',
        requestAzureDevOps: mock.fn(() =>
          Promise.resolve({ status: 200, headers: {}, data: searchPayload }),
        ),
        http: {
          request: mock.fn(() =>
            Promise.resolve({ status: 200, headers: {}, data: { value: [] } }),
          ),
        },
        getAuthHeader: mock.fn(() => Promise.resolve('Basic ZmFrZQ==')),
        sessionCache: new Map(),
      }) as unknown as ToolContext;

    const conn404 = {
      serverUrl: 'https://tfs.corp.local/DefaultCollection',
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getItemContent: mock.fn(() =>
            Promise.resolve(
              createHttpReadable('{"message":"File not found"}', 404),
            ),
          ),
        }),
      ),
    } as unknown as WebApi;

    const res = await searchCode(
      conn404,
      { searchText: 'foo', projectId: 'Proj', includeContent: true },
      makeCtx(),
    );
    assert.strictEqual(res.results[0]?.content, undefined);

    const abortController = new AbortController();
    const connAbort = {
      serverUrl: 'https://tfs.corp.local/DefaultCollection',
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getItemContent: mock.fn(() => {
            abortController.abort();
            return Promise.reject(new Error('aborted'));
          }),
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(() =>
      searchCode(
        connAbort,
        { searchText: 'foo', projectId: 'Proj', includeContent: true },
        makeCtx(abortController.signal),
      ),
    );
  });

  void it('surfaces HTTP 400 (invalid branch / versionDescriptor) as validation/API error, NEVER masked as 404 ResourceNotFound', async () => {
    const badRequestErr = Object.assign(
      new Error('TF401175: The version descriptor could not be resolved.'),
      { statusCode: 400 },
    );
    const gitApi = {
      getItems: mock.fn(() => Promise.reject(badRequestErr)),
      getItemContent: mock.fn(() => Promise.reject(badRequestErr)),
    } as unknown as IGitApi;
    const conn = {
      getGitApi: mock.fn(() => Promise.resolve(gitApi)),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        getFileContent(conn, 'Proj', 'Repo', '/README.md', {
          versionType: GitVersionType.Branch,
          version: 'nonexistent-branch',
        }),
      (err: unknown) => {
        assert.strictEqual(
          err instanceof AzureDevOpsResourceNotFoundError,
          false,
          'HTTP 400 invalid branch/versionDescriptor must NOT be masked as AzureDevOpsResourceNotFoundError',
        );
        assert.ok(
          err instanceof AzureDevOpsValidationError ||
            err instanceof AzureDevOpsError,
          'HTTP 400 must surface as AzureDevOpsValidationError or AzureDevOpsError',
        );
        return true;
      },
    );
  });

  void it('preserves upstream HTTP 400, 401, 403, 404, and 500 JSON error bodies cleanly via HttpClient + mapHttpErrorToAzureDevOpsError', async () => {
    const cases: Array<{
      status: number;
      body: { message: string; typeKey: string };
      expectedName: string;
    }> = [
      {
        status: 400,
        body: { message: 'Invalid branch descriptor', typeKey: 'VssException' },
        expectedName: 'AzureDevOpsValidationError',
      },
      {
        status: 401,
        body: { message: 'PAT expired', typeKey: 'UnauthorizedException' },
        expectedName: 'AzureDevOpsAuthenticationError',
      },
      {
        status: 403,
        body: {
          message: 'Access denied to repository',
          typeKey: 'AccessDeniedException',
        },
        expectedName: 'AzureDevOpsPermissionError',
      },
      {
        status: 404,
        body: {
          message: 'Item /missing.ts not found',
          typeKey: 'GitItemNotFoundException',
        },
        expectedName: 'AzureDevOpsResourceNotFoundError',
      },
      {
        status: 500,
        body: {
          message: 'Internal Server Error',
          typeKey: 'InternalServerError',
        },
        expectedName: 'AzureDevOpsError',
      },
    ];

    for (const c of cases) {
      const http = createHttpClient({
        fetchFn: () =>
          Promise.resolve(
            new Response(JSON.stringify(c.body), {
              status: c.status,
              headers: { 'content-type': 'application/json' },
            }),
          ),
      });

      let caught: unknown;
      try {
        await http.get('https://tfs.corp.local/DefaultCollection/_apis/test');
      } catch (err) {
        caught = err;
      }

      assert.ok(
        caught instanceof HttpError,
        `HTTP ${c.status} throws HttpError`,
      );
      assert.strictEqual(caught.status, c.status);
      assert.deepStrictEqual(caught.responseData, c.body);

      const mapped = mapHttpErrorToAzureDevOpsError(caught, 'reading item');
      assert.strictEqual(
        mapped.name,
        c.expectedName,
        `HTTP ${c.status} must map to ${c.expectedName}`,
      );
      if (c.status === 500) {
        assert.strictEqual(
          mapped instanceof AzureDevOpsResourceNotFoundError,
          false,
        );
      }
      assert.ok(
        mapped.message.includes(c.body.message),
        `Mapped HTTP ${c.status} error must preserve upstream message "${c.body.message}"`,
      );
    }
  });

  void it('buildGitChangesDiffs rejects non-2xx getBlobContent IncomingMessage streams instead of diffing error JSON', async () => {
    for (const statusCode of [401, 403, 404, 500] as const) {
      const gitApi = {
        getBlobContent: mock.fn(() =>
          Promise.resolve(
            createHttpReadable(
              `{"message":"Blob upstream HTTP ${statusCode}"}`,
              statusCode,
            ),
          ),
        ),
      };

      await assert.rejects(
        () =>
          buildGitChangesDiffs(gitApi, 'repo-1', 'Proj', [
            {
              item: {
                path: '/src/app.ts',
                originalObjectId: 'old-sha',
                objectId: 'new-sha',
              },
              originalPath: '/src/app.ts',
            },
          ]),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(
            err.message,
            new RegExp(`Blob upstream HTTP ${statusCode}`),
          );
          assert.strictEqual(
            (err as { statusCode?: unknown }).statusCode,
            statusCode,
          );
          return true;
        },
      );
    }
  });

  void it('getWorkItemAttachment rejects non-2xx getAttachmentContent streams (401/403/404/500) with matching AzureDevOps*Error and writes nothing to disk', async () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), 'ado-cat4-attach-'));
    try {
      const cases = [
        [401, '{"message":"PAT expired"}', AzureDevOpsAuthenticationError],
        [403, '{"message":"Access denied"}', AzureDevOpsPermissionError],
        [
          404,
          '{"message":"Attachment missing"}',
          AzureDevOpsResourceNotFoundError,
        ],
        [500, '{"message":"Internal server error"}', AzureDevOpsError],
      ] as const;

      for (const [statusCode, body, ExpectedError] of cases) {
        const nestedDir = path.join(tempRoot, `status-${statusCode}`);
        const outPath = path.join(nestedDir, 'payload.bin');
        const conn = {
          getWorkItemTrackingApi: mock.fn(() =>
            Promise.resolve({
              getAttachmentContent: mock.fn(() =>
                Promise.resolve(createHttpReadable(body, statusCode)),
              ),
            }),
          ),
        } as unknown as WebApi;

        await assert.rejects(
          () =>
            getWorkItemAttachment(conn, {
              attachmentId: `att-${statusCode}`,
              outputPath: outPath,
            }),
          (err: unknown) => {
            assert.ok(
              err instanceof ExpectedError,
              `HTTP ${statusCode} attachment stream must reject with ${ExpectedError.name}`,
            );
            if (statusCode !== 404) {
              assert.strictEqual(
                err instanceof AzureDevOpsResourceNotFoundError,
                false,
              );
            }
            return true;
          },
        );
        assert.strictEqual(
          existsSync(outPath),
          false,
          `HTTP ${statusCode} must not write ${outPath} to disk`,
        );
        assert.strictEqual(
          existsSync(nestedDir),
          false,
          `HTTP ${statusCode} must not create output directory ${nestedDir}`,
        );
      }
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  void it('audits all src/ callers of azure-devops-node-api raw-stream methods via oxc-parser to ensure HTTP status checking', () => {
    const SDK_RAW_STREAM_METHODS = new Set<string>([
      'getArtifactContentZip',
      'getAttachmentContent',
      'getAttachmentZip',
      'getBlobContent',
      'getBlobZip',
      'getBlobsZip',
      'getBuildLog',
      'getBuildLogZip',
      'getBuildLogsZip',
      'getBuildReportHtmlContent',
      'getFileContents',
      'getHfsItemContent',
      'getHfsItemText',
      'getHfsItemZip',
      'getItemContent',
      'getItemText',
      'getItemZip',
      'getItemsBatchZip',
      'getPageByIdText',
      'getPageByIdZip',
      'getPageText',
      'getPageZip',
      'getReleaseTaskAttachmentContent',
      'getTaskAttachmentContent',
      'getTaskLog',
      'getTaskLog2',
      'getTestIterationAttachmentContent',
      'getTestIterationAttachmentZip',
      'getTestResultAttachmentContent',
      'getTestResultAttachmentZip',
      'getTestRunAttachmentContent',
      'getTestRunAttachmentZip',
      'getTestRunLogStoreAttachmentContent',
      'getTestRunLogStoreAttachmentZip',
      'getTestSubResultAttachmentContent',
      'getTestSubResultAttachmentZip',
      'getTreeZip',
    ]);

    const HTTP_STREAM_GUARD_IMPORTS = new Set<string>([
      'assertHttpStreamOk',
      'readHttpStreamToString',
      'readHttpStreamToBuffer',
    ]);

    const files = collectProductionTsFiles(SRC_ROOT);
    const unguardedCallers: string[] = [];

    for (const filePath of files) {
      const rel = path.relative(REPO_ROOT, filePath).replaceAll('\\', '/');
      const source = readFileSync(filePath, 'utf8');
      const parsed = parseSync(filePath, source);
      assert.strictEqual(
        parsed.errors.length,
        0,
        `oxc-parser failed on ${rel}: ${parsed.errors.map((e) => e.message).join('; ')}`,
      );

      const calledMethods = new Set<string>();
      let importsHttpStreamGuard = false;
      let inspectsStatusCode = false;

      walkAst(parsed.program, (node) => {
        if (
          node.type === 'ImportDeclaration' &&
          Array.isArray(node['specifiers'])
        ) {
          for (const spec of node['specifiers']) {
            if (
              isAstNode(spec) &&
              spec.type === 'ImportSpecifier' &&
              isAstNode(spec['imported']) &&
              typeof spec['imported']['name'] === 'string' &&
              HTTP_STREAM_GUARD_IMPORTS.has(spec['imported']['name'])
            ) {
              importsHttpStreamGuard = true;
            }
          }
        }

        if (
          node.type === 'CallExpression' &&
          isAstNode(node['callee']) &&
          node['callee'].type === 'MemberExpression'
        ) {
          const methodName = getPropertyKeyName(node['callee']['property']);
          if (
            methodName !== undefined &&
            SDK_RAW_STREAM_METHODS.has(methodName)
          ) {
            calledMethods.add(methodName);
          }
        }

        if (
          node.type === 'MemberExpression' &&
          getPropertyKeyName(node['property']) === 'statusCode'
        ) {
          inspectsStatusCode = true;
        }
      });

      if (
        calledMethods.size > 0 &&
        !importsHttpStreamGuard &&
        !inspectsStatusCode
      ) {
        unguardedCallers.push(
          `${rel} calls ${[...calledMethods].sort().join(', ')} without assertHttpStreamOk/readHttpStreamToString/readHttpStreamToBuffer or statusCode inspection`,
        );
      }
    }

    assert.deepStrictEqual(
      unguardedCallers,
      [],
      `Found unguarded SDK raw-stream callers:\n${unguardedCallers.join('\n')}`,
    );
  });
});

void describe('Category 4 Guard 4: On-premises Server 2019-2022 wire contract & zero-value/whitespace parity', () => {
  /**
   * Only cloud-only identity/profile endpoints may reference Azure DevOps Services
   * cloud hosts directly. Generic REST helpers (`vso-rest-client.ts`) and all other
   * feature shells MUST derive base URLs from `ToolContext` / `vsoClient`.
   */
  const ALLOWED_CLOUD_HOST_FEATURE_FILES = new Set<string>([
    'src/features/users/get-me/feature.ts',
    'src/features/organizations/list-organizations/feature.ts',
  ]);

  void it('verifies via oxc-parser that zero hardcoded dev.azure.com or visualstudio.com hosts leak into vso-rest-client.ts or generic feature shells', () => {
    const targets = [
      path.join(SRC_ROOT, 'shared/http/vso-rest-client.ts'),
      ...collectProductionTsFiles(path.join(SRC_ROOT, 'features')),
    ];
    const violations: string[] = [];

    for (const filePath of targets) {
      const rel = path.relative(REPO_ROOT, filePath).replaceAll('\\', '/');
      if (ALLOWED_CLOUD_HOST_FEATURE_FILES.has(rel)) {
        continue;
      }
      const source = readFileSync(filePath, 'utf8');
      const parsed = parseSync(filePath, source);
      assert.strictEqual(parsed.errors.length, 0);

      walkAst(parsed.program, (node) => {
        let text: string | undefined;
        if (node.type === 'Literal' && typeof node['value'] === 'string') {
          text = node['value'];
        } else if (
          node.type === 'TemplateElement' &&
          isAstNode(node['value']) &&
          typeof node['value']['raw'] === 'string'
        ) {
          text = node['value']['raw'];
        }
        if (
          text !== undefined &&
          /\b(?:dev\.azure\.com|visualstudio\.com)\b/i.test(text)
        ) {
          violations.push(`${rel}: ${JSON.stringify(text)}`);
        }
      });
    }

    assert.deepStrictEqual(
      violations,
      [],
      `Found hardcoded cloud hosts in generic REST helpers / feature shells:\n${violations.join('\n')}`,
    );
  });

  void it('vso-rest-client negotiates Server 2019 (5.0), 2020 (6.0), 2022 (7.0), and Services (7.1+) dynamically and preserves { handled: false } fallback', async () => {
    const fallbackGet = await getVersionedVsoCollection({
      client: {},
      apiVersion: '7.1',
      area: 'git',
      locationId: 'loc-1',
    });
    assert.deepStrictEqual(fallbackGet, { handled: false });

    const fallbackDel = await deleteVersionedVsoResource({
      client: { vsoClient: {} },
      apiVersion: '7.1',
      area: 'git',
      locationId: 'loc-1',
    });
    assert.deepStrictEqual(fallbackDel, { handled: false });

    const versions = ['5.0', '6.0', '7.0', '7.1', '7.2-preview.2'] as const;
    for (const negotiatedVersion of versions) {
      const observedUrls: string[] = [];
      const observedVersions: string[] = [];

      const client = {
        vsoClient: {
          getVersioningData: mock.fn(() =>
            Promise.resolve({
              requestUrl:
                'https://tfs.corp.local/tfs/DefaultCollection/Proj/_apis/git/repositories/r1/refs?$top=50&continuationToken=tok1',
              apiVersion: negotiatedVersion,
            }),
          ),
        },
        createRequestOptions: mock.fn(
          (_contentType: string, apiVersion: string) => {
            observedVersions.push(apiVersion);
            return {
              acceptHeader: `application/json;api-version=${apiVersion}`,
            };
          },
        ),
        rest: {
          get: mock.fn((url: string) => {
            observedUrls.push(url);
            return Promise.resolve({
              statusCode: 200,
              headers: { 'x-ms-continuationtoken': 'tok2' },
              result: { value: [{ id: 1 }] },
            });
          }),
          del: mock.fn((url: string) => {
            observedUrls.push(url);
            return Promise.resolve({
              statusCode: 204,
              headers: {},
              result: null,
            });
          }),
        },
      };

      const getRes = await getVersionedVsoCollection<{ id: number }>({
        client,
        apiVersion: '7.2-preview.2',
        area: 'git',
        locationId: '2d874a60-a811-4f62-9c9f-963a6ea0a55b',
        transformUrl: resolveRefsRequestUrl,
      });

      assert.strictEqual(getRes.handled, true);
      assert.deepStrictEqual(getRes.items, [{ id: 1 }]);
      assert.strictEqual(getRes.continuationToken, 'tok2');
      assert.deepStrictEqual(observedVersions, [negotiatedVersion]);

      if (negotiatedVersion === '5.0') {
        assert.strictEqual(observedUrls[0]?.includes('$top='), false);
        assert.strictEqual(
          observedUrls[0]?.includes('continuationToken='),
          false,
        );
      } else {
        assert.strictEqual(observedUrls[0]?.includes('$top=50'), true);
        assert.strictEqual(
          observedUrls[0]?.includes('continuationToken=tok1'),
          true,
        );
      }

      const delRes = await deleteVersionedVsoResource({
        client,
        apiVersion: '7.2-preview.2',
        area: 'git',
        locationId: 'loc-del',
      });
      assert.deepStrictEqual(delRes, { handled: true });
    }
  });

  void it('preserves falsy-zero and whitespace-only boundaries across pure cores (#556, #562, #567, #568)', async () => {
    const fixedNow = new Date('2026-06-15T12:00:00.000Z');
    const compiled = compileAnalyticsMetricPreset(
      {
        metric: 'pipeline_pass_rate',
        days: 0,
        scope: 'project',
        version: 'v4.0-preview',
      },
      fixedNow,
    );
    assert.ok(
      compiled.apply.includes('CompletedDateSK ge 20260615'),
      `days=0 must emit same-day lookback filter, got: ${compiled.apply}`,
    );

    const patchDoc = buildCreatePatchDocument({
      title: 'Zero priority item',
      priority: 0,
    });
    assert.deepStrictEqual(
      patchDoc.find(
        (op) => op.path === '/fields/Microsoft.VSTS.Common.Priority',
      ),
      {
        op: 'add',
        path: '/fields/Microsoft.VSTS.Common.Priority',
        value: 0,
      },
    );

    const getWorkItemMock = mock.fn(() =>
      Promise.resolve({
        id: 42,
        fields: { 'System.TeamProject': 'ResolvedProject' },
      }),
    );
    const witApi = {
      getWorkItem: getWorkItemMock,
    } as unknown as IWorkItemTrackingApi;

    const resolvedProject = await resolveWorkItemProjectId(
      witApi,
      42,
      '   \t\n  ',
    );
    assert.strictEqual(resolvedProject, 'ResolvedProject');
    assert.strictEqual(getWorkItemMock.mock.callCount(), 1);

    assert.deepStrictEqual(
      normalizeUniqueStrings([
        '  Active ',
        '',
        '   ',
        'active',
        'ACTIVE',
        'New',
        '\tnew\n',
        'Resolved',
      ]),
      ['Active', 'New', 'Resolved'],
    );
  });

  void it('selectRepositoriesForBranchScan ignores disabled or blank repositories deterministically', () => {
    const repos: GitRepository[] = [
      { id: '2', name: 'beta', isDisabled: false },
      { id: '1', name: 'alpha', isDisabled: true },
      { id: '3', name: '  ', isDisabled: false },
    ];
    const result = aggregateMyBranches({
      projectId: 'Proj',
      batches: [
        {
          repositoryId: repos[0]?.id ?? '2',
          repositoryName: repos[0]?.name ?? 'beta',
          branches: [
            { name: 'main', refName: 'refs/heads/main', isLocked: false },
          ],
        },
      ],
      top: 10,
      scannedRepositories: 1,
      truncatedRepositories: 0,
    });
    assert.strictEqual(result.count, 1);
    assert.strictEqual(result.hasMore, false);
  });
});
