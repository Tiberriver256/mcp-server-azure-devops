import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { HttpCredentialCacheStore } from '../../transport/http-credential-cache.ts';
import { AuthenticationMethod } from '../auth/index.ts';
import type { AuthProvider } from '../auth/index.ts';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../errors/index.ts';
import type {
  SharedMetadataCacheHandle,
  ToolContext,
} from './azure-devops-session.ts';
import {
  IDENTITY_CACHE_MAX_ENTRIES,
  IDENTITY_CACHE_TTL_MS,
  clearIdentityApiVersionCache,
  isUuid,
  resolveCurrentUserId,
  resolveIdentityId,
} from './identity-resolver.ts';

function makeMockCtx(overrides: {
  type?: 'services' | 'server';
  coreBaseUrl?: string;
  identityBaseUrl?: string;
  apiVersion?: string;
  connectResult?: unknown;
  identities?: unknown[];
  sessionCache?: Map<string, unknown>;
  sharedMetadataCache?: SharedMetadataCacheHandle;
  connectImpl?: () => Promise<unknown>;
  requestImpl?: (options: unknown) => Promise<{
    status: number;
    headers: Record<string, string>;
    data: { value: unknown[] };
  }>;
}): {
  ctx: ToolContext;
  requestMock: ReturnType<typeof mock.fn>;
  connectMock: ReturnType<typeof mock.fn>;
} {
  const requestMock = mock.fn(
    overrides.requestImpl ??
      (async () => ({
        status: 200,
        headers: {},
        data: { value: overrides.identities ?? [] },
      })),
  );
  const connectMock = mock.fn(
    overrides.connectImpl ?? (async () => overrides.connectResult),
  );
  const type = overrides.type ?? 'services';
  const defaultCoreBaseUrl =
    overrides.coreBaseUrl ??
    (type === 'services'
      ? 'https://dev.azure.com/myorg'
      : (overrides.identityBaseUrl ??
        'https://ado.corp:8080/tfs/DefaultCollection'));
  const defaultIdentityBaseUrl =
    overrides.identityBaseUrl ?? 'https://vssps.dev.azure.com/myorg';

  const ctx = {
    config: {
      organizationUrl: defaultCoreBaseUrl,
      apiVersion: overrides.apiVersion ?? '7.1',
    },
    baseUrls: {
      type,
      coreBaseUrl: defaultCoreBaseUrl,
      identityBaseUrl: defaultIdentityBaseUrl,
    },
    ...(overrides.sessionCache ? { sessionCache: overrides.sessionCache } : {}),
    ...(overrides.sharedMetadataCache
      ? { sharedMetadataCache: overrides.sharedMetadataCache }
      : {}),
    resolveBaseUrls: ({ organizationId }: { organizationId?: string } = {}) => {
      if (!organizationId) {
        return {
          type,
          coreBaseUrl: defaultCoreBaseUrl,
          identityBaseUrl: defaultIdentityBaseUrl,
        };
      }
      if (type === 'services') {
        return {
          type,
          organization: organizationId,
          coreBaseUrl: `https://dev.azure.com/${encodeURIComponent(organizationId)}`,
          identityBaseUrl: `https://vssps.dev.azure.com/${encodeURIComponent(organizationId)}`,
        };
      }
      const instanceBase = defaultIdentityBaseUrl.replace(/\/[^/]+$/, '');
      const collectionUrl = `${instanceBase}/${encodeURIComponent(organizationId)}`;
      return {
        type,
        collection: organizationId,
        coreBaseUrl: collectionUrl,
        identityBaseUrl: collectionUrl,
      };
    },
    getWebApi: mock.fn(async () => ({
      connect: connectMock,
    })),
    requestAzureDevOps: requestMock,
  } as unknown as ToolContext;
  return { ctx, requestMock, connectMock };
}

