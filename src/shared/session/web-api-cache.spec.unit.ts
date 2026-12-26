import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AuthenticationMethod,
  createAuthProvider,
} from '../auth/auth-factory.ts';
import type { AuthProvider } from '../auth/auth-factory.ts';
import { createAzureDevOpsSession } from './azure-devops-session.ts';
import {
  BoundedWebApiCache,
  normalizeWebApiCacheUrl,
} from './web-api-cache.ts';

function fakeApi(label: string): WebApi {
  return { serverUrl: label } as WebApi;
}

void describe('BoundedWebApiCache', () => {
  void it('normalizes trailing slashes and host casing for cache keys', () => {
    assert.equal(
      normalizeWebApiCacheUrl('https://DEV.AZURE.COM/MyOrg/'),
      'https://dev.azure.com/MyOrg',
    );
    assert.equal(
      normalizeWebApiCacheUrl('  https://dev.azure.com/MyOrg///  '),
      'https://dev.azure.com/MyOrg',
    );

    const cache = new BoundedWebApiCache({ maxEntries: 4, ttlMs: 60_000 });
    const pending = Promise.resolve(fakeApi('org'));
    cache.set('https://DEV.AZURE.COM/MyOrg/', pending);
    assert.equal(cache.get('https://dev.azure.com/MyOrg'), pending);
    assert.equal(cache.size, 1);
  });

  void it('evicts least-recently-used entries when capacity is exceeded', () => {
    const cache = new BoundedWebApiCache({ maxEntries: 2, ttlMs: 60_000 });
    const p1 = Promise.resolve(fakeApi('org1'));
    const p2 = Promise.resolve(fakeApi('org2'));
    const p3 = Promise.resolve(fakeApi('org3'));

    cache.set('https://dev.azure.com/org1', p1);
    cache.set('https://dev.azure.com/org2', p2);
    // Access org1 to make org2 the least-recently-used entry.
    assert.equal(cache.get('https://dev.azure.com/org1'), p1);

    cache.set('https://dev.azure.com/org3', p3);
    assert.equal(cache.size, 2);
    assert.equal(cache.get('https://dev.azure.com/org1'), p1);
    assert.equal(cache.get('https://dev.azure.com/org2'), undefined);
    assert.equal(cache.get('https://dev.azure.com/org3'), p3);
  });

  void it('evicts expired entries on get and sweeps expired entries before LRU eviction', () => {
    let clock = 1_000;
    const cache = new BoundedWebApiCache({
      maxEntries: 2,
      ttlMs: 5_000,
      now: () => clock,
    });
    const p1 = Promise.resolve(fakeApi('org1'));
    const p2 = Promise.resolve(fakeApi('org2'));
    const p3 = Promise.resolve(fakeApi('org3'));

    cache.set('https://dev.azure.com/org1', p1);
    clock += 3_000;
    cache.set('https://dev.azure.com/org2', p2);

    // Advance past org1 TTL (6_000) while org2 is still valid (9_000).
    clock += 2_500;
    cache.set('https://dev.azure.com/org3', p3);

    assert.equal(cache.size, 2);
    assert.equal(cache.get('https://dev.azure.com/org1'), undefined);
    assert.equal(cache.get('https://dev.azure.com/org2'), p2);
    assert.equal(cache.get('https://dev.azure.com/org3'), p3);

    // Advance past org2 and org3 TTL.
    clock += 6_000;
    assert.equal(cache.get('https://dev.azure.com/org2'), undefined);
    assert.equal(cache.get('https://dev.azure.com/org3'), undefined);
    assert.equal(cache.size, 0);
  });

  void it('isolates scoped views while sharing one bounded entry pool', () => {
    const cache = new BoundedWebApiCache({ maxEntries: 2, ttlMs: 60_000 });
    const scopeA = cache.scope('hash-a');
    const scopeB = cache.scope('hash-b');
    const scopeC = cache.scope('hash-c');

    const apiA = Promise.resolve(fakeApi('a'));
    const apiB = Promise.resolve(fakeApi('b'));
    const apiC = Promise.resolve(fakeApi('c'));

    scopeA.set('https://dev.azure.com/org', apiA);
    scopeB.set('https://dev.azure.com/org', apiB);

    assert.equal(scopeA.get('https://dev.azure.com/org'), apiA);
    assert.equal(scopeB.get('https://dev.azure.com/org'), apiB);
    assert.equal(cache.size, 2);

    // Inserting under scopeC evicts the LRU entry (scopeB, since scopeA was accessed after? No, scopeB was accessed last -> scopeA is LRU).
    scopeC.set('https://dev.azure.com/org', apiC);
    assert.equal(cache.size, 2);
    assert.equal(scopeA.get('https://dev.azure.com/org'), undefined);
    assert.equal(scopeB.get('https://dev.azure.com/org'), apiB);
    assert.equal(scopeC.get('https://dev.azure.com/org'), apiC);
  });

  void it('only deletes matching promise when expected is provided', () => {
    const cache = new BoundedWebApiCache({ maxEntries: 4, ttlMs: 60_000 });
    const p1 = Promise.resolve(fakeApi('v1'));
    const p2 = Promise.resolve(fakeApi('v2'));

    cache.set('https://dev.azure.com/org', p1);
    cache.set('https://dev.azure.com/org', p2);
    cache.delete('https://dev.azure.com/org', p1);

    assert.equal(cache.get('https://dev.azure.com/org'), p2);
    cache.delete('https://dev.azure.com/org', p2);
    assert.equal(cache.get('https://dev.azure.com/org'), undefined);
  });
});

