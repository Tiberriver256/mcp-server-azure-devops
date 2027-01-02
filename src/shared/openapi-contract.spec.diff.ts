import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadHegel } from './test/hegel.ts';
import { getPersonalAccessTokenHandler, WebApi } from 'azure-devops-node-api';
import { StageUpdateType } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { RunState } from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';
import { probeAzureDevOpsWithPat } from '../cli/probe.ts';
import { listPipelineRuns } from '../features/pipelines/list-pipeline-runs/feature.ts';
import { ListPipelineRunsSchema } from '../features/pipelines/list-pipeline-runs/schema.ts';
import { getPipelineTimeline } from '../features/pipelines/pipeline-timeline/feature.ts';
import { buildStageUpdateParameters } from '../features/pipelines/retry-pipeline-stage/feature.ts';
import { clearPipelineApiVersionCache } from '../features/pipelines/api-version.ts';
import { clearSearchApiVersionCache } from '../features/search/api-version.ts';
import {
  buildCodeSearchRequest,
  searchCode,
} from '../features/search/search-code/feature.ts';
import { buildWikiSearchRequest } from '../features/search/search-wiki/feature.ts';
import { buildWorkItemSearchRequest } from '../features/search/search-work-items/feature.ts';
import { clearWikiApiVersionCache } from '../features/wikis/api-version.ts';
import {
  WikiClient,
  buildCreateWikiRequest,
  buildGetProjectRequest,
  buildGetWikiPageRequest,
  buildListWikiPagesBatchRequest,
  buildUpdateWikiPageRequest,
} from '../features/wikis/wiki-client.ts';
import {
  buildListBranchesQuery,
  resolveRefsRequestUrl,
} from '../features/repositories/list-branches/branch-query.ts';
import {
  buildListOrganizationsAccountsRequest,
  buildListOrganizationsProfileRequest,
} from '../features/organizations/list-organizations/feature.ts';
import { buildGetMeRequest } from '../features/users/get-me/feature.ts';
import {
  parseOptionsCatalog,
  resolveVersionFromCatalog,
} from './api-version.ts';
import type { ApiResourceLocationLike } from './api-version.ts';
import { AuthenticationMethod } from './auth/index.ts';
import { resolveAzureDevOpsBaseUrls } from './azure-devops-url.ts';
import { AzureDevOpsValidationError } from './errors/azure-devops-errors.ts';
import {
  POLLING_AREA_TARGETS,
  planPrimaryPollRequest,
} from './events/polling-core.ts';
import { buildRequestUrl } from './http/http-primitives.ts';
import { createAzureDevOpsSession } from './session/azure-devops-session.ts';
import {
  buildResolveIdentityRequest,
  resolveIdentityId,
} from './session/identity-resolver.ts';

type ReleaseKey = '5.0' | '6.0' | '7.0' | '7.1';

interface OpenApiOperationContract {
  readonly area: string;
  readonly method: string;
  readonly host: string | null;
  readonly operationId: string | null;
  readonly pathTemplate: string;
  readonly pathParams: ReadonlyArray<{
    readonly name: string;
    readonly required: boolean;
    readonly type: string;
  }>;
  readonly bodySchemaName: string | null;
  readonly bodyProperties: readonly string[];
  readonly apiVersionByRelease: Record<string, string | null>;
  readonly queryParamsByRelease: Record<string, readonly string[]>;
}

interface OpenApiContractFixture {
  readonly schemaVersion: string;
  readonly source: {
    readonly gitCommitSha: string;
    readonly softwareHeritageRevision: string;
  };
  readonly operations: Record<string, OpenApiOperationContract>;
  readonly enums: {
    readonly RunState: readonly string[];
    readonly RunResult: readonly string[];
    readonly WikiType: readonly string[];
  };
}

interface ServerProfileFixture {
  readonly name: string;
  readonly apiVersions: { readonly maxGa: string };
  readonly directHttpVersions: Record<string, string | null>;
  readonly resourceLocations: Record<
    string,
    readonly ApiResourceLocationLike[]
  >;
}

const REPO_ROOT = process.cwd();
const CONTRACTS: OpenApiContractFixture = JSON.parse(
  readFileSync(
    resolve(
      REPO_ROOT,
      'tests/fixtures/openapi-contracts/azure-devops-m279-contracts.json',
    ),
    'utf8',
  ),
) as OpenApiContractFixture;

function getContractOperation(id: string): OpenApiOperationContract {
  const op = CONTRACTS.operations[id];
  assert.ok(op !== undefined, `Missing OpenAPI contract operation '${id}'`);
  return op;
}

const PROFILE_RELEASES: ReadonlyArray<{
  readonly file: string;
  readonly release: ReleaseKey;
}> = [
  { file: 'server-2019-rtm.json', release: '5.0' },
  { file: 'server-2020.json', release: '6.0' },
  { file: 'server-2022.json', release: '7.0' },
  { file: 'services-cloud.json', release: '7.1' },
];

function loadProfile(filename: string): ServerProfileFixture {
  return JSON.parse(
    readFileSync(
      resolve(REPO_ROOT, 'tests/fixtures/ado-server-profiles', filename),
      'utf8',
    ),
  ) as ServerProfileFixture;
}

/**
 * Compile an OpenAPI pathTemplate like `/{organization}/{project}/_apis/wiki/wikis/{wikiIdentifier}/pages`
 * into a strict regular expression honoring integer vs string path parameter types.
 */
function compilePathTemplateRegex(op: OpenApiOperationContract): RegExp {
  const paramTypes = new Map(op.pathParams.map((p) => [p.name, p.type]));
  const pattern = op.pathTemplate
    .replace(/[.*+?^${}()|[\]\\]/g, (ch) =>
      ch === '{' || ch === '}' ? ch : `\\${ch}`,
    )
    .replace(/\{([^}]+)\}/g, (_match, name: string) =>
      paramTypes.get(name) === 'integer' ? '\\d+' : '[^/]+',
    );
  return new RegExp(`^${pattern}$`, 'i');
}

