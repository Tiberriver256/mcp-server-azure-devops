import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadHegel } from './test/hegel.ts';
import { getPersonalAccessTokenHandler, WebApi } from 'azure-devops-node-api';
import { probeAzureDevOpsWithPat } from '../cli/probe.ts';
import { listPipelineRuns } from '../features/pipelines/list-pipeline-runs/feature.ts';
import { ListPipelineRunsSchema } from '../features/pipelines/list-pipeline-runs/schema.ts';
import { getPipelineTimeline } from '../features/pipelines/pipeline-timeline/feature.ts';
import { clearPipelineApiVersionCache } from '../features/pipelines/api-version.ts';
import { clearSearchApiVersionCache } from '../features/search/api-version.ts';
import { searchCode } from '../features/search/search-code/feature.ts';
import { clearWikiApiVersionCache } from '../features/wikis/api-version.ts';
import { WikiClient } from '../features/wikis/wiki-client.ts';
import { AuthenticationMethod } from './auth/index.ts';
import { createAzureDevOpsSession } from './session/azure-devops-session.ts';
import { resolveIdentityId } from './session/identity-resolver.ts';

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

function loadProfile(filename: string): ServerProfileFixture {
  return JSON.parse(
    readFileSync(
      resolve(REPO_ROOT, 'tests/fixtures/ado-server-profiles', filename),
      'utf8',
    ),
  ) as ServerProfileFixture;
}

void describe('Azure DevOps M279 OpenAPI spec-driven differential & Hegel contract suite', () => {
  void it('verifies all 4 checked-in server profiles match M279 OpenAPI api-version availability and GA/preview rules', () => {
    const profileMap: ReadonlyArray<{
      readonly file: string;
      readonly release: '5.0' | '6.0' | '7.0' | '7.1';
    }> = [
      { file: 'server-2019-rtm.json', release: '5.0' },
      { file: 'server-2020.json', release: '6.0' },
      { file: 'server-2022.json', release: '7.0' },
      { file: 'services-cloud.json', release: '7.1' },
    ];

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

    for (const { file, release } of profileMap) {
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
          checkQueryAllowlist('ims.identities.read', url, '7.0');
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
          const runs: Array<Record<string, unknown>> = [];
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
              branch: filterBranch ?? undefined,
              state: filterState ?? undefined,
              top,
              orderBy: 'createdDate desc',
            },
            session,
          );
          assert.ok(listed.runs.length <= top);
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
