import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { createAzureDevOpsServer } from '../server.ts';
import { AuthenticationMethod } from '../shared/auth/index.ts';
import type {
  AuthProvider,
  EntraRequestAuthResult,
} from '../shared/auth/index.ts';
import { EventEngine } from '../shared/events/index.ts';
import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '../shared/http/http-client.ts';
import type { CreateSessionOptions } from '../shared/session/azure-devops-session.ts';
import type { AzureDevOpsConfig } from '../shared/types/index.ts';
import {
  BoundedLruTtlCache,
  HttpCredentialCacheStore,
  normalizeWebApiCacheUrl,
} from './http-credential-cache.ts';
import { createHttpServerFactory } from './http-server-factory.ts';
import { startStreamableHttpServer } from './http.ts';

function fakeEntraProvider(label: string): AuthProvider {
  return {
    method: AuthenticationMethod.EntraObo,
    getAuthorizationHeader: () => Promise.resolve(`Bearer ${label}`),
    getBearerToken: () => Promise.resolve(label),
    createRequestHandler: () => Promise.reject(new Error('unused')),
  };
}

interface MockWitCounters {
  resourceAreasCalls: number;
  workItemTypesCalls: number;
  fieldsCalls: number;
  getWorkItemCalls: number;
}

function createMockWebApi(
  counters: MockWitCounters,
  label: string,
): {
  webApi: WebApi;
  simulateCreateAuthClient: () => Promise<WebApi>;
} {
  const witApi = {
    getWorkItemTypes: () => {
      counters.workItemTypesCalls += 1;
      return Promise.resolve([
        {
          name: 'Task',
          fields: [
            {
              referenceName: 'System.Title',
              name: 'Title',
            },
            {
              referenceName: `Custom.${label}Field`,
              name: `${label} Field`,
            },
          ],
        },
      ]);
    },
    getFields: () => {
      counters.fieldsCalls += 1;
      return Promise.resolve([
        {
          referenceName: `Custom.${label}Field`,
          name: `${label} Field`,
          type: 'string',
        },
      ]);
    },
    getWorkItem: (id: number) => {
      counters.getWorkItemCalls += 1;
      return Promise.resolve({
        id,
        fields: {
          'System.Title': `Work item ${id} for ${label}`,
          'System.WorkItemType': 'Task',
          'System.TeamProject': 'ProjA',
        },
      });
    },
  };

  const locationsApi = {
    getResourceAreas: () => {
      counters.resourceAreasCalls += 1;
      return Promise.resolve([]);
    },
  };

  const webApi = {
    serverUrl: 'https://dev.azure.com/contoso',
    getLocationsApi: () => Promise.resolve(locationsApi),
    getWorkItemTrackingApi: () => Promise.resolve(witApi),
  } as unknown as WebApi;

  const simulateCreateAuthClient = async (): Promise<WebApi> => {
    const loc = await webApi.getLocationsApi();
    await loc.getResourceAreas();
    return webApi;
  };

  return { webApi, simulateCreateAuthClient };
}

async function postStatelessRpc(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

void describe('BoundedLruTtlCache', () => {
  void it('enforces maxEntries via LRU eviction and promotes accessed entries', () => {
    let nowMs = 1_000;
    const cache = new BoundedLruTtlCache<string>({
      maxEntries: 2,
      defaultTtlMs: 60_000,
      now: () => nowMs,
    });

    cache.set('a', '1');
    cache.set('b', '2');
    // Touch 'a' so 'b' becomes LRU
    assert.equal(cache.get('a'), '1');
    cache.set('c', '3');

    assert.equal(cache.size, 2);
    assert.equal(cache.get('a'), '1');
    assert.equal(cache.get('b'), undefined);
    assert.equal(cache.get('c'), '3');

    // TTL expiration
    nowMs += 60_000;
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.get('c'), undefined);
    assert.equal(cache.size, 0);
  });

  void it('respects explicit expiresAt cap and does not store already-expired entries', () => {
    let nowMs = 10_000;
    const cache = new BoundedLruTtlCache<string>({
      maxEntries: 10,
      defaultTtlMs: 60_000,
      now: () => nowMs,
    });

    cache.set('short', 'val', { expiresAt: 15_000 });
    cache.set('already-expired', 'nope', { expiresAt: 9_999 });

    assert.equal(cache.get('already-expired'), undefined);
    assert.equal(cache.get('short'), 'val');

    nowMs = 15_000;
    assert.equal(cache.get('short'), undefined);
  });
});

void describe('HttpCredentialCacheStore partitioning and hygiene', () => {
  void it('never embeds raw PATs or raw Entra tokens in partition keys', () => {
    const store = new HttpCredentialCacheStore();
    const rawPat = 'super-secret-pat-value-12345';
    const rawBearer = 'eyJhbGciOiJSUzI1NiJ9.secret-payload.signature';

    const patKey = store.buildPartitionKey({ personalAccessToken: rawPat });
    assert.equal(patKey.includes(rawPat), false);
    assert.match(patKey, /^pat:[0-9a-f]{64}$/);

    const entraKey = store.buildPartitionKey({
      authProvider: fakeEntraProvider(rawBearer),
      user: { oid: 'oid-1', tid: 'tid-1' },
    });
    assert.equal(entraKey.includes(rawBearer), false);
    assert.match(entraKey, /^entra-obo:tid-1:oid-1:\d+$/);

    const defaultKey = store.buildPartitionKey({});
    assert.equal(defaultKey, 'default');
  });
});

