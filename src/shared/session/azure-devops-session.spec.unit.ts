import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, mock } from 'node:test';
import { WebApi, getPersonalAccessTokenHandler } from 'azure-devops-node-api';
import type { IRequestHandler } from 'azure-devops-node-api/interfaces/common/VsoBaseInterfaces.js';
import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import { AuthenticationMethod } from '../auth/auth-factory.ts';
import type { AuthProvider } from '../auth/auth-factory.ts';
import {
  createAzureDevOpsSession,
  disposeAzureDevOpsSession,
} from './azure-devops-session.ts';
import { BoundedLruMap } from './bounded-cache.ts';

function makeStubAuthProvider(): AuthProvider {
  return {
    method: AuthenticationMethod.PersonalAccessToken,
    getAuthorizationHeader: async () => 'Basic stub',
    getBearerToken: async () => 'stub-token',
    getCredential: () => undefined,
  } as unknown as AuthProvider;
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

void describe('createAzureDevOpsSession sub-client memoization', () => {
  void it('memoizes zero-argument get*Api() calls on the same session and returns the exact same instance', async () => {
    let createdCount = 0;
    const getGitApi = mock.fn(() => {
      createdCount += 1;
      return Promise.resolve({
        id: `git-${createdCount}`,
      } as unknown as IGitApi);
    });
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/myorg',
      getGitApi,
    } as unknown as WebApi;

    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/myorg',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      { webApiFactory: () => Promise.resolve(mockWebApi) },
    );

    const connection = await session.getWebApi();
    const first = await connection.getGitApi();
    const second = await connection.getGitApi();

    assert.strictEqual(first, second);
    assert.strictEqual(getGitApi.mock.callCount(), 1);
  });

  void it('deduplicates concurrent in-flight get*Api() calls on a cold session', async () => {
    const deferred = createDeferred<IGitApi>();
    const gitApi = { id: 'git-single' } as unknown as IGitApi;
    const getGitApi = mock.fn(() => deferred.promise);
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/myorg',
      getGitApi,
    } as unknown as WebApi;

    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/myorg',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      { webApiFactory: () => Promise.resolve(mockWebApi) },
    );

    const connection = await session.getWebApi();
    const p1 = connection.getGitApi();
    const p2 = connection.getGitApi();
    const p3 = connection.getGitApi();

    assert.strictEqual(getGitApi.mock.callCount(), 1);
    deferred.resolve(gitApi);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.strictEqual(r1, gitApi);
    assert.strictEqual(r2, gitApi);
    assert.strictEqual(r3, gitApi);
  });

  void it('evicts rejected get*Api() promises so a subsequent call retries and succeeds', async () => {
    let attempt = 0;
    const gitApi = { id: 'git-recovered' } as unknown as IGitApi;
    const getGitApi = mock.fn(() => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new Error('transient discovery failure'));
      }
      return Promise.resolve(gitApi);
    });
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/myorg',
      getGitApi,
    } as unknown as WebApi;

    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/myorg',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      { webApiFactory: () => Promise.resolve(mockWebApi) },
    );

    const connection = await session.getWebApi();
    await assert.rejects(
      () => connection.getGitApi(),
      /transient discovery failure/,
    );

    const recovered = await connection.getGitApi();
    const cached = await connection.getGitApi();
    assert.strictEqual(recovered, gitApi);
    assert.strictEqual(cached, gitApi);
    assert.strictEqual(getGitApi.mock.callCount(), 2);
  });

  void it('bypasses cache when custom arguments (serverUrl or handlers) are passed', async () => {
    let counter = 0;
    const getGitApi = mock.fn(
      (serverUrl?: string, handlers?: IRequestHandler[]) => {
        counter += 1;
        return Promise.resolve({
          id: counter,
          serverUrl,
          handlers,
        } as unknown as IGitApi);
      },
    );
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/myorg',
      getGitApi,
    } as unknown as WebApi;

    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/myorg',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      { webApiFactory: () => Promise.resolve(mockWebApi) },
    );

    const connection = await session.getWebApi();
    const defaultClient = await connection.getGitApi();
    const customUrlClient1 = await connection.getGitApi(
      'https://dev.azure.com/other',
    );
    const customUrlClient2 = await connection.getGitApi(
      'https://dev.azure.com/other',
    );
    const customHandlerClient = await connection.getGitApi(undefined, [
      {} as IRequestHandler,
    ]);
    const defaultClientAgain = await connection.getGitApi();

    assert.strictEqual(defaultClient, defaultClientAgain);
    assert.notStrictEqual(customUrlClient1, defaultClient);
    assert.notStrictEqual(customUrlClient1, customUrlClient2);
    assert.notStrictEqual(customHandlerClient, defaultClient);
    assert.strictEqual(getGitApi.mock.callCount(), 4);
    assert.strictEqual(
      getGitApi.mock.calls[1]?.arguments[0],
      'https://dev.azure.com/other',
    );
  });

  void it('isolates sub-client caches across different organizationId values', async () => {
    const createdByOrg = new Map<string, number>();
    const webApiFactory = mock.fn((orgUrl: string) => {
      const api = {
        serverUrl: orgUrl,
        getGitApi: mock.fn(() => {
          const count = (createdByOrg.get(orgUrl) ?? 0) + 1;
          createdByOrg.set(orgUrl, count);
          return Promise.resolve({
            orgUrl,
            count,
          } as unknown as IGitApi);
        }),
      } as unknown as WebApi;
      return Promise.resolve(api);
    });

    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org-a',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      { webApiFactory },
    );

    const connA = await session.getWebApi();
    const connB = await session.getWebApi('org-b');

    const gitA1 = await connA.getGitApi();
    const gitA2 = await connA.getGitApi();
    const gitB1 = await connB.getGitApi();
    const gitB2 = await connB.getGitApi();

    assert.strictEqual(gitA1, gitA2);
    assert.strictEqual(gitB1, gitB2);
    assert.notStrictEqual(gitA1, gitB1);
    assert.strictEqual(createdByOrg.get('https://dev.azure.com/org-a'), 1);
    assert.strictEqual(createdByOrg.get('https://dev.azure.com/org-b'), 1);
  });

  void it('preserves instanceof checks and binds non-get*Api methods to the underlying target', async () => {
    class CustomWebApi {
      readonly serverUrl = 'https://dev.azure.com/myorg';
      #secret = 'bound-private-state';

      readSecret(): string {
        return this.#secret;
      }

      getGitApi(): Promise<IGitApi> {
        return Promise.resolve({} as IGitApi);
      }
    }

    const rawApi = new CustomWebApi();
    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/myorg',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      { webApiFactory: () => Promise.resolve(rawApi as unknown as WebApi) },
    );

    const connection = await session.getWebApi();
    assert.strictEqual(
      Object.getPrototypeOf(connection),
      CustomWebApi.prototype,
    );
    assert.strictEqual(connection.serverUrl, 'https://dev.azure.com/myorg');

    const detachedRead = (connection as unknown as CustomWebApi).readSecret;
    assert.strictEqual(detachedRead(), 'bound-private-state');
  });

  void it('disposes cached WebApi and sub-client HTTP agents via disposeAzureDevOpsSession', async () => {
    const webApiRestDispose = mock.fn();
    const gitHttpDispose = mock.fn();
    const gitRestDispose = mock.fn();

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/myorg',
      rest: { client: { dispose: webApiRestDispose } },
      getGitApi: mock.fn(() =>
        Promise.resolve({
          http: { dispose: gitHttpDispose },
          rest: { client: { dispose: gitRestDispose } },
        } as unknown as IGitApi),
      ),
    } as unknown as WebApi;

    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/myorg',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      { webApiFactory: () => Promise.resolve(mockWebApi) },
    );

    const connection = await session.getWebApi();
    await connection.getGitApi();

    disposeAzureDevOpsSession(session);
    // Allow microtasks from pending.then(...) disposal to settle
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    assert.strictEqual(webApiRestDispose.mock.callCount(), 1);
    assert.strictEqual(gitHttpDispose.mock.callCount(), 1);
    assert.strictEqual(gitRestDispose.mock.callCount(), 1);
  });

  void it('does not dispose shared WebApi agents on disposeAzureDevOpsSession when webApiCache is injected', async () => {
    const webApiRestDispose = mock.fn();
    const gitHttpDispose = mock.fn();
    const sharedCache = new Map<string, Promise<WebApi>>();

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/myorg',
      rest: { client: { dispose: webApiRestDispose } },
      getGitApi: mock.fn(() =>
        Promise.resolve({
          http: { dispose: gitHttpDispose },
        } as unknown as IGitApi),
      ),
    } as unknown as WebApi;

    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/myorg',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      {
        webApiCache: sharedCache,
        webApiFactory: () => Promise.resolve(mockWebApi),
      },
    );

    const connection = await session.getWebApi();
    await connection.getGitApi();

    disposeAzureDevOpsSession(session);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    assert.strictEqual(webApiRestDispose.mock.callCount(), 0);
    assert.strictEqual(gitHttpDispose.mock.callCount(), 0);
    assert.strictEqual(sharedCache.size, 1);
  });

  void it('eliminates repeat OPTIONS /_apis/{area} discovery requests and reuses keep-alive connections with real WebApi', async () => {
    let optionsGitCount = 0;
    let getReposCount = 0;
    let tcpConnections = 0;

    const server = http.createServer((req, res) => {
      const url = req.url ?? '';
      if (req.method === 'OPTIONS' && url.includes('/_apis/Location')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            count: 1,
            value: [
              {
                id: 'e81700f7-3be2-46de-8624-2eb35882fcaa',
                area: 'Location',
                resourceName: 'ResourceAreas',
                routeTemplate: '_apis/ResourceAreas/{areaId}',
                resourceVersion: 1,
                minVersion: '1.0',
                maxVersion: '7.1',
                releasedVersion: '7.1',
              },
            ],
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.includes('/_apis/ResourceAreas')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ count: 0, value: [] }));
        return;
      }

      if (req.method === 'OPTIONS' && url.includes('/_apis/git')) {
        optionsGitCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            count: 1,
            value: [
              {
                id: '225f7195-f9c7-4d14-ab28-a83f7ff77e1f',
                area: 'git',
                resourceName: 'repositories',
                routeTemplate:
                  '{project}/_apis/{area}/{resource}/{repositoryId}',
                resourceVersion: 1,
                minVersion: '1.0',
                maxVersion: '7.1',
                releasedVersion: '7.1',
              },
            ],
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.includes('/_apis/git/repositories')) {
        getReposCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            count: 1,
            value: [{ id: 'repo-1', name: 'my-repo' }],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.on('connection', () => {
      tcpConnections += 1;
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}/tfs/DefaultCollection`;

    const session = createAzureDevOpsSession(
      {
        organizationUrl: baseUrl,
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
      },
      {
        webApiFactory: (orgUrl) =>
          Promise.resolve(
            new WebApi(orgUrl, getPersonalAccessTokenHandler('test-pat'), {
              keepAlive: true,
            }),
          ),
      },
    );

    try {
      // Cold invocation: triggers one OPTIONS /_apis/git discovery + GET repositories
      const conn1 = await session.getWebApi();
      const git1 = await conn1.getGitApi();
      const repos1 = await git1.getRepositories('MyProject');
      assert.strictEqual(repos1.length, 1);
      assert.strictEqual(optionsGitCount, 1);
      assert.strictEqual(getReposCount, 1);

      const connectionsAfterWarmup = tcpConnections;

      // Subsequent sequential + concurrent invocations: zero additional OPTIONS /_apis/git calls
      const conn2 = await session.getWebApi();
      const [git2, git3] = await Promise.all([
        conn2.getGitApi(),
        conn2.getGitApi(),
      ]);
      assert.strictEqual(git2, git1);
      assert.strictEqual(git3, git1);

      const repos2 = await git2.getRepositories('MyProject');
      const repos3 = await git3.getRepositories('MyProject');
      assert.strictEqual(repos2.length, 1);
      assert.strictEqual(repos3.length, 1);

      assert.strictEqual(
        optionsGitCount,
        1,
        'warmed session must issue zero additional OPTIONS /_apis/git requests',
      );
      assert.strictEqual(getReposCount, 3);
      assert.strictEqual(
        tcpConnections,
        connectionsAfterWarmup,
        'reused keep-alive sub-client must not open new TCP connections on sequential requests',
      );
    } finally {
      disposeAzureDevOpsSession(session);
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  });
});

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
