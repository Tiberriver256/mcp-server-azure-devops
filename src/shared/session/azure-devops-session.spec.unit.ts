import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../auth/auth-factory.ts';
import type { AuthProvider } from '../auth/auth-factory.ts';
import { createAzureDevOpsSession } from './azure-devops-session.ts';
import { BoundedLruMap } from './bounded-cache.ts';

function makeStubAuthProvider(): AuthProvider {
  return {
    method: AuthenticationMethod.PersonalAccessToken,
    getAuthorizationHeader: async () => 'Basic stub',
    getBearerToken: async () => 'stub-token',
    getCredential: () => undefined,
  } as unknown as AuthProvider;
}

void describe('createAzureDevOpsSession bounded caches', () => {
  void it('bounds sessionCache size and evicts least-recently-used entries', () => {
    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
      },
      {
        authProvider: makeStubAuthProvider(),
        maxSessionCacheEntries: 3,
      },
    );

    assert.ok(session.sessionCache);
    assert.strictEqual(
      Object.prototype.toString.call(session.sessionCache),
      '[object Map]',
    );
    assert.strictEqual(
      Object.getPrototypeOf(session.sessionCache),
      BoundedLruMap.prototype,
    );

    session.sessionCache.set('layout:1', { sections: [] });
    session.sessionCache.set('layout:2', { sections: [] });
    session.sessionCache.set('layout:3', { sections: [] });

    // Touch layout:1 so layout:2 becomes the oldest entry
    assert.ok(session.sessionCache.get('layout:1'));

    session.sessionCache.set('layout:4', { sections: [] });
    assert.strictEqual(session.sessionCache.size, 3);
    assert.strictEqual(session.sessionCache.has('layout:2'), false);
    assert.strictEqual(session.sessionCache.has('layout:1'), true);
    assert.strictEqual(session.sessionCache.has('layout:3'), true);
    assert.strictEqual(session.sessionCache.has('layout:4'), true);

    for (let i = 0; i < 50; i += 1) {
      session.sessionCache.set(`bulk:${i}`, { value: i });
      assert.ok(session.sessionCache.size <= 3);
    }
  });

  void it('prunes expired TTL entries in sessionCache on read and before evicting live entries', () => {
    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
      },
      {
        authProvider: makeStubAuthProvider(),
        maxSessionCacheEntries: 3,
      },
    );

    assert.ok(session.sessionCache);

    const now = Date.now();
    session.sessionCache.set('live-layout', { sections: ['overview'] });
    session.sessionCache.set('stale-completion', {
      candidates: ['old-repo'],
      expiresAtMs: now - 1,
    });
    session.sessionCache.set('fresh-completion', {
      candidates: ['new-repo'],
      expiresAtMs: now + 60_000,
    });

    // Adding a 4th entry should prune stale-completion instead of evicting live-layout
    session.sessionCache.set('another-layout', { sections: ['details'] });
    assert.strictEqual(session.sessionCache.size, 3);
    assert.strictEqual(session.sessionCache.has('stale-completion'), false);
    assert.strictEqual(session.sessionCache.has('live-layout'), true);
    assert.strictEqual(session.sessionCache.has('fresh-completion'), true);
    assert.strictEqual(session.sessionCache.has('another-layout'), true);

    // Expired entries are also deleted on direct read
    session.sessionCache.set('expired-on-read', {
      candidates: ['stale'],
      expiresAtMs: now - 10,
    });
    assert.strictEqual(session.sessionCache.get('expired-on-read'), undefined);
    assert.strictEqual(session.sessionCache.size, 2);
  });

  void it('bounds webApiCache entries with LRU eviction across organizations', async () => {
    const createdUrls: string[] = [];
    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org-a',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
      },
      {
        authProvider: makeStubAuthProvider(),
        maxWebApiEntries: 2,
        webApiFactory: async (url) => {
          createdUrls.push(url);
          return { serverUrl: url } as unknown as WebApi;
        },
      },
    );

    const apiA1 = await session.getWebApi();
    const apiB1 = await session.getWebApi('org-b');
    // Touch org-a so org-b becomes least-recently-used
    const apiA2 = await session.getWebApi();
    assert.strictEqual(apiA2, apiA1);

    // Connecting to org-c should evict org-b while keeping org-a cached
    await session.getWebApi('org-c');
    const apiA3 = await session.getWebApi();
    assert.strictEqual(apiA3, apiA1);

    // Re-requesting org-b must construct a fresh WebApi instance
    const apiB2 = await session.getWebApi('org-b');
    assert.notStrictEqual(apiB2, apiB1);
    assert.deepStrictEqual(createdUrls, [
      'https://dev.azure.com/org-a',
      'https://dev.azure.com/org-b',
      'https://dev.azure.com/org-c',
      'https://dev.azure.com/org-b',
    ]);
  });

  void it('recovers after getWebApi failure and does not evict a newer replacement promise', async () => {
    let rejectFirstOrgA!: (err: Error) => void;
    let orgACalls = 0;

    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org-a',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
      },
      {
        authProvider: makeStubAuthProvider(),
        maxWebApiEntries: 1,
        webApiFactory: async (url) => {
          if (url === 'https://dev.azure.com/org-a') {
            orgACalls += 1;
            if (orgACalls === 1) {
              return await new Promise<WebApi>((_resolve, reject) => {
                rejectFirstOrgA = reject;
              });
            }
            return { serverUrl: `${url}#${orgACalls}` } as unknown as WebApi;
          }
          return { serverUrl: url } as unknown as WebApi;
        },
      },
    );

    // Start slow call for org-a
    const firstOrgAPromise = session.getWebApi();

    // Evict org-a by requesting org-b (capacity is 1)
    await session.getWebApi('org-b');

    // Request org-a again, which succeeds and populates the cache with a newer promise
    const secondOrgA = await session.getWebApi();
    assert.strictEqual(
      (secondOrgA as unknown as { serverUrl: string }).serverUrl,
      'https://dev.azure.com/org-a#2',
    );

    // Now the evicted first org-a promise rejects; it must NOT delete the newer cached entry
    rejectFirstOrgA(new Error('transient connection failure'));
    await assert.rejects(firstOrgAPromise, /transient connection failure/);

    const cachedOrgA = await session.getWebApi();
    assert.strictEqual(cachedOrgA, secondOrgA);
    assert.strictEqual(orgACalls, 2);
  });

  void it('evicts a failed getWebApi promise so the next call retries cleanly', async () => {
    let attempts = 0;
    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org-a',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
      },
      {
        authProvider: makeStubAuthProvider(),
        webApiFactory: async (url) => {
          attempts += 1;
          if (attempts === 1) {
            throw new Error('temporary outage');
          }
          return { serverUrl: url } as unknown as WebApi;
        },
      },
    );

    await assert.rejects(() => session.getWebApi(), /temporary outage/);
    const recovered = await session.getWebApi();
    assert.strictEqual(
      (recovered as unknown as { serverUrl: string }).serverUrl,
      'https://dev.azure.com/org-a',
    );
    assert.strictEqual(attempts, 2);
  });

  void it('rejects non-positive or non-integer cache capacity options', () => {
    const baseConfig = {
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat',
    };

    assert.throws(
      () => createAzureDevOpsSession(baseConfig, { maxWebApiEntries: 0 }),
      RangeError,
    );
    assert.throws(
      () => createAzureDevOpsSession(baseConfig, { maxSessionCacheEntries: 0 }),
      RangeError,
    );
    assert.throws(
      () =>
        createAzureDevOpsSession(baseConfig, { maxSessionCacheEntries: 2.5 }),
      RangeError,
    );
  });
});