void describe('createAzureDevOpsSession with injected shared WebApiCache', () => {
  void it('reuses cached WebApi across sessions, deduplicates concurrent calls, and checks token freshness', async () => {
    const sharedCache = new BoundedWebApiCache({
      maxEntries: 8,
      ttlMs: 60_000,
    });
    const getToken = mock.fn(() =>
      Promise.resolve({
        token: 'entra-token-1',
        expiresOnTimestamp: Date.now() + 30 * 60 * 1000,
      }),
    );
    const sharedProvider = createAuthProvider(
      {
        method: AuthenticationMethod.AzureIdentity,
        organizationUrl: 'https://dev.azure.com/org',
      },
      {
        loadAzureIdentity: () =>
          Promise.resolve({
            DefaultAzureCredential: class {
              getToken = getToken;
            },
            AzureCliCredential: class {
              getToken = getToken;
            },
          }),
      },
    );

    let releaseFactory!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFactory = resolve;
    });
    const api = fakeApi('https://dev.azure.com/org');
    const webApiFactory = mock.fn(async () => {
      await gate;
      return api;
    });

    const session1 = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.AzureIdentity,
      },
      {
        authProvider: sharedProvider,
        webApiCache: sharedCache,
        webApiFactory,
      },
    );
    const session2 = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org/',
        authMethod: AuthenticationMethod.AzureIdentity,
      },
      {
        authProvider: sharedProvider,
        webApiCache: sharedCache,
        webApiFactory,
      },
    );

    const p1 = session1.getWebApi();
    const p2 = session2.getWebApi();
    releaseFactory();
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1, api);
    assert.equal(r2, api);
    assert.equal(webApiFactory.mock.callCount(), 1);
    assert.equal(getToken.mock.callCount(), 1);
  });

  void it('evicts rejected promises from shared cache so subsequent sessions recover', async () => {
    const sharedCache = new BoundedWebApiCache({
      maxEntries: 8,
      ttlMs: 60_000,
    });
    const api = fakeApi('https://dev.azure.com/org');
    let attempt = 0;
    const webApiFactory = mock.fn(() => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new Error('transient location failure'));
      }
      return Promise.resolve(api);
    });

    const provider: AuthProvider = {
      method: AuthenticationMethod.PersonalAccessToken,
      getAuthorizationHeader: () => Promise.resolve('Basic cGF0'),
      getBearerToken: () => Promise.reject(new Error('unused')),
      createRequestHandler: () => Promise.reject(new Error('unused')),
    };

    const s1 = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-1',
      },
      { authProvider: provider, webApiCache: sharedCache, webApiFactory },
    );
    await assert.rejects(() => s1.getWebApi(), /transient location failure/);
    assert.equal(sharedCache.size, 0);

    const s2 = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-1',
      },
      { authProvider: provider, webApiCache: sharedCache, webApiFactory },
    );
    assert.equal(await s2.getWebApi(), api);
    assert.equal(webApiFactory.mock.callCount(), 2);
    assert.equal(sharedCache.size, 1);
  });
});