function assertMatchesOpenApiContract(params: {
  readonly contractId: string;
  readonly release: ReleaseKey;
  readonly method: string;
  readonly url: string;
  readonly query?: Record<string, unknown>;
  readonly body?: Record<string, unknown>;
  readonly checkApiVersion?: boolean;
  readonly allowLocalhostHost?: boolean;
}): void {
  const op = CONTRACTS.operations[params.contractId];
  assert.ok(op, `Missing OpenAPI contract ${params.contractId}`);

  assert.strictEqual(
    params.method.toUpperCase(),
    op.method.toUpperCase(),
    `${params.contractId} (${params.release}): method mismatch`,
  );

  const normalizedQuery: Record<string, string | number | boolean | undefined> =
    {};
  for (const [k, v] of Object.entries(params.query ?? {})) {
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      normalizedQuery[k] = v;
    }
  }
  const fullUrl = new URL(buildRequestUrl(params.url, normalizedQuery));

  if (op.host !== null) {
    if (params.allowLocalhostHost) {
      assert.ok(
        fullUrl.hostname === '127.0.0.1' || fullUrl.hostname === 'localhost',
        `${params.contractId} (${params.release}): allowLocalhostHost is only permitted for localhost/127.0.0.1 (got "${fullUrl.host}")`,
      );
    } else {
      assert.strictEqual(
        fullUrl.host,
        op.host,
        `${params.contractId} (${params.release}): host mismatch`,
      );
    }
  }

  const pathRegex = compilePathTemplateRegex(op);
  assert.match(
    fullUrl.pathname,
    pathRegex,
    `${params.contractId} (${params.release}): pathname "${fullUrl.pathname}" does not match template "${op.pathTemplate}"`,
  );

  const expectedApiVersion = op.apiVersionByRelease[params.release];
  if (params.checkApiVersion !== false) {
    assert.ok(
      expectedApiVersion !== null,
      `${params.contractId} is not available in release ${params.release}`,
    );
    assert.strictEqual(
      fullUrl.searchParams.get('api-version'),
      expectedApiVersion,
      `${params.contractId} (${params.release}): api-version mismatch`,
    );
  } else {
    assert.ok(
      fullUrl.searchParams.has('api-version'),
      `${params.contractId} (${params.release}): missing api-version query param`,
    );
  }

  const allowedQuery = new Set(
    (op.queryParamsByRelease[params.release] ?? []).map((k) => k.toLowerCase()),
  );
  for (const key of fullUrl.searchParams.keys()) {
    assert.ok(
      allowedQuery.has(key.toLowerCase()),
      `${params.contractId} (${params.release}): non-OpenAPI query param "${key}" (allowed: ${[...allowedQuery].join(', ')})`,
    );
  }

  if (params.body !== undefined) {
    const allowedBody = new Set(op.bodyProperties);
    for (const key of Object.keys(params.body)) {
      if (params.body[key] === undefined) {
        continue;
      }
      assert.ok(
        allowedBody.has(key),
        `${params.contractId} (${params.release}): non-OpenAPI body property "${key}" (allowed: ${op.bodyProperties.join(', ')})`,
      );
    }
  }
}

