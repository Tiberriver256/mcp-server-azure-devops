import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { WebApi } from 'azure-devops-node-api';
import {
  AuthenticationMethod,
  createAuthProvider,
} from '../shared/auth/auth-factory.ts';
import type { AuthProvider } from '../shared/auth/auth-factory.ts';
import { EventEngine } from '../shared/events/event-engine.ts';
import { createAzureDevOpsSession } from '../shared/session/azure-devops-session.ts';
import type {
  CreateSessionOptions,
  ToolContext,
} from '../shared/session/azure-devops-session.ts';
import type { AzureDevOpsConfig } from '../shared/types/index.ts';
import { createHttpServerFactory } from './http-server-factory.ts';

function createStubServer(): Server {
  return new Server(
    { name: 'test', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
}

void describe('createHttpServerFactory shared AuthProvider and WebApi caching', () => {
  for (const authMethod of [
    AuthenticationMethod.AzureIdentity,
    AuthenticationMethod.AzureCli,
    AuthenticationMethod.PersonalAccessToken,
  ]) {
    void it(`reuses 1 AuthProvider and 1 WebApi per org across 10 sequential stateless requests (${authMethod})`, async () => {
      const sharedEventEngine = new EventEngine({
        bufferSize: 16,
        pollIntervalMs: 60_000,
      });
      try {
        const createdProviders = new Set<AuthProvider>();
        let providerFactoryCalls = 0;
        const getToken = mock.fn(() =>
          Promise.resolve({
            token: `token-${authMethod}`,
            expiresOnTimestamp: Date.now() + 30 * 60 * 1000,
          }),
        );
        const stubCreateAuthProvider: typeof createAuthProvider = (cfg) => {
          providerFactoryCalls += 1;
          const provider = createAuthProvider(cfg, {
            loadAzureIdentity: () =>
              Promise.resolve({
                DefaultAzureCredential: class {
                  getToken = getToken;
                },
                AzureCliCredential: class {
                  getToken = getToken;
                },
              }),
          });
          createdProviders.add(provider);
          return provider;
        };

        let webApiFactoryCalls = 0;
        const createdApis = new Map<string, WebApi>();
        const sessions: ToolContext[] = [];

        const factory = createHttpServerFactory(
          {
            organizationUrl: 'https://dev.azure.com/contoso',
            authMethod,
            ...(authMethod === AuthenticationMethod.PersonalAccessToken
              ? { personalAccessToken: 'global-pat' }
              : {}),
          },
          {
            allowPerRequestPat: false,
            eventBufferSize: 16,
            eventPollIntervalMs: 60_000,
          },
          sharedEventEngine,
          (cfg: AzureDevOpsConfig, sessionDeps?: CreateSessionOptions) => {
            const session = createAzureDevOpsSession(cfg, {
              ...sessionDeps,
              webApiFactory: (url, provider) => {
                assert.equal(createdProviders.has(provider), true);
                webApiFactoryCalls += 1;
                const api = {
                  serverUrl: `${url}#${webApiFactoryCalls}`,
                } as WebApi;
                createdApis.set(url, api);
                return Promise.resolve(api);
              },
            });
            sessions.push(session);
            return createStubServer();
          },
          { createAuthProvider: stubCreateAuthProvider },
        );

        const seenDefaultApis = new Set<WebApi>();
        const seenOtherOrgApis = new Set<WebApi>();
        for (let i = 0; i < 10; i += 1) {
          const { server, cleanup } = factory({ disabledTools: [] });
          const session = sessions.at(-1);
          assert.ok(session);
          seenDefaultApis.add(await session.getWebApi());
          seenOtherOrgApis.add(await session.getWebApi('fabrikam'));
          await server.close();
          await cleanup?.();
        }

        assert.equal(providerFactoryCalls, 1);
        assert.equal(createdProviders.size, 1);
        assert.equal(webApiFactoryCalls, 2);
        assert.equal(seenDefaultApis.size, 1);
        assert.equal(seenOtherOrgApis.size, 1);
        if (authMethod !== AuthenticationMethod.PersonalAccessToken) {
          assert.equal(getToken.mock.callCount(), 1);
        }
      } finally {
        sharedEventEngine.close();
      }
    });
  }

  void it('caches identical per-request PATs, isolates distinct PATs, and bounds cache capacity', async () => {
    const sharedEventEngine = new EventEngine({
      bufferSize: 16,
      pollIntervalMs: 60_000,
    });
    try {
      const seenSessions: ToolContext[] = [];
      let webApiFactoryCalls = 0;
      const factory = createHttpServerFactory(
        {
          organizationUrl: 'https://dev.azure.com/contoso',
          authMethod: AuthenticationMethod.PersonalAccessToken,
          personalAccessToken: 'global-pat',
        },
        {
          allowPerRequestPat: true,
          eventBufferSize: 16,
          eventPollIntervalMs: 60_000,
        },
        sharedEventEngine,
        (cfg: AzureDevOpsConfig, sessionDeps?: CreateSessionOptions) => {
          // Per-request PAT must never receive the global shared AuthProvider.
          assert.equal(sessionDeps?.authProvider, undefined);
          const session = createAzureDevOpsSession(cfg, {
            ...sessionDeps,
            webApiFactory: (url) => {
              webApiFactoryCalls += 1;
              return Promise.resolve({
                serverUrl: `${url}#${webApiFactoryCalls}`,
              } as WebApi);
            },
          });
          seenSessions.push(session);
          return createStubServer();
        },
        { patWebApiCacheMaxEntries: 2 },
      );

      const callWithPat = async (pat: string): Promise<WebApi> => {
        const { server, cleanup } = factory({
          disabledTools: [],
          personalAccessToken: pat,
        });
        const session = seenSessions.at(-1);
        assert.ok(session);
        const api = await session.getWebApi();
        await server.close();
        await cleanup?.();
        return api;
      };

      const apiA1 = await callWithPat('pat-secret-alpha');
      const apiA2 = await callWithPat('pat-secret-alpha');
      const apiB1 = await callWithPat('pat-secret-beta');
      const apiB2 = await callWithPat('pat-secret-beta');

      assert.equal(apiA1, apiA2, 'identical PAT must hit cache');
      assert.equal(apiB1, apiB2, 'identical PAT must hit cache');
      assert.notEqual(apiA1, apiB1, 'distinct PATs must never share WebApi');
      assert.equal(webApiFactoryCalls, 2);

      // Third distinct PAT exceeds maxEntries=2 and evicts LRU (pat-secret-alpha).
      const apiC1 = await callWithPat('pat-secret-gamma');
      assert.notEqual(apiC1, apiA1);
      assert.notEqual(apiC1, apiB1);
      assert.equal(webApiFactoryCalls, 3);

      // Beta is still cached; alpha was evicted and must re-create.
      assert.equal(await callWithPat('pat-secret-beta'), apiB1);
      assert.equal(webApiFactoryCalls, 3);

      const apiA3 = await callWithPat('pat-secret-alpha');
      assert.notEqual(apiA3, apiA1);
      assert.equal(webApiFactoryCalls, 4);
    } finally {
      sharedEventEngine.close();
    }
  });

  void it('evicts failed WebApi initialization so the next stateless request recovers', async () => {
    const sharedEventEngine = new EventEngine({
      bufferSize: 16,
      pollIntervalMs: 60_000,
    });
    try {
      const seenSessions: ToolContext[] = [];
      let attempt = 0;
      const recoveredApi = {
        serverUrl: 'https://dev.azure.com/contoso',
      } as WebApi;

      const factory = createHttpServerFactory(
        {
          organizationUrl: 'https://dev.azure.com/contoso',
          authMethod: AuthenticationMethod.PersonalAccessToken,
          personalAccessToken: 'global-pat',
        },
        {
          allowPerRequestPat: false,
          eventBufferSize: 16,
          eventPollIntervalMs: 60_000,
        },
        sharedEventEngine,
        (cfg: AzureDevOpsConfig, sessionDeps?: CreateSessionOptions) => {
          const session = createAzureDevOpsSession(cfg, {
            ...sessionDeps,
            webApiFactory: () => {
              attempt += 1;
              if (attempt === 1) {
                return Promise.reject(new Error('transient ADO outage'));
              }
              return Promise.resolve(recoveredApi);
            },
          });
          seenSessions.push(session);
          return createStubServer();
        },
      );

      const first = factory({ disabledTools: [] });
      await assert.rejects(
        () => seenSessions.at(-1)!.getWebApi(),
        /transient ADO outage/,
      );
      await first.server.close();
      await first.cleanup?.();

      const second = factory({ disabledTools: [] });
      assert.equal(await seenSessions.at(-1)!.getWebApi(), recoveredApi);
      await second.server.close();
      await second.cleanup?.();

      const third = factory({ disabledTools: [] });
      assert.equal(await seenSessions.at(-1)!.getWebApi(), recoveredApi);
      await third.server.close();
      await third.cleanup?.();

      assert.equal(attempt, 2);
    } finally {
      sharedEventEngine.close();
    }
  });
});
