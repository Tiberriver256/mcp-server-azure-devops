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

  void it('coalesces concurrent cold-cache stateless HTTP tools/list requests per credential partition while isolating different partitions', async (t) => {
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

    let aliceStartedResolve!: () => void;
    const aliceStarted = new Promise<void>((resolve) => {
      aliceStartedResolve = resolve;
    });
    let releaseAlice!: () => void;
    const aliceGate = new Promise<void>((resolve) => {
      releaseAlice = resolve;
    });

    let bobStartedResolve!: () => void;
    const bobStarted = new Promise<void>((resolve) => {
      bobStartedResolve = resolve;
    });
    let releaseBob!: () => void;
    const bobGate = new Promise<void>((resolve) => {
      releaseBob = resolve;
    });

    const createDelayedWebApi = (
      counters: MockWitCounters,
      label: string,
      onStart: () => void,
      gate: Promise<void>,
    ): WebApi =>
      ({
        serverUrl: 'https://dev.azure.com/contoso',
        getWorkItemTrackingApi: () =>
          Promise.resolve({
            getWorkItemTypes: async () => {
              counters.workItemTypesCalls += 1;
              onStart();
              await gate;
              return [
                {
                  name: 'Task',
                  fields: [
                    { referenceName: 'System.Title', name: 'Title' },
                    {
                      referenceName: `Custom.${label}Field`,
                      name: `${label} Field`,
                    },
                  ],
                },
              ];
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
          }),
      }) as unknown as WebApi;

    const aliceWebApi = createDelayedWebApi(
      aliceCounters,
      'Alice',
      aliceStartedResolve,
      aliceGate,
    );
    const bobWebApi = createDelayedWebApi(
      bobCounters,
      'Bob',
      bobStartedResolve,
      bobGate,
    );
    const aliceProvider = fakeEntraProvider('ado-token-alice');
    const bobProvider = fakeEntraProvider('ado-token-bob');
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
          webApiFactory: () =>
            Promise.resolve(
              deps?.authProvider === aliceProvider ? aliceWebApi : bobWebApi,
            ),
        }),
    );

    let aliceAuthCalls = 0;
    let aliceSecondArrivedResolve!: () => void;
    const aliceSecondArrived = new Promise<void>((resolve) => {
      aliceSecondArrivedResolve = resolve;
    });
    let bobAuthCalls = 0;
    let bobSecondArrivedResolve!: () => void;
    const bobSecondArrived = new Promise<void>((resolve) => {
      bobSecondArrivedResolve = resolve;
    });

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      authenticateRequest: (req): Promise<EntraRequestAuthResult> => {
        const who = req.headers['x-test-user'];
        if (who === 'bob') {
          bobAuthCalls += 1;
          if (bobAuthCalls === 2) {
            bobSecondArrivedResolve();
          }
          return Promise.resolve({
            ok: true,
            user: { oid: 'oid-bob', tid: 'tid-1' },
            authProvider: bobProvider,
            tokenExpiresAt: Date.now() + 60_000,
          });
        }
        aliceAuthCalls += 1;
        if (aliceAuthCalls === 2) {
          aliceSecondArrivedResolve();
        }
        return Promise.resolve({
          ok: true,
          user: { oid: 'oid-alice', tid: 'tid-1' },
          authProvider: aliceProvider,
          tokenExpiresAt: Date.now() + 60_000,
        });
      },
      createServer: factory,
    });
    t.after(() => started.close());

    const aliceReq1 = postStatelessRpc(
      started.url,
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { 'x-test-user': 'alice' },
    );
    await aliceStarted;
    const aliceReq2 = postStatelessRpc(
      started.url,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { 'x-test-user': 'alice' },
    );
    const bobReq1 = postStatelessRpc(
      started.url,
      { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
      { 'x-test-user': 'bob' },
    );
    await bobStarted;
    const bobReq2 = postStatelessRpc(
      started.url,
      { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} },
      { 'x-test-user': 'bob' },
    );

    await Promise.all([aliceSecondArrived, bobSecondArrived]);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    releaseAlice();
    releaseBob();

    const [aliceRes1, aliceRes2, bobRes1, bobRes2] = await Promise.all([
      aliceReq1,
      aliceReq2,
      bobReq1,
      bobReq2,
    ]);

    for (const res of [aliceRes1, aliceRes2]) {
      assert.equal(res.status, 200);
      assert.ok(JSON.stringify(res.json).includes('Custom.AliceField'));
      assert.equal(JSON.stringify(res.json).includes('Custom.BobField'), false);
    }
    for (const res of [bobRes1, bobRes2]) {
      assert.equal(res.status, 200);
      assert.ok(JSON.stringify(res.json).includes('Custom.BobField'));
      assert.equal(
        JSON.stringify(res.json).includes('Custom.AliceField'),
        false,
      );
    }

    assert.equal(aliceCounters.workItemTypesCalls, 1);
    assert.equal(aliceCounters.fieldsCalls, 1);
    assert.equal(bobCounters.workItemTypesCalls, 1);
    assert.equal(bobCounters.fieldsCalls, 1);
  });

  void it('recovers cleanly on subsequent stateless HTTP tools/list requests after concurrent failure or timeout', async (t) => {
    let attempt = 0;
    let failStartedResolve!: () => void;
    const failStarted = new Promise<void>((resolve) => {
      failStartedResolve = resolve;
    });
    let releaseFail!: () => void;
    const failGate = new Promise<void>((resolve) => {
      releaseFail = resolve;
    });

    const webApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({
          getWorkItemTypes: async () => {
            attempt += 1;
            if (attempt === 1) {
              failStartedResolve();
              await failGate;
              throw new Error('transient 503');
            }
            return [
              {
                name: 'Task',
                fields: [
                  { referenceName: 'System.Title', name: 'Title' },
                  { referenceName: 'Custom.RecoveredField', name: 'Recovered' },
                ],
              },
            ];
          },
          getFields: () =>
            Promise.resolve([
              {
                referenceName: 'Custom.RecoveredField',
                name: 'Recovered',
                type: 'string',
              },
            ]),
        }),
    } as unknown as WebApi;

    const aliceProvider = fakeEntraProvider('ado-token-recover');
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
          webApiFactory: () => Promise.resolve(webApi),
        }),
    );

    let authCalls = 0;
    let secondReqArrivedResolve!: () => void;
    const secondReqArrived = new Promise<void>((resolve) => {
      secondReqArrivedResolve = resolve;
    });

    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      authenticateRequest: (): Promise<EntraRequestAuthResult> => {
        authCalls += 1;
        if (authCalls === 2) {
          secondReqArrivedResolve();
        }
        return Promise.resolve({
          ok: true,
          user: { oid: 'oid-recover', tid: 'tid-1' },
          authProvider: aliceProvider,
          tokenExpiresAt: Date.now() + 60_000,
        });
      },
      createServer: factory,
    });
    t.after(() => started.close());

    // 1. Two concurrent requests join the failing fetch -> both fall back to static schema
    const req1 = postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
    await failStarted;
    const req2 = postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });
    await secondReqArrived;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    releaseFail();

    const [res1, res2] = await Promise.all([req1, req2]);
    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);
    assert.equal(
      JSON.stringify(res1.json).includes('Custom.RecoveredField'),
      false,
    );
    assert.equal(
      JSON.stringify(res2.json).includes('Custom.RecoveredField'),
      false,
    );
    assert.equal(attempt, 1);

    // 2. Subsequent request retries cleanly (sharedMetadataCache & inFlightMetadata were not poisoned)
    const res3 = await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
      params: {},
    });
    assert.equal(res3.status, 200);
    assert.ok(JSON.stringify(res3.json).includes('Custom.RecoveredField'));
    assert.equal(attempt, 2);

    // 3. Subsequent request hits the warm shared cache
    const res4 = await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/list',
      params: {},
    });
    assert.equal(res4.status, 200);
    assert.ok(JSON.stringify(res4.json).includes('Custom.RecoveredField'));
    assert.equal(attempt, 2);
  });

  void it('clears inFlightMetadata in HttpCredentialCacheStore.clear() without letting stale promises evict newer entries', async () => {
    const store = new HttpCredentialCacheStore();
    const handle1 = store.createScopedHandles({ personalAccessToken: 'pat-a' });
    const handle2 = store.createScopedHandles({ personalAccessToken: 'pat-a' });

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });

    let calls = 0;
    assert.ok(handle1.sharedMetadataCache.runInFlight);
    assert.ok(handle2.sharedMetadataCache.runInFlight);

    const p1 = handle1.sharedMetadataCache.runInFlight(
      'schema:key',
      async () => {
        calls += 1;
        await firstGate;
        return 'first';
      },
    );

    // Clear store mid-flight
    store.clear();

    const p2 = handle2.sharedMetadataCache.runInFlight(
      'schema:key',
      async () => {
        calls += 1;
        await secondGate;
        return 'second';
      },
    );

    // Settle stale p1 first; its finally() must not delete p2
    releaseFirst();
    assert.equal(await p1, 'first');

    // A third caller arriving while p2 is still pending must join p2
    const p3 = handle1.sharedMetadataCache.runInFlight('schema:key', () => {
      calls += 1;
      return Promise.resolve('third');
    });
    releaseSecond();

    assert.equal(await p2, 'second');
    assert.equal(await p3, 'second');
    assert.equal(calls, 2);
  });

  void it('recovers cleanly on subsequent stateless HTTP tools/list requests after concurrent schema timeout', async (t) => {
    let attempt = 0;
    let releaseHung!: () => void;
    const hungGate = new Promise<void>((resolve) => {
      releaseHung = resolve;
    });
    t.after(() => releaseHung());

    let hungStartedResolve!: () => void;
    const hungStarted = new Promise<void>((resolve) => {
      hungStartedResolve = resolve;
    });

    const webApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({
          getWorkItemTypes: async () => {
            attempt += 1;
            if (attempt === 1) {
              hungStartedResolve();
              await hungGate;
              return [];
            }
            return [
              {
                name: 'Task',
                fields: [
                  { referenceName: 'System.Title', name: 'Title' },
                  {
                    referenceName: 'Custom.AfterTimeoutField',
                    name: 'After Timeout',
                  },
                ],
              },
            ];
          },
          getFields: () =>
            Promise.resolve([
              {
                referenceName: 'Custom.AfterTimeoutField',
                name: 'After Timeout',
                type: 'string',
              },
            ]),
        }),
    } as unknown as WebApi;

    const provider = fakeEntraProvider('ado-token-timeout');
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
          webApiFactory: () => Promise.resolve(webApi),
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
          user: { oid: 'oid-timeout', tid: 'tid-1' },
          authProvider: provider,
          tokenExpiresAt: Date.now() + 60_000,
        }),
      createServer: factory,
    });
    t.after(() => started.close());

    // Two concurrent requests share the hung fetch; both time out and fall back to static schema
    const req1 = postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
    await hungStarted;
    const req2 = postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });

    const [res1, res2] = await Promise.all([req1, req2]);
    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);
    assert.equal(
      JSON.stringify(res1.json).includes('Custom.AfterTimeoutField'),
      false,
    );
    assert.equal(
      JSON.stringify(res2.json).includes('Custom.AfterTimeoutField'),
      false,
    );
    assert.equal(attempt, 1);

    // Subsequent request retries cleanly and caches the enriched schema
    const res3 = await postStatelessRpc(started.url, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
      params: {},
    });
    assert.equal(res3.status, 200);
    assert.ok(JSON.stringify(res3.json).includes('Custom.AfterTimeoutField'));
    assert.equal(attempt, 2);
  });
});