void describe('Azure DevOps M279 OpenAPI spec-driven differential & Hegel contract suite', () => {
  void it('verifies all 4 checked-in server profiles match M279 OpenAPI api-version availability and GA/preview rules', () => {
    const keyToContractId: Record<string, string> = {
      'search/codesearchresults': 'search.code.fetch',
      'search/wikisearchresults': 'search.wiki.fetch',
      'search/workitemsearchresults': 'search.workItem.fetch',
      'pipelines/pipelines': 'pipelines.pipelines.list',
      'pipelines/runs': 'pipelines.runs.list',
      'build/logs': 'build.logs.get',
      'build/stages': 'build.stages.update',
      'wiki/wikis': 'wiki.wikis.list',
      'wiki/pages': 'wiki.pages.get',
      'wiki/pagesbatch': 'wiki.pagesBatch.get',
      'wit/comments': 'wit.comments.list',
      'core/teams': 'core.teams.listAll',
      'work/iterations/workitems': 'work.iterations.workItems',
      'git/refs': 'git.refs.list',
    };

    for (const { file, release } of PROFILE_RELEASES) {
      const profile = loadProfile(file);
      assert.equal(profile.apiVersions.maxGa, release);
      for (const [profileKey, contractId] of Object.entries(keyToContractId)) {
        const contract = CONTRACTS.operations[contractId];
        assert.ok(contract, `Missing OpenAPI contract ${contractId}`);
        const expected = contract.apiVersionByRelease[release];
        const actual = profile.directHttpVersions[profileKey];
        assert.equal(
          actual,
          expected,
          `Profile ${file} key "${profileKey}" (${String(actual)}) drifted from M279 OpenAPI ${release} (${String(expected)})`,
        );
      }
    }
  });

  void it('zero-network pure-core OpenAPI differential suite validates all pure request builders across 5.0, 6.0, 7.0, and 7.1', () => {
    const org = 'contoso';
    const project = 'DemoProject';
    const orgUrl = `https://dev.azure.com/${org}`;
    const baseUrls = resolveAzureDevOpsBaseUrls(orgUrl, { projectId: project });

    const negotiateForProfile = (
      profile: ServerProfileFixture,
      area: string,
      locationId: string,
      resourceName: string,
    ): string | null => {
      const catalog = parseOptionsCatalog({
        value: profile.resourceLocations[area] ?? [],
      });
      const resolved = resolveVersionFromCatalog(
        catalog,
        locationId,
        resourceName,
        '7.1',
      );
      return resolved.status === 'negotiated' ? resolved.apiVersion : null;
    };

    for (const { file, release } of PROFILE_RELEASES) {
      const profile = loadProfile(file);

      // 1. Git Refs: buildListBranchesQuery + resolveRefsRequestUrl
      const refsVersion = negotiateForProfile(
        profile,
        'git',
        '2d874a60-a811-4f62-9c9f-963a6ea0a55b',
        'refs',
      );
      assert.strictEqual(
        refsVersion,
        getContractOperation('git.refs.list').apiVersionByRelease[release],
      );
      assert.ok(refsVersion !== null);
      const branchQuery = buildListBranchesQuery({
        projectId: project,
        repositoryId: 'my-repo',
        filter: 'feature/auth',
        filterContains: 'auth',
        includeStatuses: true,
        latestStatusesOnly: true,
        top: 50,
        continuationToken: 'tok-1',
      });
      const refsQuery: Record<string, string | number | boolean | undefined> = {
        'api-version': refsVersion,
      };
      for (const [k, v] of Object.entries(branchQuery.queryParams)) {
        if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          refsQuery[k] = v;
        }
      }
      const rawRefsUrl = buildRequestUrl(
        `${orgUrl}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(branchQuery.repositoryId)}/refs`,
        refsQuery,
      );
      const resolvedRefsUrl = resolveRefsRequestUrl(rawRefsUrl, refsVersion);
      assertMatchesOpenApiContract({
        contractId: 'git.refs.list',
        release,
        method: 'GET',
        url: resolvedRefsUrl,
      });
      const parsedRefs = new URL(resolvedRefsUrl);
      assert.strictEqual(
        parsedRefs.searchParams.get('filter'),
        'heads/feature/auth',
      );
      assert.strictEqual(
        parsedRefs.searchParams.get('includeStatuses'),
        'true',
      );
      assert.strictEqual(
        parsedRefs.searchParams.get('latestStatusesOnly'),
        'true',
      );
      if (release === '5.0') {
        assert.strictEqual(parsedRefs.searchParams.has('$top'), false);
        assert.strictEqual(
          parsedRefs.searchParams.has('continuationToken'),
          false,
        );
      } else {
        assert.strictEqual(parsedRefs.searchParams.get('$top'), '50');
        assert.strictEqual(
          parsedRefs.searchParams.get('continuationToken'),
          'tok-1',
        );
      }

      // Conditional wire branch: includeMyBranches: true MUST omit `filter` query param
      const myBranchesQuery = buildListBranchesQuery({
        projectId: project,
        repositoryId: 'my-repo',
        includeMyBranches: true,
        includeStatuses: true,
        latestStatusesOnly: true,
        top: 25,
        continuationToken: 'tok-my',
      });
      assert.strictEqual(myBranchesQuery.wireFilter, undefined);
      assert.strictEqual('filter' in myBranchesQuery.queryParams, false);
      const myRefsQuery: Record<string, string | number | boolean | undefined> =
        {
          'api-version': refsVersion,
        };
      for (const [k, v] of Object.entries(myBranchesQuery.queryParams)) {
        if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          myRefsQuery[k] = v;
        }
      }
      const rawMyRefsUrl = buildRequestUrl(
        `${orgUrl}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(myBranchesQuery.repositoryId)}/refs`,
        myRefsQuery,
      );
      const resolvedMyRefsUrl = resolveRefsRequestUrl(
        rawMyRefsUrl,
        refsVersion,
      );
      assertMatchesOpenApiContract({
        contractId: 'git.refs.list',
        release,
        method: 'GET',
        url: resolvedMyRefsUrl,
      });
      const parsedMyRefs = new URL(resolvedMyRefsUrl);
      assert.strictEqual(parsedMyRefs.searchParams.has('filter'), false);
      assert.strictEqual(
        parsedMyRefs.searchParams.get('includeMyBranches'),
        'true',
      );
      assert.strictEqual(
        parsedMyRefs.searchParams.get('includeStatuses'),
        'true',
      );
      assert.strictEqual(
        parsedMyRefs.searchParams.get('latestStatusesOnly'),
        'true',
      );
      assert.strictEqual(
        parsedMyRefs.searchParams.has('$top'),
        release !== '5.0',
      );
      assert.strictEqual(
        parsedMyRefs.searchParams.has('continuationToken'),
        release !== '5.0',
      );

      // 2. Polling core: planPrimaryPollRequest (Work Item, Pull Request, Build Run)
      const wiPlan = planPrimaryPollRequest(
        {
          kind: 'work-item',
          organization: org,
          project,
          workItemId: 123,
        },
        orgUrl,
      );
      const wiVersion = negotiateForProfile(
        profile,
        POLLING_AREA_TARGETS['work-item'].area,
        POLLING_AREA_TARGETS['work-item'].locationId,
        POLLING_AREA_TARGETS['work-item'].resourceName,
      );
      assert.strictEqual(wiVersion, release);
      assert.strictEqual(
        new URL(wiPlan.url).pathname,
        `/${org}/${project}/_apis/wit/workitems/123`,
      );

      const prPlan = planPrimaryPollRequest(
        {
          kind: 'pull-request',
          organization: org,
          project,
          pullRequestId: 456,
        },
        orgUrl,
      );
      const prVersion = negotiateForProfile(
        profile,
        POLLING_AREA_TARGETS['pull-request'].area,
        POLLING_AREA_TARGETS['pull-request'].locationId,
        POLLING_AREA_TARGETS['pull-request'].resourceName,
      );
      assert.strictEqual(
        prVersion,
        getContractOperation('git.pullRequests.get').apiVersionByRelease[
          release
        ],
      );
      assert.ok(prVersion !== null);
      assertMatchesOpenApiContract({
        contractId: 'git.pullRequests.get',
        release,
        method: 'GET',
        url: prPlan.url,
        query: { 'api-version': prVersion },
      });

      const buildPlan = planPrimaryPollRequest(
        {
          kind: 'pipeline',
          organization: org,
          project,
          runId: 789,
        },
        orgUrl,
      );
      const buildVersion = negotiateForProfile(
        profile,
        POLLING_AREA_TARGETS.pipeline.area,
        POLLING_AREA_TARGETS.pipeline.locationId,
        POLLING_AREA_TARGETS.pipeline.resourceName,
      );
      assert.strictEqual(buildVersion, release);
      assert.strictEqual(
        new URL(buildPlan.url).pathname,
        `/${org}/${project}/_apis/build/builds/789`,
      );

      // 3. Core/Wiki builders
      const projVersion = negotiateForProfile(
        profile,
        'core',
        '603fe2ac-9723-48b9-88ad-09305aa6c6e1',
        'projects',
      );
      assert.strictEqual(
        projVersion,
        getContractOperation('core.projects.get').apiVersionByRelease[release],
      );
      assert.ok(projVersion !== null);
      const getProjectReq = buildGetProjectRequest({
        baseUrl: orgUrl,
        projectNameOrId: project,
        apiVersion: projVersion,
      });
      assertMatchesOpenApiContract({
        contractId: 'core.projects.get',
        release,
        method: getProjectReq.method,
        url: getProjectReq.url,
        query: getProjectReq.query,
      });

      const wikisVersion = negotiateForProfile(
        profile,
        'wiki',
        '288d122c-dbd4-451d-aa5f-7dbbba070728',
        'wikis',
      );
      assert.strictEqual(
        wikisVersion,
        getContractOperation('wiki.wikis.create').apiVersionByRelease[release],
      );
      assert.ok(wikisVersion !== null);
      for (const wikiType of CONTRACTS.enums.WikiType) {
        const createWikiReq = buildCreateWikiRequest({
          baseUrl: orgUrl,
          project,
          actualProjectId: 'proj-guid',
          apiVersion: wikisVersion,
          params:
            wikiType === 'codeWiki'
              ? {
                  name: 'DocsWiki',
                  projectId: project,
                  type: 'codeWiki',
                  repositoryId: 'repo-guid',
                  mappedPath: '/docs',
                  version: { version: 'main', versionType: 'branch' },
                }
              : { name: 'ProjWiki', projectId: project, type: 'projectWiki' },
        });
        assertMatchesOpenApiContract({
          contractId: 'wiki.wikis.create',
          release,
          method: createWikiReq.method,
          url: createWikiReq.url,
          query: createWikiReq.query,
          body: createWikiReq.body,
        });
      }

      const wikiPagesVersion = negotiateForProfile(
        profile,
        'wiki',
        '25d3fbc7-fe3d-46cb-b5a5-0b6f79caf27b',
        'pages',
      );
      assert.strictEqual(
        wikiPagesVersion,
        getContractOperation('wiki.pages.get').apiVersionByRelease[release],
      );
      assert.ok(wikiPagesVersion !== null);
      const getWikiPageReq = buildGetWikiPageRequest({
        baseUrl: orgUrl,
        project,
        wikiId: 'Demo.wiki',
        pagePath: '/Architecture/Overview',
        apiVersion: wikiPagesVersion,
      });
      assertMatchesOpenApiContract({
        contractId: 'wiki.pages.get',
        release,
        method: getWikiPageReq.method,
        url: getWikiPageReq.url,
        query: getWikiPageReq.query,
      });

      const updateWikiPageReq = buildUpdateWikiPageRequest({
        baseUrl: orgUrl,
        project,
        wikiId: 'Demo.wiki',
        pagePath: '/Architecture/Overview',
        apiVersion: wikiPagesVersion,
        content: { content: '# Updated' },
        currentETag: 'etag-1',
        options: { comment: 'Update docs' },
      });
      assert.strictEqual(updateWikiPageReq.headers['If-Match'], '"etag-1"');
      assertMatchesOpenApiContract({
        contractId: 'wiki.pages.createOrUpdate',
        release,
        method: updateWikiPageReq.method,
        url: updateWikiPageReq.url,
        query: updateWikiPageReq.query,
        body: updateWikiPageReq.body,
      });

      // Conditional wire branches for buildUpdateWikiPageRequest: new page (no ETag/comment, unprefixed path) & weak ETag override
      const createWikiPageReq = buildUpdateWikiPageRequest({
        baseUrl: orgUrl,
        project,
        wikiId: 'Demo.wiki',
        pagePath: 'Architecture/NewPage',
        apiVersion: wikiPagesVersion,
        content: { content: '# New Page' },
      });
      assert.strictEqual(createWikiPageReq.headers['If-Match'], undefined);
      assert.strictEqual(createWikiPageReq.query.path, '/Architecture/NewPage');
      assert.strictEqual(createWikiPageReq.query.comment, undefined);
      assertMatchesOpenApiContract({
        contractId: 'wiki.pages.createOrUpdate',
        release,
        method: createWikiPageReq.method,
        url: createWikiPageReq.url,
        query: createWikiPageReq.query,
        body: createWikiPageReq.body,
      });

      const weakEtagUpdateReq = buildUpdateWikiPageRequest({
        baseUrl: orgUrl,
        project,
        wikiId: 'Demo.wiki',
        pagePath: '/Architecture/Overview',
        apiVersion: wikiPagesVersion,
        content: { content: '# Weak ETag Update' },
        currentETag: 'ignored-old-etag',
        options: { comment: 'Weak ETag update', eTag: 'W/"weak-etag-2"' },
      });
      assert.strictEqual(
        weakEtagUpdateReq.headers['If-Match'],
        'W/"weak-etag-2"',
      );
      assertMatchesOpenApiContract({
        contractId: 'wiki.pages.createOrUpdate',
        release,
        method: weakEtagUpdateReq.method,
        url: weakEtagUpdateReq.url,
        query: weakEtagUpdateReq.query,
        body: weakEtagUpdateReq.body,
      });

      const pagesBatchVersion = negotiateForProfile(
        profile,
        'wiki',
        '32e4214e-09a0-4673-a10d-619091005a33',
        'pagesBatch',
      );
      assert.strictEqual(
        pagesBatchVersion,
        getContractOperation('wiki.pagesBatch.get').apiVersionByRelease[
          release
        ],
      );
      if (pagesBatchVersion !== null) {
        const batchReq = buildListWikiPagesBatchRequest({
          baseUrl: orgUrl,
          project,
          wikiId: 'Demo.wiki',
          apiVersion: pagesBatchVersion,
          top: 50,
          continuationToken: 'page-2',
        });
        assertMatchesOpenApiContract({
          contractId: 'wiki.pagesBatch.get',
          release,
          method: batchReq.method,
          url: batchReq.url,
          query: batchReq.query,
          body: batchReq.body,
        });
      }

      // 4. Search builders (code, wiki, work item)
      const codeSearchVersion = negotiateForProfile(
        profile,
        'search',
        'e7f29993-5b82-4fca-9386-f5cfe683d524',
        'codeSearchResults',
      );
      assert.strictEqual(
        codeSearchVersion,
        getContractOperation('search.code.fetch').apiVersionByRelease[release],
      );
      assert.ok(codeSearchVersion !== null);
      const codeSearchReq = buildCodeSearchRequest({
        searchBaseUrl: baseUrls.searchBaseUrl,
        projectId: project,
        apiVersion: codeSearchVersion,
        options: {
          searchText: 'authenticate',
          projectId: project,
          top: 10,
          skip: 0,
          includeSnippet: true,
        },
      });
      assertMatchesOpenApiContract({
        contractId: 'search.code.fetch',
        release,
        method: codeSearchReq.method,
        url: codeSearchReq.url,
        query: codeSearchReq.query,
        body: codeSearchReq.body as unknown as Record<string, unknown>,
      });
      assert.strictEqual(
        'includeSnippet' in codeSearchReq.body,
        release !== '5.0',
      );

      // Conditional wire branch: includeContent: true clamps $top <= 10, merges custom filters, and omits client-only includeContent
      const codeSearchWithContentReq = buildCodeSearchRequest({
        searchBaseUrl: baseUrls.searchBaseUrl,
        projectId: project,
        apiVersion: codeSearchVersion,
        options: {
          searchText: 'authenticate',
          projectId: project,
          top: 50,
          skip: 5,
          includeContent: true,
          includeSnippet: true,
          filters: { Repository: ['my-repo'], Branch: ['main'] },
        },
      });
      assertMatchesOpenApiContract({
        contractId: 'search.code.fetch',
        release,
        method: codeSearchWithContentReq.method,
        url: codeSearchWithContentReq.url,
        query: codeSearchWithContentReq.query,
        body: codeSearchWithContentReq.body as unknown as Record<
          string,
          unknown
        >,
      });
      assert.strictEqual(codeSearchWithContentReq.body.$top, 10);
      assert.strictEqual(
        'includeContent' in codeSearchWithContentReq.body,
        false,
      );
      assert.deepStrictEqual(codeSearchWithContentReq.body.filters, {
        Project: [project],
        Repository: ['my-repo'],
        Branch: ['main'],
      });
      assert.strictEqual(
        'includeSnippet' in codeSearchWithContentReq.body,
        release !== '5.0',
      );

      const serverCollectionUrl =
        'https://tfs.contoso.internal/tfs/DefaultCollection';
      const serverBaseUrls = resolveAzureDevOpsBaseUrls(serverCollectionUrl);

      const wikiSearchVersion = negotiateForProfile(
        profile,
        'search',
        'e90e7664-7049-4100-9a86-66b161d81080',
        'wikiSearchResults',
      );
      assert.strictEqual(
        wikiSearchVersion,
        getContractOperation('search.wiki.fetch').apiVersionByRelease[release],
      );
      assert.ok(wikiSearchVersion !== null);
      const wikiSearchReq = buildWikiSearchRequest({
        baseUrls,
        apiVersion: wikiSearchVersion,
        options: {
          searchText: 'runbook',
          projectId: project,
          top: 10,
          skip: 0,
          includeFacets: true,
          filters: { Project: ['SecondaryProject'] },
        },
      });
      assertMatchesOpenApiContract({
        contractId: 'search.wiki.fetch',
        release,
        method: wikiSearchReq.method,
        url: wikiSearchReq.url,
        query: wikiSearchReq.query,
        body: wikiSearchReq.body as unknown as Record<string, unknown>,
      });
      assert.deepStrictEqual(wikiSearchReq.body.filters, {
        Project: [project, 'SecondaryProject'],
      });

      // Services org-wide wiki search (no project segment) with populated filters
      const wikiAllowedBody = new Set(
        getContractOperation('search.wiki.fetch').bodyProperties,
      );
      const wikiOrgWideReq = buildWikiSearchRequest({
        baseUrls,
        apiVersion: wikiSearchVersion,
        options: {
          searchText: 'runbook',
          top: 25,
          skip: 5,
          includeFacets: true,
          filters: { Project: ['Alpha', 'Beta'] },
        },
      });
      assert.strictEqual(wikiOrgWideReq.method, 'POST');
      assert.strictEqual(
        wikiOrgWideReq.url,
        `https://almsearch.dev.azure.com/${org}/_apis/search/wikisearchresults`,
      );
      assert.strictEqual(
        wikiOrgWideReq.query['api-version'],
        wikiSearchVersion,
      );
      assert.deepStrictEqual(wikiOrgWideReq.body.filters, {
        Project: ['Alpha', 'Beta'],
      });
      for (const key of Object.keys(wikiOrgWideReq.body)) {
        assert.ok(wikiAllowedBody.has(key));
      }

      // Server-mode wiki search: requires projectId/defaultProject/projectFromUrl and targets collection/project URL
      assert.throws(
        () =>
          buildWikiSearchRequest({
            baseUrls: serverBaseUrls,
            apiVersion: wikiSearchVersion,
            options: { searchText: 'runbook' },
          }),
        AzureDevOpsValidationError,
      );
      const wikiServerReq = buildWikiSearchRequest({
        baseUrls: serverBaseUrls,
        apiVersion: wikiSearchVersion,
        defaultProject: project,
        options: {
          searchText: 'runbook',
          top: 15,
          skip: 0,
          includeFacets: false,
          filters: { Project: ['SecondaryProject'] },
        },
      });
      assert.strictEqual(wikiServerReq.method, 'POST');
      assert.strictEqual(
        wikiServerReq.url,
        `${serverCollectionUrl}/${project}/_apis/search/wikisearchresults`,
      );
      assert.strictEqual(wikiServerReq.query['api-version'], wikiSearchVersion);
      assert.deepStrictEqual(wikiServerReq.body.filters, {
        Project: [project, 'SecondaryProject'],
      });
      for (const key of Object.keys(wikiServerReq.body)) {
        assert.ok(wikiAllowedBody.has(key));
      }

      const witSearchVersion = negotiateForProfile(
        profile,
        'search',
        '73b2c9e2-ff9e-4447-8cda-5f5b21ff7cae',
        'workItemSearchResults',
      );
      assert.strictEqual(
        witSearchVersion,
        getContractOperation('search.workItem.fetch').apiVersionByRelease[
          release
        ],
      );
      assert.ok(witSearchVersion !== null);
      const witSearchReq = buildWorkItemSearchRequest({
        baseUrls,
        apiVersion: witSearchVersion,
        options: {
          searchText: 'regression',
          projectId: project,
          top: 10,
          skip: 0,
          includeFacets: true,
          filters: {
            'System.WorkItemType': ['Bug'],
            'System.State': ['Active'],
          },
          orderBy: [{ field: 'system.changeddate', sortOrder: 'DESC' }],
        },
      });
      assertMatchesOpenApiContract({
        contractId: 'search.workItem.fetch',
        release,
        method: witSearchReq.method,
        url: witSearchReq.url,
        query: witSearchReq.query,
        body: witSearchReq.body as unknown as Record<string, unknown>,
      });
      assert.deepStrictEqual(witSearchReq.body.filters, {
        'System.TeamProject': [project],
        'System.WorkItemType': ['Bug'],
        'System.State': ['Active'],
      });
      assert.deepStrictEqual(witSearchReq.body.$orderBy, [
        { field: 'system.changeddate', sortOrder: 'DESC' },
      ]);

      // Services org-wide work item search (no project segment) with populated filters and orderBy
      const witAllowedBody = new Set(
        getContractOperation('search.workItem.fetch').bodyProperties,
      );
      const witOrgWideReq = buildWorkItemSearchRequest({
        baseUrls,
        apiVersion: witSearchVersion,
        options: {
          searchText: 'regression',
          top: 20,
          skip: 0,
          includeFacets: true,
          filters: {
            'System.WorkItemType': ['Bug', 'Task'],
            'System.State': ['Active'],
          },
          orderBy: [{ field: 'system.id', sortOrder: 'ASC' }],
        },
      });
      assert.strictEqual(witOrgWideReq.method, 'POST');
      assert.strictEqual(
        witOrgWideReq.url,
        `https://almsearch.dev.azure.com/${org}/_apis/search/workitemsearchresults`,
      );
      assert.strictEqual(witOrgWideReq.query['api-version'], witSearchVersion);
      assert.deepStrictEqual(witOrgWideReq.body.filters, {
        'System.WorkItemType': ['Bug', 'Task'],
        'System.State': ['Active'],
      });
      assert.deepStrictEqual(witOrgWideReq.body.$orderBy, [
        { field: 'system.id', sortOrder: 'ASC' },
      ]);
      for (const key of Object.keys(witOrgWideReq.body)) {
        assert.ok(witAllowedBody.has(key));
      }

      // Server-mode work item search: requires projectId/defaultProject/projectFromUrl and targets collection/project URL
      assert.throws(
        () =>
          buildWorkItemSearchRequest({
            baseUrls: serverBaseUrls,
            apiVersion: witSearchVersion,
            options: { searchText: 'regression' },
          }),
        AzureDevOpsValidationError,
      );
      const witServerReq = buildWorkItemSearchRequest({
        baseUrls: serverBaseUrls,
        apiVersion: witSearchVersion,
        defaultProject: project,
        options: {
          searchText: 'regression',
          top: 15,
          skip: 5,
          includeFacets: false,
          filters: {
            'System.WorkItemType': ['Bug'],
            'System.AreaPath': [`${project}\\Core`],
          },
          orderBy: [{ field: 'system.changeddate', sortOrder: 'DESC' }],
        },
      });
      assert.strictEqual(witServerReq.method, 'POST');
      assert.strictEqual(
        witServerReq.url,
        `${serverCollectionUrl}/${project}/_apis/search/workitemsearchresults`,
      );
      assert.strictEqual(witServerReq.query['api-version'], witSearchVersion);
      assert.deepStrictEqual(witServerReq.body.filters, {
        'System.TeamProject': [project],
        'System.WorkItemType': ['Bug'],
        'System.AreaPath': [`${project}\\Core`],
      });
      assert.deepStrictEqual(witServerReq.body.$orderBy, [
        { field: 'system.changeddate', sortOrder: 'DESC' },
      ]);
      for (const key of Object.keys(witServerReq.body)) {
        assert.ok(witAllowedBody.has(key));
      }

      // 5.5. Identity Resolution: buildResolveIdentityRequest across all 4 releases against ims.identities.read
      const imsVersion = negotiateForProfile(
        profile,
        'ims',
        '28010c54-d0c0-4c89-a5b0-1c9e188b9fb7',
        'identities',
      );
      const imsContractVersion = getContractOperation('ims.identities.read')
        .apiVersionByRelease[release];
      if (release === '5.0') {
        assert.strictEqual(imsContractVersion, null);
        assert.strictEqual(imsVersion, '5.0');
        const imsReq50 = buildResolveIdentityRequest({
          baseUrls,
          identifier: 'alice@contoso.com',
          apiVersion: imsVersion,
        });
        assert.strictEqual(imsReq50.method, 'GET');
        assert.strictEqual(
          imsReq50.url,
          `https://vssps.dev.azure.com/${org}/_apis/identities`,
        );
        assert.strictEqual(imsReq50.query['api-version'], '5.0');
      } else {
        assert.strictEqual(imsVersion, imsContractVersion);
        assert.ok(imsVersion !== null);
        const imsReq = buildResolveIdentityRequest({
          baseUrls,
          identifier: 'alice@contoso.com',
          apiVersion: imsVersion,
        });
        assertMatchesOpenApiContract({
          contractId: 'ims.identities.read',
          release,
          method: imsReq.method,
          url: imsReq.url,
          query: imsReq.query,
        });
      }

      // 5. Pipelines Stage Update: buildStageUpdateParameters
      const stageVersion = negotiateForProfile(
        profile,
        'build',
        'b8aac6c9-744b-46e1-88fc-3550969f9313',
        'stages',
      );
      assert.strictEqual(
        stageVersion,
        getContractOperation('build.stages.update').apiVersionByRelease[
          release
        ],
      );
      if (stageVersion !== null) {
        const stageBody = buildStageUpdateParameters({
          state: 'retry',
          stageUpdateType: StageUpdateType.Retry,
          forceRetryAllJobs: true,
          negotiatedApiVersion: stageVersion,
        });
        assertMatchesOpenApiContract({
          contractId: 'build.stages.update',
          release,
          method: 'PATCH',
          url: `${orgUrl}/${project}/_apis/build/builds/42/stages/Deploy`,
          query: { 'api-version': stageVersion },
          body: stageBody as unknown as Record<string, unknown>,
        });
        // Releases < 7.2 must reject v7.2-only state="run" and retryDependencies
        assert.throws(
          () =>
            buildStageUpdateParameters({
              state: 'run',
              stageUpdateType: StageUpdateType.Run,
              forceRetryAllJobs: false,
              negotiatedApiVersion: stageVersion,
            }),
          AzureDevOpsValidationError,
        );
        assert.throws(
          () =>
            buildStageUpdateParameters({
              state: 'retry',
              stageUpdateType: StageUpdateType.Retry,
              forceRetryAllJobs: false,
              retryDependencies: true,
              negotiatedApiVersion: stageVersion,
            }),
          AzureDevOpsValidationError,
        );
      }
    }

    // 6. Profile & Accounts cloud-only builders
    const listOrgProfileReq = buildListOrganizationsProfileRequest(orgUrl);
    assert.strictEqual(
      new URL(listOrgProfileReq.url).host,
      getContractOperation('profile.profiles.get').host,
    );
    assertMatchesOpenApiContract({
      contractId: 'profile.profiles.get',
      release: '6.0',
      method: listOrgProfileReq.method,
      url: listOrgProfileReq.url,
    });

    const listOrgAccountsReq =
      buildListOrganizationsAccountsRequest('member-123');
    assert.strictEqual(
      new URL(listOrgAccountsReq.url).host,
      getContractOperation('account.accounts.list').host,
    );
    assertMatchesOpenApiContract({
      contractId: 'account.accounts.list',
      release: '6.0',
      method: listOrgAccountsReq.method,
      url: listOrgAccountsReq.url,
    });

    const getMeReq = buildGetMeRequest(orgUrl);
    const getMeUrl = new URL(getMeReq.url);
    assert.strictEqual(getMeReq.method, 'GET');
    assert.strictEqual(getMeUrl.host, 'vssps.dev.azure.com');
    assert.strictEqual(getMeUrl.pathname, `/${org}/_apis/profile/profiles/me`);
    assert.strictEqual(
      getMeUrl.searchParams.get('api-version'),
      getContractOperation('profile.profiles.get').apiVersionByRelease['7.1'],
    );
    const profileAllowedQuery = new Set(
      getContractOperation('profile.profiles.get').queryParamsByRelease[
        '7.1'
      ] ?? [],
    );
    for (const key of getMeUrl.searchParams.keys()) {
      assert.ok(profileAllowedQuery.has(key));
    }

    // Cloud-only profile builders MUST reject Azure DevOps Server (on-prem) URLs
    for (const serverUrl of [
      'https://tfs.contoso.internal/tfs/DefaultCollection',
      'http://ado.corp.local/DefaultCollection',
    ]) {
      assert.throws(
        () => buildListOrganizationsProfileRequest(serverUrl),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => buildGetMeRequest(serverUrl),
        AzureDevOpsValidationError,
      );
    }
  });

  void it('ListPipelineRunsSchema accepts every official M279 OpenAPI RunState and RunResult enum value', () => {
    for (const state of CONTRACTS.enums.RunState) {
      const parsed = ListPipelineRunsSchema.safeParse({
        pipelineId: 1,
        state,
      });
      assert.equal(
        parsed.success,
        true,
        `ListPipelineRunsSchema rejected official OpenAPI RunState "${state}"`,
      );
    }
    for (const result of CONTRACTS.enums.RunResult) {
      const parsed = ListPipelineRunsSchema.safeParse({
        pipelineId: 1,
        result,
      });
      assert.equal(
        parsed.success,
        true,
        `ListPipelineRunsSchema rejected official OpenAPI RunResult "${result}"`,
      );
    }
  });

  void it('wire-level OpenAPI contract oracle + Hegel fuzzer validates outgoing requests and sparse/boundary responses', async () => {
    const violations: string[] = [];
    let currentRunsPayload: unknown[] = [];

    const checkQueryAllowlist = (
      contractId: string,
      url: URL,
      release: '7.0' | '7.1' = '7.0',
    ) => {
      const op = CONTRACTS.operations[contractId];
      assert.ok(op);
      const allowed = new Set(
        (op.queryParamsByRelease[release] ?? []).map((k) => k.toLowerCase()),
      );
      if (!url.searchParams.has('api-version')) {
        violations.push(
          `${contractId}: missing required api-version query param`,
        );
      }
      for (const key of url.searchParams.keys()) {
        if (!allowed.has(key.toLowerCase())) {
          violations.push(
            `${contractId}: non-OpenAPI query param "${key}" (allowed: ${[...allowed].join(', ')})`,
          );
        }
      }
    };

    const checkBodyAllowlist = (
      contractId: string,
      body: Record<string, unknown>,
    ) => {
      const op = CONTRACTS.operations[contractId];
      assert.ok(op);
      const allowed = new Set(op.bodyProperties);
      for (const key of Object.keys(body)) {
        if (!allowed.has(key)) {
          violations.push(
            `${contractId}: non-OpenAPI body property "${key}" (allowed: ${op.bodyProperties.join(', ')})`,
          );
        }
      }
    };

    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const method = (req.method ?? 'GET').toUpperCase();

        // OPTIONS location catalog for server-2022 (7.0)
        if (method === 'OPTIONS') {
          const area = url.pathname.split('/').pop() ?? '';
          const locByArea: Record<string, unknown[]> = {
            location: [
              {
                id: 'e81700f7-3be2-46de-8624-2eb35882fcaa',
                area: 'Location',
                resourceName: 'ResourceAreas',
                routeTemplate: '_apis/ResourceAreas/{areaId}',
                resourceVersion: 1,
                minVersion: '1.0',
                maxVersion: '7.0',
                releasedVersion: '0.0',
              },
            ],
            pipelines: [
              {
                id: '7859261e-d2e9-4a68-b820-a5d84cc5bb3d',
                area: 'pipelines',
                resourceName: 'runs',
                resourceVersion: 1,
                minVersion: '6.0',
                maxVersion: '7.0',
                releasedVersion: '7.0',
              },
            ],
            build: [
              {
                id: '8baac422-4c6e-4de5-8532-db96d92acffa',
                area: 'build',
                resourceName: 'timeline',
                resourceVersion: 3,
                minVersion: '1.0',
                maxVersion: '7.0',
                releasedVersion: '7.0',
              },
            ],
            wiki: [
              {
                id: '25d3fbc7-fe3d-46cb-b5a5-0b6f79caf27b',
                area: 'wiki',
                resourceName: 'pages',
                resourceVersion: 1,
                minVersion: '1.0',
                maxVersion: '7.0',
                releasedVersion: '7.0',
              },
              {
                id: '32e4214e-09a0-4673-a10d-619091005a33',
                area: 'wiki',
                resourceName: 'pagesBatch',
                resourceVersion: 1,
                minVersion: '6.0',
                maxVersion: '7.0',
                releasedVersion: '7.0',
              },
            ],
            search: [
              {
                id: 'e7f29993-5b82-4fca-9386-f5cfe683d524',
                area: 'search',
                resourceName: 'codeSearchResults',
                resourceVersion: 1,
                minVersion: '1.0',
                maxVersion: '7.0',
                releasedVersion: '7.0',
              },
            ],
          };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ value: locByArea[area.toLowerCase()] ?? [] }),
          );
          return;
        }

        if (method === 'GET' && /\/_apis\/resourceareas/i.test(url.pathname)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ count: 0, value: null }));
          return;
        }

        if (
          method === 'GET' &&
          /\/_apis\/pipelines\/\d+\/runs$/i.test(url.pathname)
        ) {
          checkQueryAllowlist('pipelines.runs.list', url, '7.0');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              count: currentRunsPayload.length,
              value: currentRunsPayload,
            }),
          );
          return;
        }

        if (
          method === 'GET' &&
          /\/_apis\/build\/builds\/\d+\/timeline\/[^/]+$/i.test(url.pathname)
        ) {
          checkQueryAllowlist('build.timeline.get', url, '7.0');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'tl-1', changeId: 1, records: [] }));
          return;
        }

        if (
          method === 'GET' &&
          /\/_apis\/wiki\/wikis\/[^/]+\/pages$/i.test(url.pathname)
        ) {
          checkQueryAllowlist('wiki.pages.get', url, '7.0');
          res.writeHead(200, {
            'Content-Type': 'text/plain',
            ETag: '"etag-1"',
          });
          res.end('# Hello Wiki');
          return;
        }

        if (
          method === 'POST' &&
          /\/_apis\/wiki\/wikis\/[^/]+\/pagesbatch$/i.test(url.pathname)
        ) {
          checkQueryAllowlist('wiki.pagesBatch.get', url, '7.0');
          checkBodyAllowlist(
            'wiki.pagesBatch.get',
            JSON.parse(rawBody) as Record<string, unknown>,
          );
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ value: [{ id: 1, path: '/Home', order: 0 }] }),
          );
          return;
        }

        if (
          method === 'POST' &&
          /\/_apis\/search\/codesearchresults$/i.test(url.pathname)
        ) {
          checkQueryAllowlist('search.code.fetch', url, '7.0');
          checkBodyAllowlist(
            'search.code.fetch',
            JSON.parse(rawBody) as Record<string, unknown>,
          );
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ count: 0, results: [] }));
          return;
        }

        if (method === 'GET' && /\/_apis\/identities$/i.test(url.pathname)) {
          try {
            assertMatchesOpenApiContract({
              contractId: 'ims.identities.read',
              release: '7.0',
              method,
              url: url.toString(),
              allowLocalhostHost: true,
            });
          } catch (err) {
            violations.push(err instanceof Error ? err.message : String(err));
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              value: [
                {
                  id: '11111111-2222-3333-4444-555555555555',
                  providerDisplayName: 'Alice',
                },
              ],
            }),
          );
          return;
        }

        if (method === 'GET' && /\/_apis\/projects$/i.test(url.pathname)) {
          checkQueryAllowlist('core.projects.list', url, '7.0');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ count: 1, value: [{ id: 'p1', name: 'Demo' }] }),
          );
          return;
        }

        violations.push(
          `Unmatched OpenAPI route: ${method} ${url.pathname}${url.search}`,
        );
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Not found' }));
      });
    });

    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', () => {
        resolveListen();
      });
    });
    const { port } = server.address() as AddressInfo;
    const orgUrl = `http://127.0.0.1:${port}/DefaultCollection`;

    clearPipelineApiVersionCache();
    clearWikiApiVersionCache();
    clearSearchApiVersionCache();

    try {
      const session = createAzureDevOpsSession({
        organizationUrl: orgUrl,
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        defaultProject: 'Demo',
        apiVersion: '7.0',
      });
      const connection = new WebApi(
        orgUrl,
        getPersonalAccessTokenHandler('test-pat'),
      );

      // Drive Hegel-generated OpenAPI-valid sparse/mixed run payloads through listPipelineRuns
      const { hegel, gs } = await loadHegel();
      await hegel.testAsync(
        async (tc) => {
          const runCount = tc.draw(
            gs.integers({ minValue: 0, maxValue: 6 }),
            'runCount',
          );
          const runs: Array<{
            id: number;
            name: string;
            state: string;
            result?: string;
            createdDate: string;
            resources: { repositories: { self: { refName: string } } };
          }> = [];
          for (let i = 0; i < runCount; i += 1) {
            const state = tc.draw(
              gs.sampledFrom(CONTRACTS.enums.RunState),
              'state',
            );
            const result = tc.draw(
              gs.optional(gs.sampledFrom(CONTRACTS.enums.RunResult)),
              'result',
            );
            const branch = tc.draw(
              gs.sampledFrom(['refs/heads/main', 'refs/heads/release']),
              'branch',
            );
            runs.push({
              id: i + 1,
              name: `Run-${i + 1}`,
              state,
              ...(result ? { result } : {}),
              createdDate: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
              resources: { repositories: { self: { refName: branch } } },
            });
          }
          currentRunsPayload = runs;
          const filterBranch = tc.draw(
            gs.optional(gs.sampledFrom(['main', 'refs/heads/release'])),
            'filterBranch',
          );
          const filterState = tc.draw(
            gs.optional(
              gs.sampledFrom(['completed', 'inProgress', 'canceling'] as const),
            ),
            'filterState',
          );
          const top = tc.draw(gs.integers({ minValue: 1, maxValue: 5 }), 'top');

          const listed = await listPipelineRuns(
            connection,
            {
              projectId: 'Demo',
              pipelineId: 7,
              ...(filterBranch ? { branch: filterBranch } : {}),
              ...(filterState ? { state: filterState } : {}),
              top,
              orderBy: 'createdDate desc',
            },
            session,
          );

          // Independent oracle for branch filter, state filter, descending createdDate sort, and top slice
          const expectedRef = filterBranch
            ? filterBranch.startsWith('refs/')
              ? filterBranch
              : `refs/heads/${filterBranch}`
            : undefined;
          const expectedRuns = runs
            .filter((r) => {
              if (
                expectedRef &&
                r.resources.repositories.self.refName.toLowerCase() !==
                  expectedRef.toLowerCase()
              ) {
                return false;
              }
              if (
                filterState &&
                r.state.toLowerCase() !== filterState.toLowerCase()
              ) {
                return false;
              }
              return true;
            })
            .sort(
              (a, b) => Date.parse(b.createdDate) - Date.parse(a.createdDate),
            )
            .slice(0, top);

          assert.strictEqual(listed.runs.length, expectedRuns.length);
          assert.ok(listed.runs.length <= top);
          assert.deepStrictEqual(
            listed.runs.map((r) => r.id),
            expectedRuns.map((r) => r.id),
          );

          for (let i = 0; i < listed.runs.length; i += 1) {
            const run = listed.runs[i];
            assert.ok(run !== undefined);
            if (expectedRef) {
              assert.strictEqual(
                run.resources?.repositories?.['self']?.refName?.toLowerCase(),
                expectedRef.toLowerCase(),
              );
            }
            if (filterState) {
              const rawState: unknown = run.state;
              const actualState =
                typeof rawState === 'number'
                  ? RunState[rawState]?.toLowerCase()
                  : typeof rawState === 'string'
                    ? rawState.toLowerCase()
                    : undefined;
              assert.strictEqual(actualState, filterState.toLowerCase());
            }
            if (i > 0) {
              const prevRun = listed.runs[i - 1];
              assert.ok(prevRun !== undefined);
              const toEpochMs = (raw: unknown): number =>
                typeof raw === 'object' &&
                raw !== null &&
                'getTime' in raw &&
                typeof raw.getTime === 'function'
                  ? Number(raw.getTime())
                  : Date.parse(String(raw));
              const prevMs = toEpochMs(prevRun.createdDate);
              const currMs = toEpochMs(run.createdDate);
              assert.ok(
                prevMs >= currMs,
                `Expected createdDate desc ordering: ${prevMs} < ${currMs}`,
              );
            }
          }
        },
        { testCases: 20 },
      );

      // Verify remaining direct-HTTP endpoints conform strictly to M279 OpenAPI
      await getPipelineTimeline(
        connection,
        { projectId: 'Demo', runId: 42, timelineId: 'tl-1' },
        session,
      );

      const wiki = new WikiClient(session);
      await wiki.getPage('Demo', 'Demo.wiki', '/Home');
      await wiki.listWikiPages('Demo', 'Demo.wiki');

      await searchCode(
        connection,
        { projectId: 'Demo', searchText: 'TODO', top: 5 },
        session,
      );

      await resolveIdentityId(session, 'alice@contoso.com');

      const probe = await probeAzureDevOpsWithPat({
        orgUrl,
        pat: 'test-pat',
        preferredApiVersion: '7.0',
      });
      assert.equal(probe.ok, true);

      assert.deepEqual(
        violations,
        [],
        `OpenAPI contract violations detected:\n${violations.join('\n')}`,
      );
    } finally {
      clearPipelineApiVersionCache();
      clearWikiApiVersionCache();
      clearSearchApiVersionCache();
      server.closeAllConnections();
      await new Promise<void>((resolveClose) => {
        server.close(() => {
          resolveClose();
        });
      });
    }
  });
});
