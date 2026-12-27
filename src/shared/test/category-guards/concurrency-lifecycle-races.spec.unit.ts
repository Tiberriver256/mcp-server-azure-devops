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
import { projectsFeature } from '../../../features/projects/feature-module.ts';
import { managePullRequestReviewers } from '../../../features/pull-requests/manage-pull-request-reviewers/feature.ts';
import { updateWorkItemsBatch } from '../../../features/work-items/update-work-items-batch/feature.ts';
import { createAzureDevOpsServerFromModules } from '../../../server-core.ts';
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
        assert.strictEqual(diffs[c].length, 5);
        for (let e = 0; e < 5; e += 1) {
          assert.strictEqual(diffs[c][e].path, `/src/commit-${c}/file-${e}.ts`);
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
        assert.deepStrictEqual(cleanupSessionSpy.mock.calls[0].arguments, [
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
});