void describe('identity-resolver', () => {
  void it('detects valid UUIDs case-insensitively', () => {
    assert.strictEqual(isUuid('11111111-1111-4111-8111-111111111111'), true);
    assert.strictEqual(isUuid('ABCDEF01-2345-4678-9ABC-DEF012345678'), true);
    assert.strictEqual(isUuid('alice@contoso.com'), false);
    assert.strictEqual(isUuid('12345'), false);
  });

  void it('resolves authenticated user via connection.connect()', async () => {
    const { ctx } = makeMockCtx({
      connectResult: {
        authenticatedUser: {
          id: '11111111-1111-4111-8111-111111111111',
          providerDisplayName: 'Alice',
          properties: { Account: { $value: 'alice@contoso.com' } },
        },
      },
    });
    const result = await resolveCurrentUserId(ctx);
    assert.deepStrictEqual(result, {
      id: '11111111-1111-4111-8111-111111111111',
      displayName: 'Alice',
      uniqueName: 'alice@contoso.com',
    });
  });

  void it('throws AzureDevOpsResourceNotFoundError when connectionData lacks user id', async () => {
    const { ctx } = makeMockCtx({ connectResult: {} });
    await assert.rejects(
      () => resolveCurrentUserId(ctx),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('passes UUID through without HTTP lookup', async () => {
    const { ctx, requestMock } = makeMockCtx({});
    const result = await resolveIdentityId(
      ctx,
      '22222222-2222-4222-8222-222222222222',
    );
    assert.deepStrictEqual(result, {
      id: '22222222-2222-4222-8222-222222222222',
    });
    assert.strictEqual(requestMock.mock.callCount(), 0);
  });

  void it('resolves email via identityBaseUrl on Services and Server with OPTIONS api-version negotiation', async () => {
    clearIdentityApiVersionCache();
    const { ctx, requestMock } = makeMockCtx({
      type: 'server',
      identityBaseUrl: 'https://ado.corp:8080/tfs/DefaultCollection',
      apiVersion: '6.0',
      identities: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          providerDisplayName: 'Bob',
          properties: { Mail: { $value: 'bob@corp.local' } },
        },
      ],
    });
    const result = await resolveIdentityId(ctx, 'bob@corp.local');
    assert.strictEqual(result.id, '22222222-2222-4222-8222-222222222222');
    assert.strictEqual(requestMock.mock.callCount(), 2);
    const optionsCall = requestMock.mock.calls[0].arguments[0] as {
      method: string;
      url: string;
    };
    assert.strictEqual(optionsCall.method, 'OPTIONS');
    assert.strictEqual(
      optionsCall.url,
      'https://ado.corp:8080/tfs/DefaultCollection/_apis/ims',
    );
    const getCall = requestMock.mock.calls[1].arguments[0] as {
      url: string;
      query: Record<string, string>;
    };
    assert.strictEqual(
      getCall.url,
      'https://ado.corp:8080/tfs/DefaultCollection/_apis/identities',
    );
    assert.strictEqual(getCall.query['api-version'], '6.0');
  });

  void it('disambiguates multiple candidates by exact email match and rejects ambiguous names', async () => {
    const { ctx: exactCtx } = makeMockCtx({
      identities: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          providerDisplayName: 'Alex Smith',
          properties: { Mail: { $value: 'alex@contoso.com' } },
        },
        {
          id: '22222222-2222-4222-8222-222222222222',
          providerDisplayName: 'Alex Jones',
          properties: { Mail: { $value: 'alex.j@contoso.com' } },
        },
      ],
    });
    const exact = await resolveIdentityId(exactCtx, 'alex@contoso.com');
    assert.strictEqual(exact.id, '11111111-1111-4111-8111-111111111111');

    await assert.rejects(
      () => resolveIdentityId(exactCtx, 'Alex'),
      AzureDevOpsValidationError,
    );
  });

  void it('throws AzureDevOpsResourceNotFoundError on empty lookup and validation error on blank input', async () => {
    const { ctx } = makeMockCtx({ identities: [] });
    await assert.rejects(
      () => resolveIdentityId(ctx, 'nobody@contoso.com'),
      AzureDevOpsResourceNotFoundError,
    );
    await assert.rejects(
      () => resolveIdentityId(ctx, '   '),
      AzureDevOpsValidationError,
    );
  });

  void it('bypasses cache when sessionCache is undefined', async () => {
    const { ctx, connectMock, requestMock } = makeMockCtx({
      connectResult: {
        authenticatedUser: {
          id: '11111111-1111-4111-8111-111111111111',
          providerDisplayName: 'Alice',
        },
      },
      identities: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          providerDisplayName: 'Bob',
          properties: { Mail: { $value: 'bob@contoso.com' } },
        },
      ],
    });

    await resolveCurrentUserId(ctx);
    await resolveCurrentUserId(ctx);
    assert.strictEqual(connectMock.mock.callCount(), 2);

    await resolveIdentityId(ctx, 'bob@contoso.com');
    await resolveIdentityId(ctx, 'bob@contoso.com');
    assert.strictEqual(requestMock.mock.callCount(), 2);
  });

  void it('caches resolveCurrentUserId per organization target URL within TTL', async () => {
    const sessionCache = new Map<string, unknown>();
    const { ctx, connectMock } = makeMockCtx({
      sessionCache,
      connectResult: {
        authenticatedUser: {
          id: '11111111-1111-4111-8111-111111111111',
          providerDisplayName: 'Alice',
          properties: { Account: { $value: 'alice@contoso.com' } },
        },
      },
    });

    const first = await resolveCurrentUserId(ctx);
    const second = await resolveCurrentUserId(ctx);
    const sameOrg = await resolveCurrentUserId(ctx, 'myorg');

    assert.deepStrictEqual(second, first);
    assert.deepStrictEqual(sameOrg, first);
    assert.strictEqual(connectMock.mock.callCount(), 1);

    // Different organization uses a distinct cache key
    await resolveCurrentUserId(ctx, 'otherorg');
    assert.strictEqual(connectMock.mock.callCount(), 2);
  });

  void it('caches resolveIdentityId across case and whitespace variants within TTL', async () => {
    const sessionCache = new Map<string, unknown>();
    const { ctx, requestMock } = makeMockCtx({
      sessionCache,
      identities: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          providerDisplayName: 'Alice',
          properties: { Mail: { $value: 'alice@contoso.com' } },
        },
      ],
    });

    const first = await resolveIdentityId(ctx, '  Alice@Contoso.com ');
    const second = await resolveIdentityId(ctx, 'alice@contoso.com');
    const third = await resolveIdentityId(ctx, 'ALICE@CONTOSO.COM');

    assert.deepStrictEqual(second, first);
    assert.deepStrictEqual(third, first);
    assert.strictEqual(requestMock.mock.callCount(), 1);

    // Different organization uses a distinct identityBaseUrl cache key
    await resolveIdentityId(ctx, 'alice@contoso.com', 'otherorg');
    assert.strictEqual(requestMock.mock.callCount(), 2);
  });

  void it('deduplicates concurrent in-flight resolveCurrentUserId and resolveIdentityId calls', async () => {
    const sessionCache = new Map<string, unknown>();
    let resolveConnect!: (value: unknown) => void;
    const connectDeferred = new Promise((resolve) => {
      resolveConnect = resolve;
    });
    let resolveRequest!: (value: {
      status: number;
      headers: Record<string, string>;
      data: { value: unknown[] };
    }) => void;
    const requestDeferred = new Promise<{
      status: number;
      headers: Record<string, string>;
      data: { value: unknown[] };
    }>((resolve) => {
      resolveRequest = resolve;
    });

    const { ctx, connectMock, requestMock } = makeMockCtx({
      sessionCache,
      connectImpl: () => connectDeferred,
      requestImpl: () => requestDeferred,
    });

    const userPromises = Promise.all([
      resolveCurrentUserId(ctx),
      resolveCurrentUserId(ctx),
      resolveCurrentUserId(ctx),
    ]);
    const idPromises = Promise.all([
      resolveIdentityId(ctx, 'Alice@Contoso.com'),
      resolveIdentityId(ctx, '  alice@contoso.com  '),
      resolveIdentityId(ctx, 'ALICE@CONTOSO.COM'),
    ]);

    resolveConnect({
      authenticatedUser: {
        id: '11111111-1111-4111-8111-111111111111',
        providerDisplayName: 'Alice',
      },
    });
    resolveRequest({
      status: 200,
      headers: {},
      data: {
        value: [
          {
            id: '22222222-2222-4222-8222-222222222222',
            providerDisplayName: 'Alice',
            properties: { Mail: { $value: 'alice@contoso.com' } },
          },
        ],
      },
    });

    const users = await userPromises;
    const identities = await idPromises;

    assert.strictEqual(connectMock.mock.callCount(), 1);
    assert.strictEqual(requestMock.mock.callCount(), 1);
    assert.strictEqual(users[0].id, '11111111-1111-4111-8111-111111111111');
    assert.deepStrictEqual(users[1], users[0]);
    assert.deepStrictEqual(users[2], users[0]);
    assert.strictEqual(
      identities[0].id,
      '22222222-2222-4222-8222-222222222222',
    );
    assert.deepStrictEqual(identities[1], identities[0]);
    assert.deepStrictEqual(identities[2], identities[0]);
  });

  void it('never caches rejected lookups and evicts failed in-flight promises so subsequent calls retry', async () => {
    const sessionCache = new Map<string, unknown>();
    let connectAttempt = 0;
    let requestAttempt = 0;

    const { ctx, connectMock, requestMock } = makeMockCtx({
      sessionCache,
      connectImpl: async () => {
        connectAttempt += 1;
        if (connectAttempt === 1) {
          throw new Error('ECONNRESET');
        }
        return {
          authenticatedUser: {
            id: '11111111-1111-4111-8111-111111111111',
            providerDisplayName: 'Alice',
          },
        };
      },
      requestImpl: async () => {
        requestAttempt += 1;
        if (requestAttempt === 1) {
          throw new Error('503 Service Unavailable');
        }
        if (requestAttempt === 2) {
          return { status: 200, headers: {}, data: { value: [] } };
        }
        if (requestAttempt === 3) {
          return {
            status: 200,
            headers: {},
            data: {
              value: [
                {
                  id: '11111111-1111-4111-8111-111111111111',
                  providerDisplayName: 'Alex A',
                  properties: { Mail: { $value: 'alex.a@contoso.com' } },
                },
                {
                  id: '22222222-2222-4222-8222-222222222222',
                  providerDisplayName: 'Alex B',
                  properties: { Mail: { $value: 'alex.b@contoso.com' } },
                },
              ],
            },
          };
        }
        return {
          status: 200,
          headers: {},
          data: {
            value: [
              {
                id: '33333333-3333-4333-8333-333333333333',
                providerDisplayName: 'Alex',
                properties: { Mail: { $value: 'alex@contoso.com' } },
              },
            ],
          },
        };
      },
    });

    await assert.rejects(() => resolveCurrentUserId(ctx), /ECONNRESET/);
    const recoveredUser = await resolveCurrentUserId(ctx);
    assert.strictEqual(
      recoveredUser.id,
      '11111111-1111-4111-8111-111111111111',
    );
    assert.strictEqual(connectMock.mock.callCount(), 2);

    // 1) Transient error
    await assert.rejects(
      () => resolveIdentityId(ctx, 'alex'),
      /503 Service Unavailable/,
    );
    // 2) ResourceNotFoundError
    await assert.rejects(
      () => resolveIdentityId(ctx, 'alex'),
      AzureDevOpsResourceNotFoundError,
    );
    // 3) Ambiguous ValidationError
    await assert.rejects(
      () => resolveIdentityId(ctx, 'alex'),
      AzureDevOpsValidationError,
    );
    // 4) Succeeds and is now cached
    const recoveredIdentity = await resolveIdentityId(ctx, 'alex');
    assert.strictEqual(
      recoveredIdentity.id,
      '33333333-3333-4333-8333-333333333333',
    );
    assert.strictEqual(requestMock.mock.callCount(), 4);

    // 5) Subsequent call hits cache
    await resolveIdentityId(ctx, 'alex');
    assert.strictEqual(requestMock.mock.callCount(), 4);
  });

  void it('expires cached entries after TTL and refreshes from upstream', async () => {
    const sessionCache = new Map<string, unknown>();
    const { ctx, connectMock, requestMock } = makeMockCtx({
      sessionCache,
      connectResult: {
        authenticatedUser: {
          id: '11111111-1111-4111-8111-111111111111',
          providerDisplayName: 'Alice',
        },
      },
      identities: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          providerDisplayName: 'Bob',
          properties: { Mail: { $value: 'bob@contoso.com' } },
        },
      ],
    });

    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    try {
      await resolveCurrentUserId(ctx);
      await resolveIdentityId(ctx, 'bob@contoso.com');
      assert.strictEqual(connectMock.mock.callCount(), 1);
      assert.strictEqual(requestMock.mock.callCount(), 1);

      // Still fresh just before TTL
      mock.timers.tick(IDENTITY_CACHE_TTL_MS - 1);
      await resolveCurrentUserId(ctx);
      await resolveIdentityId(ctx, 'bob@contoso.com');
      assert.strictEqual(connectMock.mock.callCount(), 1);
      assert.strictEqual(requestMock.mock.callCount(), 1);

      // Expired at TTL boundary
      mock.timers.tick(1);
      await resolveCurrentUserId(ctx);
      await resolveIdentityId(ctx, 'bob@contoso.com');
      assert.strictEqual(connectMock.mock.callCount(), 2);
      assert.strictEqual(requestMock.mock.callCount(), 2);
    } finally {
      mock.timers.reset();
    }
  });

  void it('evicts the oldest entry when exceeding IDENTITY_CACHE_MAX_ENTRIES', async () => {
    const sessionCache = new Map<string, unknown>();
    const { ctx, requestMock } = makeMockCtx({
      sessionCache,
      requestImpl: async (opts) => {
        const query = (opts as { query?: { filterValue?: string } }).query;
        const name = query?.filterValue ?? 'user';
        return {
          status: 200,
          headers: {},
          data: {
            value: [
              {
                id: `id-${name}`,
                providerDisplayName: name,
                properties: { Mail: { $value: name } },
              },
            ],
          },
        };
      },
    });

    for (let i = 0; i < IDENTITY_CACHE_MAX_ENTRIES; i += 1) {
      await resolveIdentityId(ctx, `user-${i}@contoso.com`);
    }
    assert.strictEqual(
      requestMock.mock.callCount(),
      IDENTITY_CACHE_MAX_ENTRIES,
    );

    // Adding one more entry evicts user-0@contoso.com (the oldest)
    await resolveIdentityId(
      ctx,
      `user-${IDENTITY_CACHE_MAX_ENTRIES}@contoso.com`,
    );
    assert.strictEqual(
      requestMock.mock.callCount(),
      IDENTITY_CACHE_MAX_ENTRIES + 1,
    );

    // Most recent entry is still cached
    await resolveIdentityId(
      ctx,
      `user-${IDENTITY_CACHE_MAX_ENTRIES}@contoso.com`,
    );
    assert.strictEqual(
      requestMock.mock.callCount(),
      IDENTITY_CACHE_MAX_ENTRIES + 1,
    );

    // Oldest entry was evicted and must re-fetch
    await resolveIdentityId(ctx, 'user-0@contoso.com');
    assert.strictEqual(
      requestMock.mock.callCount(),
      IDENTITY_CACHE_MAX_ENTRIES + 2,
    );
  });

  void it('drops all cached identities when sessionCache.clear() is called', async () => {
    const sessionCache = new Map<string, unknown>();
    const { ctx, connectMock, requestMock } = makeMockCtx({
      sessionCache,
      connectResult: {
        authenticatedUser: {
          id: '11111111-1111-4111-8111-111111111111',
          providerDisplayName: 'Alice',
        },
      },
      identities: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          providerDisplayName: 'Bob',
          properties: { Mail: { $value: 'bob@contoso.com' } },
        },
      ],
    });

    await resolveCurrentUserId(ctx);
    await resolveIdentityId(ctx, 'bob@contoso.com');
    assert.strictEqual(connectMock.mock.callCount(), 1);
    assert.strictEqual(requestMock.mock.callCount(), 1);

    sessionCache.clear();

    await resolveCurrentUserId(ctx);
    await resolveIdentityId(ctx, 'bob@contoso.com');
    assert.strictEqual(connectMock.mock.callCount(), 2);
    assert.strictEqual(requestMock.mock.callCount(), 2);
  });

  void it('reuses cached identities across distinct ToolContexts sharing sharedMetadataCache even when sessionCache is cleared', async () => {
    const cacheStore = new HttpCredentialCacheStore();
    const sharedMetadataCache = cacheStore.createScopedHandles({
      personalAccessToken: 'pat-caller-1',
    }).sharedMetadataCache;

    const connectMock = mock.fn(async () => ({
      authenticatedUser: {
        id: '11111111-1111-4111-8111-111111111111',
        providerDisplayName: 'Alice',
        properties: { Account: { $value: 'alice@contoso.com' } },
      },
    }));
    const requestMock = mock.fn(async () => ({
      status: 200,
      headers: {},
      data: {
        value: [
          {
            id: '22222222-2222-4222-8222-222222222222',
            providerDisplayName: 'Bob',
            properties: { Mail: { $value: 'bob@contoso.com' } },
          },
        ],
      },
    }));

    const sessionCache1 = new Map<string, unknown>();
    const { ctx: ctx1 } = makeMockCtx({
      sessionCache: sessionCache1,
      sharedMetadataCache,
      connectImpl: connectMock,
      requestImpl: requestMock,
    });

    const firstUser = await resolveCurrentUserId(ctx1);
    const firstIdentity = await resolveIdentityId(ctx1, 'bob@contoso.com');
    // Simulate stateless HTTP request teardown clearing per-request sessionCache
    sessionCache1.clear();

    const sessionCache2 = new Map<string, unknown>();
    const { ctx: ctx2 } = makeMockCtx({
      sessionCache: sessionCache2,
      sharedMetadataCache,
      connectImpl: connectMock,
      requestImpl: requestMock,
    });

    const secondUser = await resolveCurrentUserId(ctx2);
    const secondIdentity = await resolveIdentityId(ctx2, 'bob@contoso.com');
    sessionCache2.clear();

    assert.deepStrictEqual(secondUser, firstUser);
    assert.deepStrictEqual(secondIdentity, firstIdentity);
    assert.strictEqual(connectMock.mock.callCount(), 1);
    assert.strictEqual(requestMock.mock.callCount(), 1);
  });

  void it('coalesces concurrent in-flight identity lookups across distinct ToolContexts sharing sharedMetadataCache', async () => {
    const cacheStore = new HttpCredentialCacheStore();
    const sharedMetadataCache = cacheStore.createScopedHandles({
      personalAccessToken: 'pat-concurrent-caller',
    }).sharedMetadataCache;

    let resolveConnect!: (value: unknown) => void;
    const connectDeferred = new Promise((resolve) => {
      resolveConnect = resolve;
    });
    let resolveRequest!: (value: {
      status: number;
      headers: Record<string, string>;
      data: { value: unknown[] };
    }) => void;
    const requestDeferred = new Promise<{
      status: number;
      headers: Record<string, string>;
      data: { value: unknown[] };
    }>((resolve) => {
      resolveRequest = resolve;
    });

    const connectMock = mock.fn(() => connectDeferred);
    const requestMock = mock.fn(() => requestDeferred);

    const sessionCache1 = new Map<string, unknown>();
    const sessionCache2 = new Map<string, unknown>();
    const { ctx: ctx1 } = makeMockCtx({
      sessionCache: sessionCache1,
      sharedMetadataCache,
      connectImpl: connectMock,
      requestImpl: requestMock,
    });
    const { ctx: ctx2 } = makeMockCtx({
      sessionCache: sessionCache2,
      sharedMetadataCache,
      connectImpl: connectMock,
      requestImpl: requestMock,
    });

    const userPromises = Promise.all([
      resolveCurrentUserId(ctx1),
      resolveCurrentUserId(ctx2),
    ]);
    const idPromises = Promise.all([
      resolveIdentityId(ctx1, 'Bob@Contoso.com'),
      resolveIdentityId(ctx2, '  bob@contoso.com  '),
    ]);

    resolveConnect({
      authenticatedUser: {
        id: '11111111-1111-4111-8111-111111111111',
        providerDisplayName: 'Alice',
      },
    });
    resolveRequest({
      status: 200,
      headers: {},
      data: {
        value: [
          {
            id: '22222222-2222-4222-8222-222222222222',
            providerDisplayName: 'Bob',
            properties: { Mail: { $value: 'bob@contoso.com' } },
          },
        ],
      },
    });

    const [user1, user2] = await userPromises;
    const [id1, id2] = await idPromises;
    sessionCache1.clear();
    sessionCache2.clear();

    assert.strictEqual(connectMock.mock.callCount(), 1);
    assert.strictEqual(requestMock.mock.callCount(), 1);
    assert.deepStrictEqual(user2, user1);
    assert.deepStrictEqual(id2, id1);
  });

  void it('isolates cached identities across distinct HttpCredentialCacheStore PAT and entra-obo partitions', async () => {
    const cacheStore = new HttpCredentialCacheStore();

    // Distinct PAT partitions
    const patA = cacheStore.createScopedHandles({
      personalAccessToken: 'pat-secret-a',
    }).sharedMetadataCache;
    const patB = cacheStore.createScopedHandles({
      personalAccessToken: 'pat-secret-b',
    }).sharedMetadataCache;

    const {
      ctx: patCtxA,
      connectMock: patConnectA,
      requestMock: patRequestA,
    } = makeMockCtx({
      sessionCache: new Map<string, unknown>(),
      sharedMetadataCache: patA,
      connectResult: {
        authenticatedUser: {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          providerDisplayName: 'PAT User A',
        },
      },
      identities: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          providerDisplayName: 'Reviewer A',
          properties: { Mail: { $value: 'reviewer@contoso.com' } },
        },
      ],
    });
    const {
      ctx: patCtxB,
      connectMock: patConnectB,
      requestMock: patRequestB,
    } = makeMockCtx({
      sessionCache: new Map<string, unknown>(),
      sharedMetadataCache: patB,
      connectResult: {
        authenticatedUser: {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          providerDisplayName: 'PAT User B',
        },
      },
      identities: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          providerDisplayName: 'Reviewer B',
          properties: { Mail: { $value: 'reviewer@contoso.com' } },
        },
      ],
    });

    const patUserA = await resolveCurrentUserId(patCtxA);
    const patUserB = await resolveCurrentUserId(patCtxB);
    const patReviewerA = await resolveIdentityId(
      patCtxA,
      'reviewer@contoso.com',
    );
    const patReviewerB = await resolveIdentityId(
      patCtxB,
      'reviewer@contoso.com',
    );

    assert.strictEqual(patUserA.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    assert.strictEqual(patUserB.id, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    assert.strictEqual(patReviewerA.id, '11111111-1111-4111-8111-111111111111');
    assert.strictEqual(patReviewerB.id, '22222222-2222-4222-8222-222222222222');
    assert.strictEqual(patConnectA.mock.callCount(), 1);
    assert.strictEqual(patConnectB.mock.callCount(), 1);
    assert.strictEqual(patRequestA.mock.callCount(), 1);
    assert.strictEqual(patRequestB.mock.callCount(), 1);

    // Distinct entra-obo partitions
    const makeFakeProvider = (label: string): AuthProvider => ({
      method: AuthenticationMethod.EntraObo,
      getAuthorizationHeader: () => Promise.resolve(`Bearer ${label}`),
      getBearerToken: () => Promise.resolve(label),
      createRequestHandler: () => Promise.reject(new Error('unused')),
    });
    const entraProviderA = makeFakeProvider('token-a');
    const entraProviderB = makeFakeProvider('token-b');

    const entraA = cacheStore.createScopedHandles({
      authProvider: entraProviderA,
      user: { tid: 'tenant-1', oid: 'user-1' },
    }).sharedMetadataCache;
    const entraB = cacheStore.createScopedHandles({
      authProvider: entraProviderB,
      user: { tid: 'tenant-1', oid: 'user-2' },
    }).sharedMetadataCache;

    const {
      ctx: entraCtxA,
      connectMock: entraConnectA,
      requestMock: entraRequestA,
    } = makeMockCtx({
      sessionCache: new Map<string, unknown>(),
      sharedMetadataCache: entraA,
      connectResult: {
        authenticatedUser: {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          providerDisplayName: 'Entra User 1',
        },
      },
      identities: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          providerDisplayName: 'Entra Reviewer 1',
          properties: { Mail: { $value: 'reviewer@contoso.com' } },
        },
      ],
    });
    const {
      ctx: entraCtxB,
      connectMock: entraConnectB,
      requestMock: entraRequestB,
    } = makeMockCtx({
      sessionCache: new Map<string, unknown>(),
      sharedMetadataCache: entraB,
      connectResult: {
        authenticatedUser: {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          providerDisplayName: 'Entra User 2',
        },
      },
      identities: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          providerDisplayName: 'Entra Reviewer 2',
          properties: { Mail: { $value: 'reviewer@contoso.com' } },
        },
      ],
    });

    const entraUserA = await resolveCurrentUserId(entraCtxA);
    const entraUserB = await resolveCurrentUserId(entraCtxB);
    const entraReviewerA = await resolveIdentityId(
      entraCtxA,
      'reviewer@contoso.com',
    );
    const entraReviewerB = await resolveIdentityId(
      entraCtxB,
      'reviewer@contoso.com',
    );

    assert.strictEqual(entraUserA.id, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    assert.strictEqual(entraUserB.id, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd');
    assert.strictEqual(
      entraReviewerA.id,
      '33333333-3333-4333-8333-333333333333',
    );
    assert.strictEqual(
      entraReviewerB.id,
      '44444444-4444-4444-8444-444444444444',
    );
    assert.strictEqual(entraConnectA.mock.callCount(), 1);
    assert.strictEqual(entraConnectB.mock.callCount(), 1);
    assert.strictEqual(entraRequestA.mock.callCount(), 1);
    assert.strictEqual(entraRequestB.mock.callCount(), 1);
  });

  void it('does not repopulate an evicted sharedMetadataCache store from an in-flight lookup', async () => {
    const cacheStore = new HttpCredentialCacheStore();
    const sharedMetadataCache = cacheStore.createScopedHandles({
      personalAccessToken: 'pat-eviction-test',
    }).sharedMetadataCache;

    let resolveConnect!: (value: unknown) => void;
    const connectDeferred = new Promise((resolve) => {
      resolveConnect = resolve;
    });
    let connectAttempt = 0;
    const connectMock = mock.fn(async () => {
      connectAttempt += 1;
      if (connectAttempt === 1) {
        return await connectDeferred;
      }
      return {
        authenticatedUser: {
          id: '22222222-2222-4222-8222-222222222222',
          providerDisplayName: 'Alice Fresh',
        },
      };
    });

    const { ctx: ctx1 } = makeMockCtx({
      sessionCache: new Map<string, unknown>(),
      sharedMetadataCache,
      connectImpl: connectMock,
    });

    const inFlight = resolveCurrentUserId(ctx1);
    // Clear the shared store while the first lookup is still in flight
    cacheStore.clear();

    resolveConnect({
      authenticatedUser: {
        id: '11111111-1111-4111-8111-111111111111',
        providerDisplayName: 'Alice Stale',
      },
    });
    const staleResult = await inFlight;
    assert.strictEqual(staleResult.id, '11111111-1111-4111-8111-111111111111');

    // Subsequent call must not see the stale entry and must re-fetch
    const { ctx: ctx2 } = makeMockCtx({
      sessionCache: new Map<string, unknown>(),
      sharedMetadataCache,
      connectImpl: connectMock,
    });
    const freshResult = await resolveCurrentUserId(ctx2);
    assert.strictEqual(freshResult.id, '22222222-2222-4222-8222-222222222222');
    assert.strictEqual(connectMock.mock.callCount(), 2);
  });

  void it('prefers sharedMetadataCache over sessionCache across separate stateless ToolContexts', async () => {
    const backing = new Map<string, unknown>();
    const sharedMetadataCache: SharedMetadataCacheHandle = {
      get: (key) => backing.get(key),
      set: (key, value) => {
        backing.set(key, value);
      },
      delete: (key) => backing.delete(key),
    };

    const connectImpl = mock.fn(async () => ({
      authenticatedUser: {
        id: '11111111-1111-4111-8111-111111111111',
        providerDisplayName: 'Alice',
        properties: { Account: { $value: 'alice@contoso.com' } },
      },
    }));
    const requestImpl = mock.fn(async () => ({
      status: 200,
      headers: {},
      data: {
        value: [
          {
            id: '22222222-2222-4222-8222-222222222222',
            providerDisplayName: 'Bob',
            properties: { Mail: { $value: 'bob@contoso.com' } },
          },
        ],
      },
    }));

    const sessionCache1 = new Map<string, unknown>();
    const sessionCache2 = new Map<string, unknown>();
    const { ctx: ctx1 } = makeMockCtx({
      sessionCache: sessionCache1,
      sharedMetadataCache,
      connectImpl,
      requestImpl,
    });
    const { ctx: ctx2 } = makeMockCtx({
      sessionCache: sessionCache2,
      sharedMetadataCache,
      connectImpl,
      requestImpl,
    });

    const user1 = await resolveCurrentUserId(ctx1);
    const user2 = await resolveCurrentUserId(ctx2);
    assert.deepStrictEqual(user2, user1);
    assert.strictEqual(connectImpl.mock.callCount(), 1);

    const id1 = await resolveIdentityId(ctx1, 'bob@contoso.com');
    const id2 = await resolveIdentityId(ctx2, 'BOB@CONTOSO.COM');
    assert.deepStrictEqual(id2, id1);
    assert.strictEqual(requestImpl.mock.callCount(), 1);

    assert.strictEqual(sessionCache1.size, 0);
    assert.strictEqual(sessionCache2.size, 0);
  });
});
