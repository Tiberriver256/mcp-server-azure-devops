import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { describe, it, mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { WebApi } from 'azure-devops-node-api';
import type {
  GitChange,
  IdentityRefWithVote,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { z } from 'zod';
import { eventsFeature } from '../../../features/events/feature-module.ts';
import { fetchRunArtifacts } from '../../../features/pipelines/artifacts.ts';
import { downloadPipelineArtifact } from '../../../features/pipelines/download-pipeline-artifact/feature.ts';
import { pipelinesFeature } from '../../../features/pipelines/feature-module.ts';
import { projectsFeature } from '../../../features/projects/feature-module.ts';
import { createPullRequest } from '../../../features/pull-requests/create-pull-request/feature.ts';
import { managePullRequestReviewers } from '../../../features/pull-requests/manage-pull-request-reviewers/feature.ts';
import { updatePullRequest } from '../../../features/pull-requests/update-pull-request/feature.ts';
import {
  normalizeRepoPathKey,
  planCommitHeadFetches,
  stageCommitChanges,
} from '../../../features/repositories/create-commit/commit-staging.ts';
import { createCommit } from '../../../features/repositories/create-commit/feature.ts';
import { repositoriesFeature } from '../../../features/repositories/feature-module.ts';
import { clearSearchApiVersionCache } from '../../../features/search/api-version.ts';
import { searchCode } from '../../../features/search/search-code/feature.ts';
import { workItemsFeature } from '../../../features/work-items/feature-module.ts';
import { listWorkItemsForArtifact } from '../../../features/work-items/list-work-items-for-artifact/feature.ts';
import { updateWorkItemsBatch } from '../../../features/work-items/update-work-items-batch/feature.ts';
import { createAzureDevOpsServerFromModules } from '../../../server-core.ts';
import { evaluateHealthEndpointResponse } from '../../../transport/http-policy.ts';
import { createHttpServerFactory } from '../../../transport/http-server-factory.ts';
import { startStreamableHttpServer } from '../../../transport/http.ts';
import { AuthenticationMethod } from '../../auth/index.ts';
import type { AuthProvider } from '../../auth/index.ts';
import { resolveAzureDevOpsBaseUrls } from '../../azure-devops-url.ts';
import { EventEngine } from '../../events/event-engine.ts';
import { defineTool } from '../../registry/tool-registry.ts';
import type { FeatureModule } from '../../registry/tool-registry.ts';
import type { ToolContext } from '../../session/azure-devops-session.ts';
import type { AzureDevOpsConfig } from '../../types/index.ts';
import {
  BLOB_FETCH_CONCURRENCY,
  buildBatchGitChangesDiffs,
} from '../../utils/git-diff.ts';

const ALICE_GUID = '11111111-1111-4111-8111-111111111111';
const BOB_GUID = '22222222-2222-4222-8222-222222222222';

const EventsListResultSchema = z.object({
  resultType: z.literal('complete'),
  events: z.array(z.unknown()),
});

function createBaseConfig(
  overrides: Partial<AzureDevOpsConfig> = {},
): AzureDevOpsConfig {
  return {
    organizationUrl: 'https://dev.azure.com/contoso',
    authMethod: AuthenticationMethod.PersonalAccessToken,
    personalAccessToken: 'test-pat',
    defaultProject: 'proj',
    toolsets: ['events'],
    ...overrides,
  };
}

function createFakeAuthProvider(label: string): AuthProvider {
  return {
    method: AuthenticationMethod.EntraObo,
    getAuthorizationHeader: () => Promise.resolve(`Bearer ${label}`),
    getBearerToken: () => Promise.resolve(label),
    createRequestHandler: () => Promise.reject(new Error('unused')),
  };
}

function createToolContext(options: {
  readonly webApi: WebApi;
  readonly signal?: AbortSignal;
  readonly requestAzureDevOps?: ToolContext['requestAzureDevOps'];
}): ToolContext {
  const baseUrls = resolveAzureDevOpsBaseUrls('https://dev.azure.com/contoso');
  return {
    config: {
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat',
      defaultProject: 'proj',
      apiVersion: '7.1',
      readOnly: false,
      spotlighting: false,
    },
    baseUrls,
    http: {} as ToolContext['http'],
    signal: options.signal,
    getWebApi: () => Promise.resolve(options.webApi),
    getAuthHeader: () => Promise.resolve('Basic test'),
    requestAzureDevOps:
      options.requestAzureDevOps ??
      (() => Promise.resolve({ status: 200, headers: {}, data: {} as never })),
    resolveBaseUrls: () => baseUrls,
    resolveProjectId: (id) => id ?? 'proj',
    resolveOptionalProjectId: (id) => id ?? 'proj',
  };
}

void describe('Category 3 unit guards: concurrency bounds, abort propagation, and teardown lifecycle', () => {
  void describe('Global BLOB_FETCH_CONCURRENCY and shared OID deduplication (#580)', () => {
    void it('enforces global BLOB_FETCH_CONCURRENCY across multiple commits simultaneously and deduplicates shared OIDs', async () => {
      const changeGroups: GitChange[][] = Array.from(
        { length: 4 },
        (_, commitIdx) =>
          Array.from({ length: 5 }, (_, entryIdx) => ({
            item: {
              path: `/src/commit-${commitIdx}/file-${entryIdx}.ts`,
              objectId:
                entryIdx === 0
                  ? 'shared-oid-across-commits'
                  : `unique-${commitIdx}-${entryIdx}`,
            },
          })),
      );

      let inFlight = 0;
      let peakInFlight = 0;
      const fetchCounts = new Map<string, number>();

      const gitApi = {
        getBlobContent: async (
          _repo: string,
          objectId: string,
        ): Promise<NodeJS.ReadableStream> => {
          fetchCounts.set(objectId, (fetchCounts.get(objectId) ?? 0) + 1);
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          try {
            await delay(10);
            return Readable.from([Buffer.from(`blob:${objectId}\n`, 'utf8')]);
          } finally {
            inFlight -= 1;
          }
        },
      };

      const diffs = await buildBatchGitChangesDiffs(
        gitApi,
        'repo-1',
        'proj-1',
        changeGroups,
      );

      assert.ok(
        peakInFlight <= BLOB_FETCH_CONCURRENCY,
        `peakInFlight=${peakInFlight} exceeded BLOB_FETCH_CONCURRENCY=${BLOB_FETCH_CONCURRENCY}`,
      );
      assert.strictEqual(diffs.length, 4);
      assert.strictEqual(fetchCounts.get('shared-oid-across-commits'), 1);

      for (let c = 0; c < 4; c += 1) {
        const commitDiffs = diffs[c];
        assert.ok(commitDiffs !== undefined);
        assert.strictEqual(commitDiffs.length, 5);
        for (let e = 0; e < 5; e += 1) {
          assert.strictEqual(
            commitDiffs[e]?.path,
            `/src/commit-${c}/file-${e}.ts`,
          );
        }
      }
    });
  });

  void describe('AbortSignal propagation and prefetch non-swallowing (#581/#587)', () => {
    void it('update_work_items_batch rejects already-aborted signal before tag prefetch or per-item updates', async () => {
      const controller = new AbortController();
      controller.abort(new Error('client cancelled'));

      const getWorkItemsBatch = mock.fn(() => Promise.resolve([]));
      const getWorkItem = mock.fn(() => Promise.resolve({ id: 1, fields: {} }));
      const updateWorkItemFn = mock.fn(() =>
        Promise.resolve({ id: 1, rev: 2, fields: {} }),
      );

      const connection = {
        getWorkItemTrackingApi: () =>
          Promise.resolve({
            getWorkItemsBatch,
            getWorkItem,
            updateWorkItem: updateWorkItemFn,
          }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          updateWorkItemsBatch(
            connection,
            {
              items: [
                { workItemId: 1, tagsToAdd: ['t1'] },
                { workItemId: 2, tagsToAdd: ['t2'] },
              ],
            },
            { signal: controller.signal },
          ),
        /cancelled/i,
      );

      assert.strictEqual(getWorkItemsBatch.mock.callCount(), 0);
      assert.strictEqual(getWorkItem.mock.callCount(), 0);
      assert.strictEqual(updateWorkItemFn.mock.callCount(), 0);
    });

    void it('update_work_items_batch rethrows mid-flight abort during tag prefetch without fallback getWorkItem calls', async () => {
      const controller = new AbortController();
      const getWorkItem = mock.fn(() => Promise.resolve({ id: 1, fields: {} }));
      const updateWorkItemFn = mock.fn(() =>
        Promise.resolve({ id: 1, rev: 2, fields: {} }),
      );

      const connection = {
        getWorkItemTrackingApi: () =>
          Promise.resolve({
            getWorkItemsBatch: async () => {
              controller.abort(new Error('mid-flight abort'));
              await Promise.resolve();
              throw new Error('aborted during batch tag prefetch');
            },
            getWorkItem,
            updateWorkItem: updateWorkItemFn,
          }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          updateWorkItemsBatch(
            connection,
            {
              items: [
                { workItemId: 10, tagsToAdd: ['urgent'] },
                { workItemId: 11, tagsToAdd: ['urgent'] },
              ],
            },
            { signal: controller.signal },
          ),
        /aborted during batch tag prefetch/,
      );

      assert.strictEqual(getWorkItem.mock.callCount(), 0);
      assert.strictEqual(updateWorkItemFn.mock.callCount(), 0);
    });

    void it('manage_pull_request_reviewers rejects already-aborted signal without network calls', async () => {
      const controller = new AbortController();
      controller.abort(new Error('already aborted'));

      const getPullRequestReviewers = mock.fn(() => Promise.resolve([]));
      const createPullRequestReviewer = mock.fn((body: IdentityRefWithVote) =>
        Promise.resolve(body),
      );

      const webApi = {
        getGitApi: () =>
          Promise.resolve({
            getPullRequestReviewers,
            createPullRequestReviewer,
          }),
      } as unknown as WebApi;

      const ctx = createToolContext({ webApi, signal: controller.signal });

      await assert.rejects(
        () =>
          managePullRequestReviewers(ctx, {
            action: 'update',
            pullRequestId: 7,
            repositoryId: 'repo-1',
            projectId: 'proj',
            reviewers: [{ id: ALICE_GUID }, { id: BOB_GUID }],
          }),
        /abort|cancel/i,
      );

      assert.strictEqual(getPullRequestReviewers.mock.callCount(), 0);
      assert.strictEqual(createPullRequestReviewer.mock.callCount(), 0);
    });

    void it('manage_pull_request_reviewers propagates mid-flight abort during bulk prefetch instead of falling back to per-reviewer reads', async () => {
      const controller = new AbortController();

      const getPullRequestReviewer = mock.fn(() =>
        Promise.resolve({ id: ALICE_GUID, isRequired: true }),
      );
      const createPullRequestReviewer = mock.fn((body: IdentityRefWithVote) =>
        Promise.resolve(body),
      );

      const webApi = {
        getGitApi: () =>
          Promise.resolve({
            getPullRequestReviewers: async () => {
              controller.abort(new Error('aborted during prefetch'));
              await Promise.resolve();
              throw new Error('aborted during reviewer prefetch');
            },
            getPullRequestReviewer,
            createPullRequestReviewer,
          }),
      } as unknown as WebApi;

      const ctx = createToolContext({ webApi, signal: controller.signal });

      await assert.rejects(
        () =>
          managePullRequestReviewers(ctx, {
            action: 'update',
            pullRequestId: 7,
            repositoryId: 'repo-1',
            projectId: 'proj',
            reviewers: [{ id: ALICE_GUID }, { id: BOB_GUID }],
          }),
        /abort|cancel/i,
      );

      assert.strictEqual(
        getPullRequestReviewer.mock.callCount(),
        0,
        'aborted bulk prefetch must not trigger fallback getPullRequestReviewer calls',
      );
      assert.strictEqual(createPullRequestReviewer.mock.callCount(), 0);
    });

    void it('get_project_details propagates mid-flight abort during bulk getFields prefetch instead of swallowing and falling back', async () => {
      const controller = new AbortController();
      const tool = projectsFeature.tools.find(
        (t) => t.name === 'get_project_details',
      );
      assert.ok(tool, 'get_project_details tool must be registered');

      const getWorkItemTypeFieldsWithReferences = mock.fn(() =>
        Promise.resolve([]),
      );

      const webApi = {
        getCoreApi: () =>
          Promise.resolve({
            getProject: () =>
              Promise.resolve({
                id: 'proj-1',
                name: 'proj',
                capabilities: {
                  processTemplate: {
                    templateName: 'Agile',
                    templateTypeId: 'tpl-1',
                  },
                },
              }),
          }),
        getWorkItemTrackingApi: () =>
          Promise.resolve({
            getWorkItemTypes: () =>
              Promise.resolve([{ name: 'Bug', referenceName: 'System.Bug' }]),
            getFields: async () => {
              controller.abort(new Error('aborted during getFields'));
              await Promise.resolve();
              throw new Error('aborted during bulk field prefetch');
            },
            getWorkItemTypeFieldsWithReferences,
          }),
      } as unknown as WebApi;

      const ctx = createToolContext({ webApi, signal: controller.signal });

      await assert.rejects(
        () =>
          tool.execute(ctx, {
            projectId: 'proj',
            includeProcess: true,
            includeWorkItemTypes: true,
            includeFields: true,
          }),
        /abort|cancel/i,
      );

      assert.strictEqual(
        getWorkItemTypeFieldsWithReferences.mock.callCount(),
        0,
        'aborted bulk getFields must not fall back to per-type field fetches',
      );
    });
  });

  void describe('Shutdown, drain, and post-close teardown lifecycle (#555/#583)', () => {
    void it('calling server.onclose() BEFORE getOrCreateEventEngine() never leaves a live EventEngine open', async () => {
      const server = createAzureDevOpsServerFromModules(createBaseConfig(), [
        eventsFeature,
      ]);
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'test-client', version: '1.0.0' });

      await server.connect(serverTransport);
      await client.connect(clientTransport);

      server.onclose?.();

      await assert.rejects(
        () => client.request({ method: 'events/list' }, EventsListResultSchema),
        /Events functionality is disabled/i,
      );

      await client.close();
      await server.close();
    });

    void it('calling server.onclose() DURING in-flight getOrCreateEventEngine() closes the newly created EventEngine', async () => {
      const closeSpy = mock.method(EventEngine.prototype, 'close');
      let capturedGetEventEngine:
        | (() => Promise<EventEngine | undefined>)
        | undefined;
      try {
        const probeFeature: FeatureModule = {
          toolset: 'projects',
          tools: [
            defineTool({
              name: 'probe_event_engine_race',
              description: 'Captures ctx.getEventEngine for lifecycle testing',
              schema: z.object({}),
              readOnly: true,
              handler: (ctx) => {
                capturedGetEventEngine = ctx.getEventEngine;
                return Promise.resolve({ ok: true });
              },
            }),
          ],
        };

        const server = createAzureDevOpsServerFromModules(
          createBaseConfig({ toolsets: ['projects', 'events'] }),
          [probeFeature, eventsFeature],
          undefined,
          new Set([
            'probe_event_engine_race',
            ...eventsFeature.tools.map((t) => t.name),
          ]),
        );
        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        const client = new Client({ name: 'test-client', version: '1.0.0' });

        await server.connect(serverTransport);
        await client.connect(clientTransport);

        await client.callTool({
          name: 'probe_event_engine_race',
          arguments: {},
        });
        assert.ok(
          capturedGetEventEngine,
          'events-enabled server must expose ctx.getEventEngine',
        );

        const closesBefore = closeSpy.mock.callCount();
        // Start lazy EventEngine creation, then immediately trigger server.onclose()
        // while loadEventEngineModule().then(...) is still in flight.
        const pendingEngine = capturedGetEventEngine();
        server.onclose?.();
        const resolvedEngine = await pendingEngine;

        assert.strictEqual(
          resolvedEngine,
          undefined,
          'getOrCreateEventEngine() must return undefined when server closes mid-init',
        );
        assert.strictEqual(
          closeSpy.mock.callCount(),
          closesBefore + 1,
          'EventEngine created concurrently with server.onclose() must be closed immediately',
        );

        await client.close();
        await server.close();
      } finally {
        closeSpy.mock.restore();
      }
    });

    void it('isolated PAT HTTP session cleanup() closes lazily created EventEngine even without server.close()', async () => {
      const closeSpy = mock.method(EventEngine.prototype, 'close');
      const sharedEngine = new EventEngine();
      try {
        const factory = createHttpServerFactory(
          createBaseConfig(),
          {
            allowPerRequestPat: true,
            eventBufferSize: 16,
            eventPollIntervalMs: 5_000,
          },
          sharedEngine,
          (cfg, deps) =>
            createAzureDevOpsServerFromModules(cfg, [eventsFeature], deps),
        );

        const created = factory({
          personalAccessToken: 'per-request-pat-secret',
          disabledTools: [],
          sessionId: 'isolated-session-1',
          supportsTasks: true,
        });

        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        const client = new Client({ name: 'test-client', version: '1.0.0' });
        await created.server.connect(serverTransport);
        await client.connect(clientTransport);

        // Lazily materialize the isolated EventEngine via real MCP request
        const listRes = await client.request(
          { method: 'events/list' },
          EventsListResultSchema,
        );
        assert.ok(listRes.events.length > 0);

        const closesBeforeCleanup = closeSpy.mock.callCount();
        // Call cleanup() WITHOUT calling created.server.close()
        await created.cleanup?.();

        assert.strictEqual(
          closeSpy.mock.callCount(),
          closesBeforeCleanup + 1,
          'cleanup() on isolated PAT session must close its lazily created EventEngine',
        );

        await client.close();
        await created.server.close();
      } finally {
        closeSpy.mock.restore();
        sharedEngine.close();
      }
    });

    void it('shared-engine HTTP session cleanup() cleans up only the session without closing sharedEventEngine', async () => {
      const sharedEngine = new EventEngine();
      const cleanupSessionSpy = mock.method(sharedEngine, 'cleanupSession');
      const closeSpy = mock.method(sharedEngine, 'close');
      try {
        const factory = createHttpServerFactory(
          createBaseConfig(),
          {
            allowPerRequestPat: false,
            eventBufferSize: 16,
            eventPollIntervalMs: 5_000,
          },
          sharedEngine,
          (cfg, deps) =>
            createAzureDevOpsServerFromModules(cfg, [eventsFeature], deps),
        );

        const created = factory({
          disabledTools: [],
          sessionId: 'shared-session-1',
          supportsTasks: true,
        });

        await created.cleanup?.();

        assert.strictEqual(cleanupSessionSpy.mock.callCount(), 1);
        assert.deepStrictEqual(cleanupSessionSpy.mock.calls[0]?.arguments, [
          'shared-session-1',
        ]);
        assert.strictEqual(closeSpy.mock.callCount(), 0);
      } finally {
        cleanupSessionSpy.mock.restore();
        closeSpy.mock.restore();
        sharedEngine.close();
      }
    });

    void it('entra-obo stateless factory disables event tools and does not allocate an EventEngine', async () => {
      const closeSpy = mock.method(EventEngine.prototype, 'close');
      try {
        const factory = createHttpServerFactory(
          createBaseConfig(),
          {
            allowPerRequestPat: false,
            eventBufferSize: 16,
            eventPollIntervalMs: 5_000,
          },
          undefined,
          (cfg, deps) =>
            createAzureDevOpsServerFromModules(cfg, [eventsFeature], deps),
        );

        const created = factory({
          disabledTools: [],
          supportsTasks: false,
          authProvider: createFakeAuthProvider('obo-user'),
          user: { oid: 'oid-1', tid: 'tid-1', upn: 'user@contoso.com' },
        });

        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        const client = new Client({ name: 'test-client', version: '1.0.0' });
        await created.server.connect(serverTransport);
        await client.connect(clientTransport);

        await assert.rejects(
          () =>
            client.request({ method: 'events/list' }, EventsListResultSchema),
          /Events functionality is disabled/i,
        );

        await client.close();
        await created.server.close();
        assert.strictEqual(closeSpy.mock.callCount(), 0);
      } finally {
        closeSpy.mock.restore();
      }
    });

    void it('HTTP shutdown drain rejects in-flight and new POST intake with HTTP 503 and Connection: close without dangling sockets', async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);

      let releaseCreateServer: (() => void) | undefined;
      let createServerStartedResolve: (() => void) | undefined;
      const createServerStarted = new Promise<void>((resolve) => {
        createServerStartedResolve = resolve;
      });
      const createServerGate = new Promise<void>((resolve) => {
        releaseCreateServer = resolve;
      });

      let releaseCleanup: (() => void) | undefined;
      let cleanupStartedResolve: (() => void) | undefined;
      const cleanupStarted = new Promise<void>((resolve) => {
        cleanupStartedResolve = resolve;
      });
      const cleanupGate = new Promise<void>((resolve) => {
        releaseCleanup = resolve;
      });

      let createCount = 0;
      const started = await startStreamableHttpServer({
        host: '127.0.0.1',
        port: 0,
        mode: 'stateful',
        enableJsonResponse: true,
        shutdownDrainMs: 2_000,
        version: '0.0.0-test',
        createServer: async () => {
          createCount += 1;
          if (createCount === 1) {
            return {
              server: createAzureDevOpsServerFromModules(createBaseConfig(), [
                eventsFeature,
              ]),
              cleanup: async () => {
                cleanupStartedResolve?.();
                await cleanupGate;
              },
            };
          }
          createServerStartedResolve?.();
          await createServerGate;
          return {
            server: createAzureDevOpsServerFromModules(createBaseConfig(), [
              eventsFeature,
            ]),
          };
        },
      });

      try {
        // Establish one active stateful session so close() enters draining while
        // awaiting session cleanup (before closing the listening TCP socket).
        const initRes = await fetch(started.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 0,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'drain-session', version: '1.0.0' },
            },
          }),
        });
        assert.strictEqual(initRes.status, 200);
        await initRes.text();

        const inFlightPostPromise = fetch(started.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'drain-inflight', version: '1.0.0' },
            },
          }),
        });

        await createServerStarted;

        // Begin graceful shutdown drain while POST #1 is mid-flight inside createServer
        const closePromise = started.close();
        await cleanupStarted;

        // While draining (before httpServer.close()), a new POST must be rejected with 503 + Connection: close
        const newPostWhileDraining = await fetch(started.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'drain-new', version: '1.0.0' },
            },
          }),
        });

        // Release in-flight createServer and session cleanup so drain completes
        releaseCreateServer?.();
        const inFlightRes = await inFlightPostPromise;
        releaseCleanup?.();
        await closePromise;

        assert.strictEqual(newPostWhileDraining.status, 503);
        assert.strictEqual(
          newPostWhileDraining.headers.get('connection')?.toLowerCase(),
          'close',
          'new POST rejected during shutdown drain must include Connection: close',
        );

        assert.strictEqual(inFlightRes.status, 503);
        assert.strictEqual(
          inFlightRes.headers.get('connection')?.toLowerCase(),
          'close',
          'in-flight POST rejected during shutdown drain must include Connection: close',
        );

        assert.deepStrictEqual(unhandled, []);
      } finally {
        releaseCreateServer?.();
        releaseCleanup?.();
        await started.close();
        process.off('unhandledRejection', onUnhandled);
      }
    });
  });

  void describe('Iter-2 Category 3 regressions (Issues 1-7)', () => {
    void it('Issue 1: manage_pull_request_reviewers rethrows mid-flight abort in Phase 2 instead of returning partial success', async () => {
      const controller = new AbortController();
      let callCount = 0;

      const webApi = {
        getGitApi: () =>
          Promise.resolve({
            createPullRequestReviewer: async (
              body: IdentityRefWithVote,
              _repo: string,
              _prId: number,
              reviewerId: string,
            ): Promise<IdentityRefWithVote> => {
              callCount += 1;
              if (callCount === 1) {
                return { id: reviewerId, isRequired: Boolean(body.isRequired) };
              }
              controller.abort(new Error('client aborted phase 2'));
              await Promise.resolve();
              throw new Error('aborted during createPullRequestReviewer');
            },
          }),
      } as unknown as WebApi;

      const ctx = createToolContext({ webApi, signal: controller.signal });

      await assert.rejects(
        () =>
          managePullRequestReviewers(ctx, {
            action: 'add',
            pullRequestId: 42,
            repositoryId: 'repo-1',
            projectId: 'proj',
            reviewers: [{ id: ALICE_GUID }, { id: BOB_GUID }],
          }),
        /cancelled/i,
      );
    });

    void it('Issue 2: update_work_items_batch rethrows mid-flight abort in per-item catch instead of returning summary', async () => {
      const controller = new AbortController();
      let callCount = 0;

      const connection = {
        getWorkItemTrackingApi: () =>
          Promise.resolve({
            updateWorkItem: async (_h: unknown, _d: unknown, id: number) => {
              callCount += 1;
              if (callCount === 1) {
                return { id, rev: 2, fields: {} };
              }
              controller.abort(new Error('client aborted item 2'));
              await Promise.resolve();
              throw new Error('aborted during per-item updateWorkItem');
            },
          }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          updateWorkItemsBatch(
            connection,
            {
              items: [
                { workItemId: 101, title: 'First' },
                { workItemId: 102, title: 'Second' },
              ],
            },
            { signal: controller.signal },
          ),
        /aborted during per-item updateWorkItem|cancelled/i,
      );
    });

    void it('Issue 3: create_pull_request bounds reviewer resolution and tag creation concurrency to 5 and honors abort', async () => {
      let reviewerInFlight = 0;
      let peakReviewerInFlight = 0;
      let labelInFlight = 0;
      let peakLabelInFlight = 0;

      const webApi = {
        getGitApi: () =>
          Promise.resolve({
            createPullRequest: () =>
              Promise.resolve({ pullRequestId: 99, labels: [] }),
            createPullRequestLabel: async (label: { name: string }) => {
              labelInFlight += 1;
              peakLabelInFlight = Math.max(peakLabelInFlight, labelInFlight);
              try {
                await delay(5);
                return { name: label.name };
              } finally {
                labelInFlight -= 1;
              }
            },
          }),
      } as unknown as WebApi;

      const ctx = createToolContext({
        webApi,
        requestAzureDevOps: async <T = unknown>(opts: {
          query?: Record<string, unknown>;
        }) => {
          reviewerInFlight += 1;
          peakReviewerInFlight = Math.max(
            peakReviewerInFlight,
            reviewerInFlight,
          );
          try {
            await delay(5);
            const email = String(opts.query?.['filterValue'] ?? '');
            const idx = Number.parseInt(email.replace(/\D/g, ''), 10) || 1;
            const hex = idx.toString(16).padStart(12, '0');
            return {
              status: 200,
              headers: {},
              data: {
                value: [
                  {
                    id: `11111111-1111-4111-8111-${hex}`,
                    providerDisplayName: email,
                    properties: { Account: { $value: email } },
                  },
                ],
              } as T,
            };
          } finally {
            reviewerInFlight -= 1;
          }
        },
      });

      const reviewers = Array.from(
        { length: 12 },
        (_, i) => `user${i + 1}@contoso.com`,
      );
      const tags = Array.from({ length: 12 }, (_, i) => `tag-${i + 1}`);

      const pr = await createPullRequest(
        webApi,
        'proj',
        'repo-1',
        {
          title: 'Bounded PR',
          sourceRefName: 'refs/heads/feature',
          targetRefName: 'refs/heads/main',
          reviewers,
          tags,
        },
        ctx,
      );

      assert.strictEqual(pr.pullRequestId, 99);
      assert.ok(
        peakReviewerInFlight <= 5,
        `peakReviewerInFlight=${peakReviewerInFlight} exceeded 5`,
      );
      assert.ok(
        peakLabelInFlight <= 5,
        `peakLabelInFlight=${peakLabelInFlight} exceeded 5`,
      );

      const abortedController = new AbortController();
      abortedController.abort(new Error('cancelled'));
      const abortedCtx = createToolContext({
        webApi,
        signal: abortedController.signal,
      });
      await assert.rejects(
        () =>
          createPullRequest(
            webApi,
            'proj',
            'repo-1',
            {
              title: 'Aborted PR',
              sourceRefName: 'refs/heads/feature',
              targetRefName: 'refs/heads/main',
            },
            abortedCtx,
          ),
        /cancelled/i,
      );
    });

    void it('Issue 3: list_work_items_for_artifact bounds git repository lookups to 5 and honors abort', async () => {
      let repoInFlight = 0;
      let peakRepoInFlight = 0;

      const connection = {
        getGitApi: () =>
          Promise.resolve({
            getRepository: async (repositoryId: string) => {
              repoInFlight += 1;
              peakRepoInFlight = Math.max(peakRepoInFlight, repoInFlight);
              try {
                await delay(5);
                const idx =
                  Number.parseInt(repositoryId.replace(/\D/g, ''), 10) || 1;
                const hex = idx.toString(16).padStart(12, '0');
                return {
                  id: `22222222-2222-4222-8222-${hex}`,
                  project: { id: '11111111-1111-4111-8111-111111111111' },
                };
              } finally {
                repoInFlight -= 1;
              }
            },
          }),
        getWorkItemTrackingApi: () =>
          Promise.resolve({
            queryWorkItemsForArtifactUris: () =>
              Promise.resolve({ artifactUrisQueryResult: {} }),
          }),
      } as unknown as WebApi;

      const gitArtifacts = Array.from({ length: 12 }, (_, i) => ({
        kind: 'pullRequest' as const,
        repositoryId: `repo-${i + 1}`,
        pullRequestId: i + 1,
      }));

      await listWorkItemsForArtifact(connection, {
        projectId: 'proj',
        gitArtifacts,
      });

      assert.ok(
        peakRepoInFlight <= 5,
        `peakRepoInFlight=${peakRepoInFlight} exceeded 5`,
      );

      const controller = new AbortController();
      controller.abort(new Error('cancelled'));
      await assert.rejects(
        () =>
          listWorkItemsForArtifact(
            connection,
            { projectId: 'proj', gitArtifacts },
            { signal: controller.signal },
          ),
        /cancelled/i,
      );
    });

    void it('Issue 4: update_pull_request deduplicates same-GUID aliases and rethrows aborts in inner catch blocks', async () => {
      const activeByGuid = new Map<string, number>();
      let maxPerGuidConcurrency = 0;
      let createCalls = 0;

      const webApi = {
        getGitApi: () =>
          Promise.resolve({
            getPullRequestById: () =>
              Promise.resolve({ pullRequestId: 55, repository: { id: 'r1' } }),
            updatePullRequest: () => Promise.resolve({ pullRequestId: 55 }),
            createPullRequestReviewer: async (
              _body: IdentityRefWithVote,
              _repo: string,
              _prId: number,
              reviewerId: string,
            ) => {
              createCalls += 1;
              const key = reviewerId.toLowerCase();
              const active = (activeByGuid.get(key) ?? 0) + 1;
              activeByGuid.set(key, active);
              maxPerGuidConcurrency = Math.max(maxPerGuidConcurrency, active);
              try {
                await delay(5);
                return { id: reviewerId };
              } finally {
                activeByGuid.set(key, (activeByGuid.get(key) ?? 1) - 1);
              }
            },
            deletePullRequestReviewer: async () => {
              await Promise.resolve();
              throw new Error('delete aborted');
            },
          }),
      } as unknown as WebApi;

      const ctx = createToolContext({
        webApi,
        requestAzureDevOps: <T = unknown>(opts: {
          query?: Record<string, unknown>;
        }) => {
          const filterValue = String(opts.query?.['filterValue'] ?? '');
          return Promise.resolve({
            status: 200,
            headers: {},
            data: (filterValue === 'alice@contoso.com'
              ? {
                  value: [
                    {
                      id: ALICE_GUID,
                      providerDisplayName: 'Alice',
                      properties: { Account: { $value: 'alice@contoso.com' } },
                    },
                  ],
                }
              : { value: [] }) as T,
          });
        },
      });

      await updatePullRequest(
        {
          projectId: 'proj',
          repositoryId: 'r1',
          pullRequestId: 55,
          addReviewers: [
            'alice@contoso.com',
            ALICE_GUID,
            ALICE_GUID.toUpperCase(),
          ],
        },
        webApi,
        ctx,
      );

      assert.strictEqual(maxPerGuidConcurrency, 1);
      assert.strictEqual(createCalls, 1);

      const abortController = new AbortController();
      const abortWebApi = {
        getGitApi: () =>
          Promise.resolve({
            getPullRequestById: () =>
              Promise.resolve({ pullRequestId: 55, repository: { id: 'r1' } }),
            updatePullRequest: () => Promise.resolve({ pullRequestId: 55 }),
            deletePullRequestReviewer: async () => {
              abortController.abort(new Error('client aborted remove'));
              await Promise.resolve();
              throw new Error('delete aborted in flight');
            },
          }),
      } as unknown as WebApi;

      const abortCtx = createToolContext({
        webApi: abortWebApi,
        signal: abortController.signal,
      });

      await assert.rejects(
        () =>
          updatePullRequest(
            {
              projectId: 'proj',
              repositoryId: 'r1',
              pullRequestId: 55,
              removeReviewers: [ALICE_GUID],
            },
            abortWebApi,
            abortCtx,
          ),
        /delete aborted in flight|cancelled/i,
      );
    });

    void it('Issue 5: downloadPipelineArtifact, fetchRunArtifacts, and get_project_details rethrow on abort instead of swallowing', async () => {
      // 5a: downloadPipelineArtifact container probe catch must not swallow abort
      const dlController = new AbortController();
      const dlConnection = {
        serverUrl: 'https://dev.azure.com/contoso',
        getBuildApi: () =>
          Promise.resolve({
            getArtifacts: () =>
              Promise.resolve([
                {
                  name: 'drop',
                  resource: {
                    type: 'Container',
                    data: '#/12345/drop',
                  },
                },
              ]),
          }),
        getFileContainerApi: () =>
          Promise.resolve({
            getItem: async () => {
              dlController.abort(new Error('aborted container probe'));
              await Promise.resolve();
              throw new Error('socket closed on abort');
            },
          }),
      } as unknown as WebApi;

      const dlCtx = createToolContext({
        webApi: dlConnection,
        signal: dlController.signal,
      });

      await assert.rejects(
        () =>
          downloadPipelineArtifact(
            dlConnection,
            {
              projectId: 'proj',
              runId: 10,
              artifactPath: 'drop/file.txt',
            },
            dlCtx,
          ),
        /cancelled/i,
      );

      // 5b: fetchRunArtifacts must rethrow abort instead of returning []
      const artController = new AbortController();
      const artConnection = {
        serverUrl: 'https://dev.azure.com/contoso',
        getBuildApi: () =>
          Promise.resolve({
            getArtifacts: () =>
              Promise.resolve([
                {
                  name: 'drop',
                  resource: {
                    type: 'Container',
                    data: '#/12345/drop',
                  },
                },
              ]),
          }),
        getFileContainerApi: () =>
          Promise.resolve({
            getItems: async () => {
              artController.abort(new Error('aborted artifact listing'));
              await Promise.resolve();
              throw new Error('aborted getItems');
            },
          }),
      } as unknown as WebApi;

      const artCtx = createToolContext({
        webApi: artConnection,
        signal: artController.signal,
      });

      await assert.rejects(
        () => fetchRunArtifacts(artConnection, 'proj', 10, undefined, artCtx),
        /cancelled/i,
      );

      // 5c: get_project_details with includeTeams: true and includeProcess: false checks abort after Promise.all
      const projController = new AbortController();
      const tool = projectsFeature.tools.find(
        (t) => t.name === 'get_project_details',
      );
      assert.ok(tool);
      const projWebApi = {
        getCoreApi: () =>
          Promise.resolve({
            getProject: () =>
              Promise.resolve({
                id: 'proj-1',
                name: 'proj',
              }),
            getTeams: async () => {
              projController.abort(new Error('aborted during getTeams'));
              await Promise.resolve();
              return [{ id: 'team-1', name: 'Team 1' }];
            },
          }),
      } as unknown as WebApi;

      const projCtx = createToolContext({
        webApi: projWebApi,
        signal: projController.signal,
      });

      await assert.rejects(
        () =>
          tool.execute(projCtx, {
            projectId: 'proj',
            includeTeams: true,
            includeProcess: false,
          }),
        /cancelled/i,
      );
    });

    void it('Issue 6: normalizeRepoPathKey collapses repeated slashes and strips dot segments so colliding commit paths stage once', () => {
      assert.strictEqual(normalizeRepoPathKey('src//a.ts'), 'src/a.ts');
      assert.strictEqual(normalizeRepoPathKey('./src/a.ts'), 'src/a.ts');
      assert.strictEqual(normalizeRepoPathKey('src/./a.ts'), 'src/a.ts');
      assert.strictEqual(normalizeRepoPathKey('.\\src\\\\.\\a.ts'), 'src/a.ts');

      const headFiles = new Map([
        ['src/a.ts', { content: 'const v = 1;\n', exists: true }],
      ]);
      const changes = [
        { path: 'src/a.ts', search: 'v = 1', replace: 'v = 2' },
        { path: 'src//a.ts', search: 'v = 2', replace: 'v = 3' },
        { path: './src/./a.ts', search: 'v = 3', replace: 'v = 4' },
      ];

      const plan = planCommitHeadFetches(changes);
      assert.strictEqual(plan.requiredHeadFetches.length, 1);
      assert.strictEqual(plan.requiredHeadFetches[0]?.key, 'src/a.ts');

      const staged = stageCommitChanges(changes, headFiles);
      assert.strictEqual(staged.length, 1);
      assert.deepStrictEqual(staged[0], {
        kind: 'edit',
        path: 'src/a.ts',
        content: 'const v = 4;\n',
      });
    });

    void it('Issue 7: draining /readyz and stateless capacity 503 responses include Connection: close', async () => {
      const anonDraining = evaluateHealthEndpointResponse('readyz', 'GET', {
        anonymous: true,
        version: '1.0.0',
        mode: 'stateful',
        activeSessions: 2,
        draining: true,
      });
      assert.strictEqual(anonDraining.status, 503);
      assert.deepStrictEqual(anonDraining.headers, { Connection: 'close' });

      const fullDraining = evaluateHealthEndpointResponse('readyz', 'GET', {
        anonymous: false,
        version: '1.0.0',
        mode: 'stateless',
        activeSessions: 0,
        draining: true,
      });
      assert.strictEqual(fullDraining.status, 503);
      assert.deepStrictEqual(fullDraining.headers, { Connection: 'close' });

      let startedFirstResolve: (() => void) | undefined;
      const startedFirst = new Promise<void>((resolve) => {
        startedFirstResolve = resolve;
      });
      let releaseFirst: (() => void) | undefined;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });

      const started = await startStreamableHttpServer({
        host: '127.0.0.1',
        port: 0,
        mode: 'stateless',
        maxConcurrentStatelessRequests: 1,
        enableJsonResponse: true,
        version: '0.0.0-test',
        createServer: async () => {
          startedFirstResolve?.();
          await firstGate;
          return {
            server: createAzureDevOpsServerFromModules(createBaseConfig(), [
              eventsFeature,
            ]),
          };
        },
      });

      try {
        const initBody = JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'stateless-cap', version: '1.0.0' },
          },
        });
        const headers = {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        };

        const firstPromise = fetch(started.url, {
          method: 'POST',
          headers,
          body: initBody,
        });
        await startedFirst;

        const secondRes = await fetch(started.url, {
          method: 'POST',
          headers,
          body: initBody,
        });
        assert.strictEqual(secondRes.status, 503);
        assert.strictEqual(
          secondRes.headers.get('connection')?.toLowerCase(),
          'close',
        );
        await secondRes.text();

        releaseFirst?.();
        const firstRes = await firstPromise;
        await firstRes.text();
      } finally {
        releaseFirst?.();
        await started.close();
      }
    });
  });

  void describe('Iter-3 Category 3 regressions (Issues 1-3)', () => {
    void it('Issue 1: list_work_items_for_artifact MCP handler forwards ctx.signal and propagates abort into fetchWorkItemBatches', async () => {
      const tool = workItemsFeature.tools.find(
        (t) => t.name === 'list_work_items_for_artifact',
      );
      assert.ok(tool, 'list_work_items_for_artifact tool must be registered');

      const abortedController = new AbortController();
      abortedController.abort(new Error('client cancelled'));
      const getGitApi = mock.fn(() => Promise.resolve({}));
      const getWorkItemTrackingApi = mock.fn(() => Promise.resolve({}));
      const abortedWebApi = {
        getGitApi,
        getWorkItemTrackingApi,
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          tool.execute(
            createToolContext({
              webApi: abortedWebApi,
              signal: abortedController.signal,
            }),
            {
              artifactUris: ['vstfs:///Git/Commit/p%2Fr%2Fabc'],
            },
          ),
        /cancelled/i,
      );
      assert.strictEqual(getGitApi.mock.callCount(), 0);
      assert.strictEqual(getWorkItemTrackingApi.mock.callCount(), 0);

      const midFlightController = new AbortController();
      const ids = Array.from({ length: 205 }, (_, i) => i + 1);
      let batchCalls = 0;
      const midFlightWebApi = {
        getWorkItemTrackingApi: () =>
          Promise.resolve({
            queryWorkItemsForArtifactUris: () =>
              Promise.resolve({
                artifactUrisQueryResult: {
                  'vstfs:///Git/Commit/p%2Fr%2Fabc': ids.map((id) => ({ id })),
                },
              }),
            getWorkItemsBatch: async (req: { ids: number[] }) => {
              batchCalls += 1;
              if (batchCalls === 1) {
                midFlightController.abort(new Error('abort after batch 1'));
              }
              await Promise.resolve();
              return req.ids.map((id) => ({ id, fields: {} }));
            },
          }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          tool.execute(
            createToolContext({
              webApi: midFlightWebApi,
              signal: midFlightController.signal,
            }),
            {
              artifactUris: ['vstfs:///Git/Commit/p%2Fr%2Fabc'],
              includeWorkItemDetails: true,
            },
          ),
        /cancelled/i,
      );
      assert.ok(batchCalls >= 1);
    });

    void it('Issue 1: create_commit MCP handler forwards ctx.signal before any Git API call', async () => {
      const tool = repositoriesFeature.tools.find(
        (t) => t.name === 'create_commit',
      );
      assert.ok(tool, 'create_commit tool must be registered');

      const controller = new AbortController();
      controller.abort(new Error('client cancelled create_commit'));
      const getGitApi = mock.fn(() => Promise.resolve({}));
      const webApi = { getGitApi } as unknown as WebApi;

      await assert.rejects(
        () =>
          tool.execute(
            createToolContext({ webApi, signal: controller.signal }),
            {
              repositoryId: 'repo-1',
              branchName: 'main',
              commitMessage: 'test commit',
              changes: [{ path: 'src/a.ts', search: 'old', replace: 'new' }],
            },
          ),
        /cancelled/i,
      );
      assert.strictEqual(getGitApi.mock.callCount(), 0);
    });

    void it('Issue 2: search_code destroys aborted content streams and checks abort after mapWithConcurrency', async () => {
      clearSearchApiVersionCache();
      const fetchMock = mock.method(globalThis, 'fetch', () =>
        Promise.reject(new Error('offline unit test')),
      );
      try {
        // 2a: stream returned after mid-flight abort is destroyed before rejecting
        const abortOnResolve = new AbortController();
        const streamToDestroy = Readable.from(['hello world']);
        const destroySpy = mock.method(streamToDestroy, 'destroy');

        const webApiDestroy = {
          serverUrl: 'https://dev.azure.com/contoso',
          getGitApi: () =>
            Promise.resolve({
              getItemContent: async () => {
                abortOnResolve.abort(
                  new Error('aborted during getItemContent'),
                );
                await Promise.resolve();
                return streamToDestroy;
              },
            }),
        } as unknown as WebApi;

        const ctxDestroy = createToolContext({
          webApi: webApiDestroy,
          signal: abortOnResolve.signal,
          requestAzureDevOps: <T = unknown>() =>
            Promise.resolve({
              status: 200,
              headers: {},
              data: {
                count: 1,
                results: [
                  {
                    fileName: 'a.ts',
                    path: '/src/a.ts',
                    project: { name: 'proj', id: 'p1' },
                    repository: { name: 'repo', id: 'r1', type: 'git' },
                    versions: [{ branchName: 'main', changeId: 'c1' }],
                    matches: {},
                  },
                ],
                facets: {},
                infoCode: 0,
              } as T,
            }),
        });

        await assert.rejects(
          () =>
            searchCode(ctxDestroy, {
              searchText: 'hello',
              projectId: 'proj',
              includeContent: true,
            }),
          /cancelled/i,
        );
        assert.strictEqual(
          destroySpy.mock.callCount(),
          1,
          'search_code must destroy contentStream when aborted after getItemContent resolves',
        );

        // 2b: abort firing while readHttpStreamToString drains the final item still rejects
        const abortWhileReading = new AbortController();
        const streamAbortingMidRead = new Readable({
          read() {
            this.push('chunk-1');
            abortWhileReading.abort(
              new Error('aborted while draining final stream'),
            );
            this.push(null);
          },
        });

        const webApiPostLoop = {
          serverUrl: 'https://dev.azure.com/contoso',
          getGitApi: () =>
            Promise.resolve({
              getItemContent: () => Promise.resolve(streamAbortingMidRead),
            }),
        } as unknown as WebApi;

        const ctxPostLoop = createToolContext({
          webApi: webApiPostLoop,
          signal: abortWhileReading.signal,
          requestAzureDevOps: <T = unknown>() =>
            Promise.resolve({
              status: 200,
              headers: {},
              data: {
                count: 1,
                results: [
                  {
                    fileName: 'b.ts',
                    path: '/src/b.ts',
                    project: { name: 'proj', id: 'p1' },
                    repository: { name: 'repo', id: 'r1', type: 'git' },
                    versions: [{ branchName: 'main', changeId: 'c2' }],
                    matches: {},
                  },
                ],
                facets: {},
                infoCode: 0,
              } as T,
            }),
        });

        await assert.rejects(
          () =>
            searchCode(ctxPostLoop, {
              searchText: 'chunk',
              projectId: 'proj',
              includeContent: true,
            }),
          /cancelled/i,
        );
      } finally {
        fetchMock.mock.restore();
        clearSearchApiVersionCache();
      }
    });

    void it('Issue 2: create_commit destroys aborted head-file stream before throwing and skips createPush', async () => {
      const controller = new AbortController();
      const headStream = Readable.from(['const x = 1;\n']);
      const destroySpy = mock.method(headStream, 'destroy');
      const createPush = mock.fn(() => Promise.resolve({}));

      const connection = {
        getGitApi: () =>
          Promise.resolve({
            getBranch: () =>
              Promise.resolve({ commit: { commitId: 'base-sha' } }),
            getItemContent: async () => {
              controller.abort(new Error('aborted during head fetch'));
              await Promise.resolve();
              return headStream;
            },
            createPush,
          }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          createCommit(
            connection,
            {
              projectId: 'proj',
              repositoryId: 'repo-1',
              branchName: 'main',
              commitMessage: 'edit a.ts',
              changes: [
                { path: 'src/a.ts', search: 'x = 1', replace: 'x = 2' },
              ],
            },
            { signal: controller.signal },
          ),
        /cancelled/i,
      );

      assert.strictEqual(
        destroySpy.mock.callCount(),
        1,
        'create_commit must destroy headStream when aborted after getItemContent resolves',
      );
      assert.strictEqual(createPush.mock.callCount(), 0);
    });

    void it('Issue 3: list_commits MCP handler forwards ctx.signal and stops before blob diffing on abort', async () => {
      const tool = repositoriesFeature.tools.find(
        (t) => t.name === 'list_commits',
      );
      assert.ok(tool, 'list_commits tool must be registered');

      // Already-aborted signal prevents getCommits
      const preAborted = new AbortController();
      preAborted.abort(new Error('cancelled before list_commits'));
      const getCommitsPre = mock.fn(() => Promise.resolve([]));
      const preWebApi = {
        getGitApi: () => Promise.resolve({ getCommits: getCommitsPre }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          tool.execute(
            createToolContext({ webApi: preWebApi, signal: preAborted.signal }),
            {
              repositoryId: 'repo-1',
              branchName: 'main',
            },
          ),
        /cancelled/i,
      );
      assert.strictEqual(getCommitsPre.mock.callCount(), 0);

      // Mid-flight abort during getChanges skips buildBatchGitChangesDiffs (getBlobContent)
      const midAborted = new AbortController();
      const getBlobContent = mock.fn(() =>
        Promise.resolve(Readable.from(['blob'])),
      );
      const midWebApi = {
        getGitApi: () =>
          Promise.resolve({
            getCommits: () =>
              Promise.resolve([{ commitId: 'c1' }, { commitId: 'c2' }]),
            getChanges: async (commitId: string) => {
              if (commitId === 'c1') {
                midAborted.abort(new Error('aborted during getChanges'));
              }
              await Promise.resolve();
              return {
                changes: [{ item: { path: '/a.ts', objectId: 'oid-1' } }],
              };
            },
            getBlobContent,
          }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          tool.execute(
            createToolContext({ webApi: midWebApi, signal: midAborted.signal }),
            {
              repositoryId: 'repo-1',
              branchName: 'main',
            },
          ),
        /cancelled/i,
      );
      assert.strictEqual(getBlobContent.mock.callCount(), 0);
    });

    void it('Issue 3: get_build_test_results MCP handler forwards ctx.signal and stops before subsequent waves on abort', async () => {
      const tool = pipelinesFeature.tools.find(
        (t) => t.name === 'get_build_test_results',
      );
      assert.ok(tool, 'get_build_test_results tool must be registered');

      // Already-aborted signal prevents getTestRuns
      const preAborted = new AbortController();
      preAborted.abort(new Error('cancelled before get_build_test_results'));
      const getTestRunsPre = mock.fn(() => Promise.resolve([]));
      const preWebApi = {
        getTestApi: () => Promise.resolve({ getTestRuns: getTestRunsPre }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          tool.execute(
            createToolContext({ webApi: preWebApi, signal: preAborted.signal }),
            {
              runId: 123,
            },
          ),
        /cancelled/i,
      );
      assert.strictEqual(getTestRunsPre.mock.callCount(), 0);

      // Mid-flight abort during wave 1 stops before wave 2 (runs 6..8)
      const midAborted = new AbortController();
      const fetchedRunIds: number[] = [];
      const eightRuns = Array.from({ length: 8 }, (_, idx) => ({
        id: idx + 1,
        name: `Run ${idx + 1}`,
        totalTests: 2,
        passedTests: 1,
        unanalyzedTests: 1,
      }));
      const midWebApi = {
        getTestApi: () =>
          Promise.resolve({
            getTestRuns: () => Promise.resolve(eightRuns),
            getTestResults: async (_projectId: string, runId: number) => {
              fetchedRunIds.push(runId);
              if (runId === 1) {
                midAborted.abort(new Error('aborted during wave 1'));
              }
              await Promise.resolve();
              return [];
            },
          }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          tool.execute(
            createToolContext({ webApi: midWebApi, signal: midAborted.signal }),
            {
              runId: 123,
            },
          ),
        /cancelled/i,
      );
      assert.ok(
        fetchedRunIds.every((id) => id <= 5),
        `expected abort in wave 1 to prevent wave 2 fetches, got runIds=${fetchedRunIds.join(',')}`,
      );
    });

    void it('Iter 4 Issue 2: list_commits propagates AbortSignal into buildBatchGitChangesDiffs and destroys aborted blob streams', async () => {
      const tool = repositoriesFeature.tools.find(
        (t) => t.name === 'list_commits',
      );
      assert.ok(tool, 'list_commits tool must be registered');

      const controller = new AbortController();
      let blobCalls = 0;
      let destroyedStreams = 0;

      const makeTrackedStream = (content: string) => {
        const s = Readable.from([content]);
        const origDestroy = s.destroy.bind(s);
        s.destroy = (err?: Error) => {
          destroyedStreams += 1;
          return origDestroy(err);
        };
        return s;
      };

      const manyChanges = Array.from({ length: 12 }, (_, idx) => ({
        item: {
          path: `/src/file-${idx}.ts`,
          objectId: `oid-new-${idx}`,
          originalObjectId: `oid-old-${idx}`,
        },
      }));

      const webApi = {
        getGitApi: () =>
          Promise.resolve({
            getCommits: () => Promise.resolve([{ commitId: 'c1' }]),
            getChanges: () => Promise.resolve({ changes: manyChanges }),
            getBlobContent: async (_repoId: string, oid: string) => {
              blobCalls += 1;
              if (blobCalls === 1) {
                controller.abort(new Error('aborted during blob diff'));
              }
              await Promise.resolve();
              return makeTrackedStream(`content-${oid}`);
            },
          }),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          tool.execute(
            createToolContext({ webApi, signal: controller.signal }),
            {
              repositoryId: 'r1',
              branchName: 'main',
            },
          ),
        /cancelled/i,
      );
      assert.ok(
        blobCalls < manyChanges.length * 2,
        `expected mid-diff abort to stop remaining blob fetches, saw ${blobCalls}/${manyChanges.length * 2}`,
      );
      assert.ok(
        destroyedStreams >= 1,
        `expected aborted blob stream to be destroyed, saw ${destroyedStreams}`,
      );
    });
  });
});