void describe('createHttpServerFactory credential-scoped shared caches', () => {
  void it('reuses WebApi across consecutive stateless entra-obo tool calls (getResourceAreas called once)', async (t) => {
    const counters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const { simulateCreateAuthClient } = createMockWebApi(counters, 'Alice');
    const aliceProvider = fakeEntraProvider('ado-token-alice');
    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.EntraObo,
        defaultProject: 'ProjA',
        toolsets: ['work-items'],
      },
      {
        allowPerRequestPat: false,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) =>
        createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: () => simulateCreateAuthClient(),
        }),
    );

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      authenticateRequest: (): Promise<EntraRequestAuthResult> =>
        Promise.resolve({
          ok: true,
          user: { oid: 'oid-alice', tid: 'tid-1' },
          authProvider: aliceProvider,
          tokenExpiresAt: Date.now() + 60_000,
        }),
      createServer: factory,
    });
    t.after(() => started.close());

    for (let i = 1; i <= 3; i += 1) {
      const { status, json } = await postStatelessRpc(started.url, {
        jsonrpc: '2.0',
        id: i,
        method: 'tools/call',
        params: { name: 'get_work_item', arguments: { workItemId: i } },
      });
      assert.equal(status, 200);
      assert.equal(json.error, undefined);
    }

    assert.equal(
      counters.resourceAreasCalls,
      1,
      'consecutive stateless tool calls with same credentials must invoke getResourceAreas() only once',
    );
    assert.equal(counters.getWorkItemCalls, 3);
    assert.equal(factory.getCacheStats().webApiEntries, 1);
  });

  void it('reuses dynamic work item schemas across consecutive stateless tools/list calls (getWorkItemTypes and getFields called once)', async (t) => {
    const counters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const { simulateCreateAuthClient } = createMockWebApi(counters, 'Default');
    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'server-pat',
        defaultProject: 'ProjA',
        toolsets: ['work-items'],
      },
      {
        allowPerRequestPat: false,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) =>
        createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: () => simulateCreateAuthClient(),
        }),
    );

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      createServer: factory,
    });
    t.after(() => started.close());

    for (let i = 1; i <= 3; i += 1) {
      const { status, json } = await postStatelessRpc(started.url, {
        jsonrpc: '2.0',
        id: i,
        method: 'tools/list',
        params: {},
      });
      assert.equal(status, 200);
      const result = json.result as { tools: Array<{ name: string }> };
      assert.ok(result.tools.some((tool) => tool.name === 'get_work_item'));
    }

    assert.equal(counters.resourceAreasCalls, 1);
    assert.equal(
      counters.workItemTypesCalls,
      1,
      'consecutive stateless tools/list requests must invoke getWorkItemTypes() only once within TTL',
    );
    assert.equal(
      counters.fieldsCalls,
      1,
      'consecutive stateless tools/list requests must invoke getFields() only once within TTL',
    );
  });

  void it('allocates zero EventEngine instances for stateless entra-obo requests', async () => {
    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    let seenEventEngines = 0;

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.EntraObo,
      },
      {
        allowPerRequestPat: false,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg: AzureDevOpsConfig, deps?: CreateSessionOptions) => {
        if (deps?.eventEngine) {
          seenEventEngines += 1;
        }
        return createAzureDevOpsServer(cfg, deps);
      },
    );

    const provider = fakeEntraProvider('ado-token-alice');
    for (let i = 0; i < 3; i += 1) {
      const created = factory({
        disabledTools: [],
        supportsTasks: false,
        authProvider: provider,
        user: { oid: 'oid-alice', tid: 'tid-1' },
      });
      await created.server.close();
      await created.cleanup?.();
    }

    assert.equal(
      seenEventEngines,
      0,
      'entra-obo requests must not pass or allocate an EventEngine',
    );
    sharedEventEngine.close();
  });

  void it('isolates WebApi and dynamic schema caches across different entra-obo oid and tid callers', async (t) => {
    const aliceCounters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const bobCounters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const carolCounters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };

    const aliceProvider = fakeEntraProvider('alice-token');
    const bobProvider = fakeEntraProvider('bob-token');
    const carolProvider = fakeEntraProvider('carol-token');

    const providerToMock = new Map<AuthProvider, () => Promise<WebApi>>([
      [
        aliceProvider,
        createMockWebApi(aliceCounters, 'Alice').simulateCreateAuthClient,
      ],
      [
        bobProvider,
        createMockWebApi(bobCounters, 'Bob').simulateCreateAuthClient,
      ],
      [
        carolProvider,
        createMockWebApi(carolCounters, 'Carol').simulateCreateAuthClient,
      ],
    ]);

    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.EntraObo,
        defaultProject: 'ProjA',
        toolsets: ['work-items'],
      },
      {
        allowPerRequestPat: false,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) =>
        createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: (_url, provider) => {
            const fn = providerToMock.get(provider);
            if (!fn) {
              throw new Error('Unexpected provider');
            }
            return fn();
          },
        }),
    );

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      authenticateRequest: (req): Promise<EntraRequestAuthResult> => {
        const auth = req.headers.authorization;
        if (auth === 'Bearer alice') {
          return Promise.resolve({
            ok: true,
            user: { oid: 'oid-1', tid: 'tid-A' },
            authProvider: aliceProvider,
            tokenExpiresAt: Date.now() + 60_000,
          });
        }
        if (auth === 'Bearer bob') {
          // Different oid, same tid
          return Promise.resolve({
            ok: true,
            user: { oid: 'oid-2', tid: 'tid-A' },
            authProvider: bobProvider,
            tokenExpiresAt: Date.now() + 60_000,
          });
        }
        if (auth === 'Bearer carol') {
          // Same oid as alice, different tid
          return Promise.resolve({
            ok: true,
            user: { oid: 'oid-1', tid: 'tid-B' },
            authProvider: carolProvider,
            tokenExpiresAt: Date.now() + 60_000,
          });
        }
        return Promise.resolve({
          ok: false,
          status: 401,
          reason: 'Unauthorized',
          countsAsAuthFailure: true,
        });
      },
      createServer: factory,
    });
    t.after(() => started.close());

    // Fire concurrent tools/list and tools/call for all three callers twice
    const callers = ['alice', 'bob', 'carol'] as const;
    await Promise.all(
      callers.map(async (name) => {
        const list1 = await postStatelessRpc(
          started.url,
          { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
          { Authorization: `Bearer ${name}` },
        );
        assert.equal(list1.status, 200);
        const list2 = await postStatelessRpc(
          started.url,
          { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
          { Authorization: `Bearer ${name}` },
        );
        assert.equal(list2.status, 200);

        const call1 = await postStatelessRpc(
          started.url,
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'get_work_item', arguments: { workItemId: 42 } },
          },
          { Authorization: `Bearer ${name}` },
        );
        assert.equal(call1.status, 200);
        const text = JSON.stringify(call1.json);
        const expectedLabel = name[0].toUpperCase() + name.slice(1);
        assert.match(text, new RegExp(`Work item 42 for ${expectedLabel}`));
      }),
    );

    // Each caller must have hydrated its own isolated WebApi and schema exactly once
    for (const [name, c] of [
      ['alice', aliceCounters],
      ['bob', bobCounters],
      ['carol', carolCounters],
    ] as const) {
      assert.equal(
        c.resourceAreasCalls,
        1,
        `${name} must have isolated WebApi`,
      );
      assert.equal(
        c.workItemTypesCalls,
        1,
        `${name} must have isolated schema`,
      );
      assert.equal(c.fieldsCalls, 1, `${name} must have isolated fields`);
    }
    assert.equal(factory.getCacheStats().webApiEntries, 3);
  });

  void it('isolates WebApi and dynamic schema caches across different X-Azure-DevOps-PAT headers', async (t) => {
    const pat1Counters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const pat2Counters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const pat1Factory = createMockWebApi(
      pat1Counters,
      'PatOne',
    ).simulateCreateAuthClient;
    const pat2Factory = createMockWebApi(
      pat2Counters,
      'PatTwo',
    ).simulateCreateAuthClient;

    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        defaultProject: 'ProjA',
        toolsets: ['work-items'],
      },
      {
        allowPerRequestPat: true,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) =>
        createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: () =>
            cfg.personalAccessToken === 'pat-alpha'
              ? pat1Factory()
              : pat2Factory(),
        }),
    );

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      allowPerRequestPat: true,
      requirePerRequestPat: true,
      version: '1.0.0',
      createServer: factory,
    });
    t.after(() => started.close());

    for (const pat of ['pat-alpha', 'pat-beta', 'pat-alpha', 'pat-beta']) {
      const listRes = await postStatelessRpc(
        started.url,
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        { 'X-Azure-DevOps-PAT': pat },
      );
      assert.equal(listRes.status, 200);

      const callRes = await postStatelessRpc(
        started.url,
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_work_item', arguments: { workItemId: 7 } },
        },
        { 'X-Azure-DevOps-PAT': pat },
      );
      assert.equal(callRes.status, 200);
      const expected = pat === 'pat-alpha' ? 'PatOne' : 'PatTwo';
      assert.match(JSON.stringify(callRes.json), new RegExp(expected));
    }

    assert.equal(pat1Counters.resourceAreasCalls, 1);
    assert.equal(pat2Counters.resourceAreasCalls, 1);
    assert.equal(pat1Counters.workItemTypesCalls, 1);
    assert.equal(pat2Counters.workItemTypesCalls, 1);
  });

  void it('does not reuse a cached WebApi after entra-obo token rotation (new authProvider instance)', async (t) => {
    const provider1 = fakeEntraProvider('assertion-v1');
    const provider2 = fakeEntraProvider('assertion-v2');
    const createdForProviders: AuthProvider[] = [];
    const counters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const { simulateCreateAuthClient } = createMockWebApi(counters, 'Rotated');

    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    let activeProvider = provider1;

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.EntraObo,
        defaultProject: 'ProjA',
        toolsets: ['work-items'],
      },
      {
        allowPerRequestPat: false,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) =>
        createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: (_url, provider) => {
            createdForProviders.push(provider);
            return simulateCreateAuthClient();
          },
        }),
    );

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      authenticateRequest: (): Promise<EntraRequestAuthResult> =>
        Promise.resolve({
          ok: true,
          user: { oid: 'oid-same-user', tid: 'tid-same-tenant' },
          authProvider: activeProvider,
          tokenExpiresAt: Date.now() + 60_000,
        }),
      createServer: factory,
    });
    t.after(() => started.close());

    // Request 1 & 2 with provider1 -> hits cache on request 2
    await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_work_item', arguments: { workItemId: 1 } },
    });
    await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'get_work_item', arguments: { workItemId: 2 } },
    });
    assert.equal(createdForProviders.length, 1);
    assert.equal(createdForProviders[0], provider1);

    // Token rotates -> authenticator returns a new AuthProvider instance for same tid/oid
    activeProvider = provider2;
    await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_work_item', arguments: { workItemId: 3 } },
    });
    assert.equal(
      createdForProviders.length,
      2,
      'token rotation must create a fresh WebApi bound to the new authProvider',
    );
    assert.equal(createdForProviders[1], provider2);
  });

  void it('expires entra-obo cache entries at or before tokenExpiresAt', async (t) => {
    let nowMs = 100_000;
    const provider = fakeEntraProvider('short-lived');
    const counters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const { simulateCreateAuthClient } = createMockWebApi(counters, 'Exp');
    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.EntraObo,
        defaultProject: 'ProjA',
        toolsets: ['work-items'],
      },
      {
        allowPerRequestPat: false,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) =>
        createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: () => simulateCreateAuthClient(),
        }),
      {
        webApiTtlMs: 600_000,
        metadataTtlMs: 600_000,
        now: () => nowMs,
      },
    );

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      authenticateRequest: (): Promise<EntraRequestAuthResult> =>
        Promise.resolve({
          ok: true,
          user: { oid: 'oid-exp', tid: 'tid-exp' },
          authProvider: provider,
          tokenExpiresAt: 105_000,
        }),
      createServer: factory,
    });
    t.after(() => started.close());

    await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_work_item', arguments: { workItemId: 1 } },
    });
    assert.equal(counters.resourceAreasCalls, 1);

    // Still before tokenExpiresAt -> cache hit
    nowMs = 104_999;
    await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'get_work_item', arguments: { workItemId: 2 } },
    });
    assert.equal(counters.resourceAreasCalls, 1);

    // At tokenExpiresAt -> must be expired and re-fetched
    nowMs = 105_000;
    await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_work_item', arguments: { workItemId: 3 } },
    });
    assert.equal(counters.resourceAreasCalls, 2);
  });

  void it('evicts failed WebApi promises immediately on rejection so subsequent requests recover', async (t) => {
    let attempts = 0;
    const counters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const { simulateCreateAuthClient } = createMockWebApi(counters, 'Recover');
    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-recover',
        defaultProject: 'ProjA',
        toolsets: ['work-items'],
      },
      {
        allowPerRequestPat: false,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) =>
        createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: () => {
            attempts += 1;
            if (attempts === 1) {
              return Promise.reject(new Error('transient network failure'));
            }
            return simulateCreateAuthClient();
          },
        }),
    );

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      createServer: factory,
    });
    t.after(() => started.close());

    // First request fails -> rejected promise must be evicted
    const res1 = await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_work_item', arguments: { workItemId: 1 } },
    });
    assert.equal(res1.status, 200);
    assert.equal(factory.getCacheStats().webApiEntries, 0);

    // Second request succeeds and populates cache
    const res2 = await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'get_work_item', arguments: { workItemId: 2 } },
    });
    assert.equal(res2.status, 200);
    assert.match(JSON.stringify(res2.json), /Work item 2 for Recover/);
    assert.equal(attempts, 2);
    assert.equal(factory.getCacheStats().webApiEntries, 1);
  });

  void it('caps memory via LRU eviction and clears all cached entries on HTTP server shutdown', async (t) => {
    const counters: MockWitCounters = {
      resourceAreasCalls: 0,
      workItemTypesCalls: 0,
      fieldsCalls: 0,
      getWorkItemCalls: 0,
    };
    const { simulateCreateAuthClient } = createMockWebApi(counters, 'Cap');
    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        defaultProject: 'ProjA',
        toolsets: ['work-items'],
      },
      {
        allowPerRequestPat: true,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) =>
        createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: () => simulateCreateAuthClient(),
        }),
      { maxEntries: 2 },
    );

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      allowPerRequestPat: true,
      requirePerRequestPat: true,
      version: '1.0.0',
      createServer: factory,
    });

    for (const pat of ['pat-1', 'pat-2', 'pat-3']) {
      const res = await postStatelessRpc(
        started.url,
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        { 'X-Azure-DevOps-PAT': pat },
      );
      assert.equal(res.status, 200);
    }

    const statsBeforeClose = factory.getCacheStats();
    assert.equal(
      statsBeforeClose.webApiEntries,
      2,
      'WebApi cache must be capped at maxEntries=2',
    );
    assert.ok(
      statsBeforeClose.metadataEntries <= 2,
      'metadata cache must be capped at maxEntries=2',
    );
    assert.ok(statsBeforeClose.metadataEntries > 0);

    await started.close();

    const statsAfterClose = factory.getCacheStats();
    assert.deepEqual(
      statsAfterClose,
      { webApiEntries: 0, metadataEntries: 0 },
      'HTTP server graceful shutdown must clear all factory caches',
    );
  });

  void it('shares a single AuthProvider across default stateless requests and skips it for per-request PATs', (t) => {
    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    let createProviderCalls = 0;
    const seenProviders: Array<AuthProvider | undefined> = [];

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.AzureIdentity,
        toolsets: ['core'],
      },
      {
        allowPerRequestPat: true,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (_cfg, deps) => {
        seenProviders.push(deps?.authProvider);
        return {} as ReturnType<typeof createAzureDevOpsServer>;
      },
      {
        createAuthProvider: () => {
          createProviderCalls += 1;
          return {
            method: AuthenticationMethod.AzureIdentity,
            getAuthorizationHeader: () =>
              Promise.resolve(`Bearer shared-${createProviderCalls}`),
            getBearerToken: () =>
              Promise.resolve(`shared-${createProviderCalls}`),
            createRequestHandler: () => Promise.reject(new Error('unused')),
          };
        },
      },
    );

    factory({ disabledTools: [], supportsTasks: false });
    factory({ disabledTools: [], supportsTasks: false });
    factory({
      personalAccessToken: 'per-request-pat',
      disabledTools: [],
      supportsTasks: false,
    });

    assert.equal(createProviderCalls, 1);
    assert.ok(seenProviders[0]);
    assert.strictEqual(seenProviders[0], seenProviders[1]);
    assert.strictEqual(seenProviders[2], undefined);

    // Clearing caches also resets the shared AuthProvider.
    factory.clearCaches();
    factory({ disabledTools: [], supportsTasks: false });
    assert.equal(createProviderCalls, 2);
    assert.notStrictEqual(seenProviders[3], seenProviders[0]);
  });

  void it('normalizes WebApi cache URLs and enforces conditional delete(key, expected)', () => {
    assert.equal(
      normalizeWebApiCacheUrl('  https://DEV.AZURE.COM/Contoso///  '),
      'https://dev.azure.com/Contoso',
    );
    assert.equal(
      normalizeWebApiCacheUrl('http://TFS.LOCAL:8080/tfs/DefaultCollection/'),
      'http://tfs.local:8080/tfs/DefaultCollection',
    );

    const store = new HttpCredentialCacheStore({ maxEntries: 10 });
    const handles = store.createScopedHandles({});
    const first = Promise.resolve({ id: 'first' } as unknown as WebApi);
    const second = Promise.resolve({ id: 'second' } as unknown as WebApi);

    handles.webApiCache.set('https://DEV.AZURE.COM/Contoso/', first);
    assert.strictEqual(
      handles.webApiCache.get('https://dev.azure.com/Contoso'),
      first,
    );

    // Overwrite with second; conditional delete of first must not evict second.
    handles.webApiCache.set('https://dev.azure.com/Contoso', second);
    handles.webApiCache.delete('https://DEV.AZURE.COM/Contoso/', first);
    assert.strictEqual(
      handles.webApiCache.get('https://dev.azure.com/Contoso'),
      second,
    );

    // Conditional delete with matching promise removes the entry.
    handles.webApiCache.delete('https://dev.azure.com/Contoso/', second);
    assert.strictEqual(
      handles.webApiCache.get('https://dev.azure.com/Contoso'),
      undefined,
    );
  });

  void it('disposes shared WebApi instances on LRU eviction and clear() without disposing on per-request close', async () => {
    const disposedIds: string[] = [];
    const makeDisposableWebApi = (id: string): WebApi =>
      ({
        serverUrl: `https://dev.azure.com/${id}`,
        rest: {
          client: {
            dispose: () => {
              disposedIds.push(`${id}:webapi`);
            },
          },
        },
        getGitApi: () =>
          Promise.resolve({
            http: {
              dispose: () => {
                disposedIds.push(`${id}:git-http`);
              },
            },
          }),
      }) as unknown as WebApi;

    const store = new HttpCredentialCacheStore({ maxEntries: 2 });
    const handles = store.createScopedHandles({});

    const { createAzureDevOpsSession, disposeAzureDevOpsSession } =
      await import('../shared/session/azure-devops-session.ts');

    const session1 = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org-1',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      {
        webApiCache: handles.webApiCache,
        webApiFactory: (url) => {
          const id = url.split('/').pop() ?? 'unknown';
          return Promise.resolve(makeDisposableWebApi(id));
        },
      },
    );

    const api1 = await session1.getWebApi();
    await api1.getGitApi();
    const api2 = await session1.getWebApi('org-2');
    await api2.getGitApi();

    // Closing the per-request session must NOT dispose shared WebApi or sub-client agents.
    disposeAzureDevOpsSession(session1);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    assert.deepEqual(disposedIds, []);

    // Inserting a 3rd org evicts org-1 via LRU and disposes only org-1.
    const session2 = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org-1',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      {
        webApiCache: handles.webApiCache,
        webApiFactory: (url) => {
          const id = url.split('/').pop() ?? 'unknown';
          return Promise.resolve(makeDisposableWebApi(id));
        },
      },
    );
    const api3 = await session2.getWebApi('org-3');
    await api3.getGitApi();
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    assert.deepEqual(disposedIds, ['org-1:webapi', 'org-1:git-http']);

    // Clearing the store disposes remaining org-2 and org-3 instances.
    store.clear();
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    assert.deepEqual(
      disposedIds.slice().sort((a: string, b: string) => a.localeCompare(b)),
      [
        'org-1:git-http',
        'org-1:webapi',
        'org-2:git-http',
        'org-2:webapi',
        'org-3:git-http',
        'org-3:webapi',
      ],
    );
  });

  void it('coalesces concurrent cold-cache tools/list and completion/complete across stateless servers in the same partition while isolating different PAT and entra-obo partitions', async (t) => {
    let alphaWitCalls = 0;
    let alphaFieldsCalls = 0;
    let alphaProjectsCalls = 0;
    let betaWitCalls = 0;
    let betaProjectsCalls = 0;

    let alphaWitStartedResolve!: () => void;
    const alphaWitStarted = new Promise<void>((resolve) => {
      alphaWitStartedResolve = resolve;
    });
    let releaseAlphaWit!: () => void;
    const alphaWitGate = new Promise<void>((resolve) => {
      releaseAlphaWit = resolve;
    });

    let alphaProjStartedResolve!: () => void;
    const alphaProjStarted = new Promise<void>((resolve) => {
      alphaProjStartedResolve = resolve;
    });
    let releaseAlphaProj!: () => void;
    const alphaProjGate = new Promise<void>((resolve) => {
      releaseAlphaProj = resolve;
    });

    const createPartitionWebApi = (partition: 'alpha' | 'beta'): WebApi =>
      ({
        serverUrl: 'https://dev.azure.com/contoso',
        getWorkItemTrackingApi: () =>
          Promise.resolve({
            getWorkItemTypes: async () => {
              if (partition === 'alpha') {
                alphaWitCalls += 1;
                alphaWitStartedResolve();
                await alphaWitGate;
              } else {
                betaWitCalls += 1;
              }
              return [
                {
                  name: 'Task',
                  fields: [
                    { referenceName: 'System.Title', name: 'Title' },
                    {
                      referenceName: `Custom.${partition}Field`,
                      name: `${partition} Field`,
                    },
                  ],
                },
              ];
            },
            getFields: async () => {
              if (partition === 'alpha') {
                alphaFieldsCalls += 1;
                await alphaWitGate;
              }
              return [
                {
                  referenceName: `Custom.${partition}Field`,
                  name: `${partition} Field`,
                  type: 'string',
                },
              ];
            },
          }),
        getCoreApi: () =>
          Promise.resolve({
            getProjects: async () => {
              if (partition === 'alpha') {
                alphaProjectsCalls += 1;
                alphaProjStartedResolve();
                await alphaProjGate;
                return [{ id: 'p1', name: 'AlphaLiveProject' }];
              }
              betaProjectsCalls += 1;
              return [{ id: 'p2', name: 'BetaLiveProject' }];
            },
          }),
      }) as unknown as WebApi;

    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    // 1. Per-request PAT stateless HTTP mode: two concurrent alpha requests coalesce, beta stays isolated
    const patFactory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        defaultProject: 'ProjA',
        toolsets: ['work-items', 'projects'],
      },
      {
        allowPerRequestPat: true,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) =>
        createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: () =>
            Promise.resolve(
              createPartitionWebApi(
                cfg.personalAccessToken === 'pat-alpha' ? 'alpha' : 'beta',
              ),
            ),
        }),
    );

    const patServer = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      allowPerRequestPat: true,
      requirePerRequestPat: true,
      version: '1.0.0',
      createServer: patFactory,
    });
    t.after(() => patServer.close());

    const alphaList1 = postStatelessRpc(
      patServer.url,
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { 'X-Azure-DevOps-PAT': 'pat-alpha' },
    );
    const alphaList2 = postStatelessRpc(
      patServer.url,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { 'X-Azure-DevOps-PAT': 'pat-alpha' },
    );
    const betaList = postStatelessRpc(
      patServer.url,
      { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
      { 'X-Azure-DevOps-PAT': 'pat-beta' },
    );

    await alphaWitStarted;
    // Beta finishes independently while alpha is still gated in flight
    const betaListRes = await betaList;
    assert.equal(betaListRes.status, 200);
    assert.match(JSON.stringify(betaListRes.json), /Custom\.betaField/);
    assert.equal(betaWitCalls, 1);

    releaseAlphaWit();
    const [alphaListRes1, alphaListRes2] = await Promise.all([
      alphaList1,
      alphaList2,
    ]);
    assert.equal(alphaListRes1.status, 200);
    assert.equal(alphaListRes2.status, 200);
    assert.match(JSON.stringify(alphaListRes1.json), /Custom\.alphaField/);
    assert.match(JSON.stringify(alphaListRes2.json), /Custom\.alphaField/);
    assert.equal(alphaWitCalls, 1);
    assert.equal(alphaFieldsCalls, 1);

    // Concurrent completion/complete across stateless servers in same PAT partition vs different PAT partition
    const alphaComp1 = postStatelessRpc(
      patServer.url,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'completion/complete',
        params: {
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        },
      },
      { 'X-Azure-DevOps-PAT': 'pat-alpha' },
    );
    const alphaComp2 = postStatelessRpc(
      patServer.url,
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'completion/complete',
        params: {
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        },
      },
      { 'X-Azure-DevOps-PAT': 'pat-alpha' },
    );
    const betaComp = postStatelessRpc(
      patServer.url,
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'completion/complete',
        params: {
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        },
      },
      { 'X-Azure-DevOps-PAT': 'pat-beta' },
    );

    await alphaProjStarted;
    const betaCompRes = await betaComp;
    assert.equal(betaCompRes.status, 200);
    assert.match(JSON.stringify(betaCompRes.json), /BetaLiveProject/);
    assert.equal(betaProjectsCalls, 1);

    releaseAlphaProj();
    const [alphaCompRes1, alphaCompRes2] = await Promise.all([
      alphaComp1,
      alphaComp2,
    ]);
    assert.equal(alphaCompRes1.status, 200);
    assert.equal(alphaCompRes2.status, 200);
    assert.match(JSON.stringify(alphaCompRes1.json), /AlphaLiveProject/);
    assert.match(JSON.stringify(alphaCompRes2.json), /AlphaLiveProject/);
    assert.equal(alphaProjectsCalls, 1);

    // 2. Direct HttpCredentialCacheStore entra-obo partition isolation for in-flight coalesce()
    const store = new HttpCredentialCacheStore();
    const aliceProvider = fakeEntraProvider('alice-obo');
    const bobProvider = fakeEntraProvider('bob-obo');
    const aliceHandle1 = store.createScopedHandles({
      authProvider: aliceProvider,
      user: { oid: 'oid-alice', tid: 'tid-1' },
    }).sharedMetadataCache;
    const aliceHandle2 = store.createScopedHandles({
      authProvider: aliceProvider,
      user: { oid: 'oid-alice', tid: 'tid-1' },
    }).sharedMetadataCache;
    const bobHandle = store.createScopedHandles({
      authProvider: bobProvider,
      user: { oid: 'oid-bob', tid: 'tid-1' },
    }).sharedMetadataCache;

    let aliceLoads = 0;
    let bobLoads = 0;
    let releaseAliceLoad!: () => void;
    const aliceGate = new Promise<void>((resolve) => {
      releaseAliceLoad = resolve;
    });

    const aliceP1 = aliceHandle1.coalesce?.('same-key', async () => {
      aliceLoads += 1;
      await aliceGate;
      return 'alice-value';
    });
    const aliceP2 = aliceHandle2.coalesce?.('same-key', () => {
      aliceLoads += 1;
      return Promise.resolve('alice-should-not-run');
    });
    const bobP = bobHandle.coalesce?.('same-key', () => {
      bobLoads += 1;
      return Promise.resolve('bob-value');
    });

    assert.equal(await bobP, 'bob-value');
    assert.equal(bobLoads, 1);
    releaseAliceLoad();
    assert.deepEqual(await Promise.all([aliceP1, aliceP2]), [
      'alice-value',
      'alice-value',
    ]);
    assert.equal(aliceLoads, 1);
    store.clear();
  });

  void it('reuses identity, analytics schema, and completion caches across sequential stateless HTTP requests and isolates per-request PATs', async (t) => {
    const sampleEdmx = (
      customField: string,
    ): string => `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Microsoft.VisualStudio.Services.Analytics.Model" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="WorkItem">
        <Key><PropertyRef Name="WorkItemId" /></Key>
        <Property Name="WorkItemId" Type="Edm.Int32" Nullable="false" />
        <Property Name="${customField}" Type="Edm.String" />
      </EntityType>
      <EntityContainer Name="Analytics">
        <EntitySet Name="WorkItems" EntityType="Microsoft.VisualStudio.Services.Analytics.Model.WorkItem" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

    interface CallerCounters {
      connectCalls: number;
      projectsCalls: number;
      metadataCalls: number;
      approvalsCalls: number;
    }

    const alphaCounters: CallerCounters = {
      connectCalls: 0,
      projectsCalls: 0,
      metadataCalls: 0,
      approvalsCalls: 0,
    };
    const betaCounters: CallerCounters = {
      connectCalls: 0,
      projectsCalls: 0,
      metadataCalls: 0,
      approvalsCalls: 0,
    };

    const makeCallerMocks = (
      counters: CallerCounters,
      label: string,
      userId: string,
    ): { webApi: WebApi; httpClient: HttpClient } => {
      const webApi = {
        serverUrl: 'https://dev.azure.com/contoso',
        connect: () => {
          counters.connectCalls += 1;
          return Promise.resolve({
            authenticatedUser: {
              id: userId,
              providerDisplayName: `${label} User`,
              properties: { Account: { $value: `${label}@contoso.com` } },
            },
          });
        },
        getCoreApi: () =>
          Promise.resolve({
            getProjects: () => {
              counters.projectsCalls += 1;
              return Promise.resolve([{ id: 'p1', name: `${label}Project` }]);
            },
          }),
        getPipelinesApi: () =>
          Promise.resolve({
            vsoClient: {
              getVersioningData: () => Promise.resolve({ apiVersion: '7.1' }),
            },
            rest: {
              options: () =>
                Promise.resolve({
                  statusCode: 200,
                  result: {
                    value: [
                      {
                        id: 'c8824614-129d-483e-a731-f4c4692c8832',
                        releasedVersion: '7.1',
                        maxVersion: '7.1',
                      },
                    ],
                  },
                }),
            },
          }),
      } as unknown as WebApi;

      const request = <T = unknown>(
        options: HttpRequestOptions,
      ): Promise<HttpResponse<T>> => {
        if (options.url.endsWith('/$metadata')) {
          counters.metadataCalls += 1;
          return Promise.resolve({
            status: 200,
            headers: { 'content-type': 'application/xml' },
            data: sampleEdmx(`Custom_${label}Field`) as T,
          });
        }
        counters.approvalsCalls += 1;
        return Promise.resolve({
          status: 200,
          headers: { 'content-type': 'application/json' },
          data: { value: [] } as T,
        });
      };

      const httpClient: HttpClient = {
        request,
        get: <T = unknown>(
          url: string,
          opts?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
        ) => request<T>({ ...opts, method: 'GET', url }),
        post: <T = unknown>(
          url: string,
          body?: unknown,
          opts?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
        ) => request<T>({ ...opts, method: 'POST', url, body }),
        put: <T = unknown>(
          url: string,
          body?: unknown,
          opts?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
        ) => request<T>({ ...opts, method: 'PUT', url, body }),
      };

      return { webApi, httpClient };
    };

    const alphaMocks = makeCallerMocks(
      alphaCounters,
      'Alpha',
      '11111111-1111-4111-8111-111111111111',
    );
    const betaMocks = makeCallerMocks(
      betaCounters,
      'Beta',
      '22222222-2222-4222-8222-222222222222',
    );

    const sharedEventEngine = new EventEngine({
      bufferSize: 10,
      pollIntervalMs: 60_000,
    });
    t.after(() => sharedEventEngine.close());

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        defaultProject: 'ProjA',
        toolsets: ['analytics', 'pipelines'],
      },
      {
        allowPerRequestPat: true,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      sharedEventEngine,
      (cfg, deps) => {
        const mocks =
          cfg.personalAccessToken === 'pat-alpha' ? alphaMocks : betaMocks;
        return createAzureDevOpsServer(cfg, {
          ...deps,
          webApiFactory: () => Promise.resolve(mocks.webApi),
          httpClient: mocks.httpClient,
        });
      },
    );

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      allowPerRequestPat: true,
      requirePerRequestPat: true,
      version: '1.0.0',
      createServer: factory,
    });
    t.after(() => started.close());

    for (const pat of ['pat-alpha', 'pat-beta', 'pat-alpha', 'pat-beta']) {
      const expectedLabel = pat === 'pat-alpha' ? 'Alpha' : 'Beta';

      // 1. Identity resolution via list_my_pending_approvals (resolveCurrentUserId)
      const approvalsRes = await postStatelessRpc(
        started.url,
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_my_pending_approvals', arguments: {} },
        },
        { 'X-Azure-DevOps-PAT': pat },
      );
      assert.equal(approvalsRes.status, 200);
      assert.equal(approvalsRes.json.error, undefined);

      // 2. Analytics OData $metadata via get_analytics_schema
      const schemaRes = await postStatelessRpc(
        started.url,
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'get_analytics_schema',
            arguments: { entitySet: 'WorkItems' },
          },
        },
        { 'X-Azure-DevOps-PAT': pat },
      );
      assert.equal(schemaRes.status, 200);
      assert.match(
        JSON.stringify(schemaRes.json),
        new RegExp(`Custom_${expectedLabel}Field`),
      );

      // 3. Completion lookup via completion/complete
      const completionRes = await postStatelessRpc(
        started.url,
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'completion/complete',
          params: {
            ref: { type: 'ref/prompt', name: 'pr-review' },
            argument: { name: 'projectId', value: '' },
          },
        },
        { 'X-Azure-DevOps-PAT': pat },
      );
      assert.equal(completionRes.status, 200);
      const completionJson = JSON.stringify(completionRes.json);
      assert.match(completionJson, new RegExp(`${expectedLabel}Project`));
      const otherLabel = pat === 'pat-alpha' ? 'Beta' : 'Alpha';
      assert.equal(completionJson.includes(`${otherLabel}Project`), false);
    }

    // Each PAT partition fetched upstream metadata exactly once across 2 sequential stateless requests
    assert.equal(alphaCounters.connectCalls, 1);
    assert.equal(betaCounters.connectCalls, 1);
    assert.equal(alphaCounters.metadataCalls, 1);
    assert.equal(betaCounters.metadataCalls, 1);
    assert.equal(alphaCounters.projectsCalls, 1);
    assert.equal(betaCounters.projectsCalls, 1);
    assert.equal(alphaCounters.approvalsCalls, 2);
    assert.equal(betaCounters.approvalsCalls, 2);

    // clearCaches() invalidates all three subsystems
    factory.clearCaches();
    await postStatelessRpc(
      started.url,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'list_my_pending_approvals', arguments: {} },
      },
      { 'X-Azure-DevOps-PAT': 'pat-alpha' },
    );
    await postStatelessRpc(
      started.url,
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'get_analytics_schema',
          arguments: { entitySet: 'WorkItems' },
        },
      },
      { 'X-Azure-DevOps-PAT': 'pat-alpha' },
    );
    await postStatelessRpc(
      started.url,
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'completion/complete',
        params: {
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        },
      },
      { 'X-Azure-DevOps-PAT': 'pat-alpha' },
    );
    assert.equal(alphaCounters.connectCalls, 2);
    assert.equal(alphaCounters.metadataCalls, 2);
    assert.equal(alphaCounters.projectsCalls, 2);
  });
});
