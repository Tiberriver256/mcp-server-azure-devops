import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CompleteResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { WebApi } from 'azure-devops-node-api';
import { createAzureDevOpsServer } from '../../../server.ts';
import { getAnalyticsSchema } from '../../../features/analytics/get-analytics-schema/feature.ts';
import { getWorkItemType } from '../../../features/work-items/get-work-item-type/feature.ts';
import { HttpCredentialCacheStore } from '../../../transport/http-credential-cache.ts';
import { AuthenticationMethod } from '../../auth/index.ts';
import type { AuthProvider } from '../../auth/index.ts';
import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '../../http/http-client.ts';
import { createAzureDevOpsSession } from '../../session/azure-devops-session.ts';
import { resolveCurrentUserId } from '../../session/identity-resolver.ts';

const orgSlugArb = fc
  .stringMatching(/^[a-z][a-z0-9-]{2,14}$/)
  .filter((s) => !s.endsWith('-'));

const projectNameArb = fc.stringMatching(/^[A-Z][a-zA-Z0-9_-]{2,16}$/);

const uuidLikeArb = fc.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
);

const patArb = fc.stringMatching(/^[a-zA-Z0-9]{12,32}$/);

function createProvider(tag: string): AuthProvider {
  return {
    method: AuthenticationMethod.AzureIdentity,
    getAuthorizationHeader: () => Promise.resolve(`Bearer token-${tag}`),
    getBearerToken: () => Promise.resolve(`token-${tag}`),
    createRequestHandler: () =>
      ({}) as ReturnType<AuthProvider['createRequestHandler']>,
  };
}

function makeEdmxForEntity(entityName: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Microsoft.VisualStudio.Services.Analytics.Model" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="${entityName}Type">
        <Key><PropertyRef Name="Id" /></Key>
        <Property Name="Id" Type="Edm.Int32" Nullable="false" />
      </EntityType>
      <EntityContainer Name="Analytics">
        <EntitySet Name="${entityName}" EntityType="Microsoft.VisualStudio.Services.Analytics.Model.${entityName}Type" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;
}

function createMockHttpClient(
  responder: (
    options: HttpRequestOptions,
  ) => HttpResponse<unknown> | Promise<HttpResponse<unknown>>,
): HttpClient {
  const request = async <T = unknown>(
    options: HttpRequestOptions,
  ): Promise<HttpResponse<T>> =>
    (await Promise.resolve(responder(options))) as HttpResponse<T>;

  return {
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
}

async function connectPair(server: ReturnType<typeof createAzureDevOpsServer>) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'prop-test-client', version: '1.0.0' });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

void describe('Category 2 Guard 2: Multi-tenant & multi-org isolation property suite', () => {
  void it('distinct Entra OBO credentials and distinct PATs never share cached values or in-flight promises', async () => {
    await fc.assert(
      fc.asyncProperty(
        uuidLikeArb,
        uuidLikeArb,
        uuidLikeArb,
        uuidLikeArb,
        patArb,
        patArb,
        fc.stringMatching(/^[a-z0-9:_-]{3,20}$/),
        async (tidA, oidA, tidB, oidB, patA, patB, cacheKey) => {
          fc.pre(patA !== patB);
          const store = new HttpCredentialCacheStore();
          const providerA = createProvider('a');
          const providerB = createProvider('b');

          const oboA = store.createScopedHandles({
            authProvider: providerA,
            user: { tid: tidA, oid: oidA },
          });
          const oboB = store.createScopedHandles({
            authProvider: providerB,
            user: { tid: tidB, oid: oidB },
          });
          const patHandlesA = store.createScopedHandles({
            personalAccessToken: patA,
          });
          const patHandlesB = store.createScopedHandles({
            personalAccessToken: patB,
          });

          const keys = [
            oboA.partitionKey,
            oboB.partitionKey,
            patHandlesA.partitionKey,
            patHandlesB.partitionKey,
          ];
          assert.strictEqual(
            new Set(keys).size,
            4,
            'all four distinct credentials must receive distinct partition keys',
          );

          // Concurrent in-flight coalescing must never cross credential boundaries
          let resolveA!: (value: string) => void;
          let resolveB!: (value: string) => void;
          const pA = oboA.sharedMetadataCache.coalesce?.(
            cacheKey,
            () =>
              new Promise<string>((resolve) => {
                resolveA = resolve;
              }),
          );
          const pB = oboB.sharedMetadataCache.coalesce?.(
            cacheKey,
            () =>
              new Promise<string>((resolve) => {
                resolveB = resolve;
              }),
          );
          assert.ok(pA && pB);
          assert.notStrictEqual(pA, pB);
          resolveA(`secret-obo-${tidA}-${oidA}`);
          resolveB(`secret-obo-${tidB}-${oidB}`);
          const [vA, vB] = await Promise.all([pA, pB]);
          assert.strictEqual(vA, `secret-obo-${tidA}-${oidA}`);
          assert.strictEqual(vB, `secret-obo-${tidB}-${oidB}`);

          // Cached values must never cross credential boundaries
          oboA.sharedMetadataCache.set(cacheKey, 'val-obo-a');
          oboB.sharedMetadataCache.set(cacheKey, 'val-obo-b');
          patHandlesA.sharedMetadataCache.set(cacheKey, 'val-pat-a');
          patHandlesB.sharedMetadataCache.set(cacheKey, 'val-pat-b');

          assert.strictEqual(
            oboA.sharedMetadataCache.get(cacheKey),
            'val-obo-a',
          );
          assert.strictEqual(
            oboB.sharedMetadataCache.get(cacheKey),
            'val-obo-b',
          );
          assert.strictEqual(
            patHandlesA.sharedMetadataCache.get(cacheKey),
            'val-pat-a',
          );
          assert.strictEqual(
            patHandlesB.sharedMetadataCache.get(cacheKey),
            'val-pat-b',
          );
        },
      ),
      { numRuns: 30 },
    );
  });

  void it('same credential partition with different default organizations never collides on identity, analytics, work-item-type, or completion caches', async () => {
    await fc.assert(
      fc.asyncProperty(
        orgSlugArb,
        orgSlugArb,
        projectNameArb,
        patArb,
        async (orgA, orgB, project, pat) => {
          fc.pre(orgA.toLowerCase() !== orgB.toLowerCase());

          const store = new HttpCredentialCacheStore();
          const handlesA = store.createScopedHandles({
            personalAccessToken: pat,
          });
          const handlesB = store.createScopedHandles({
            personalAccessToken: pat,
          });
          assert.strictEqual(handlesA.partitionKey, handlesB.partitionKey);

          // 1. Identity cache isolation when organizationId is omitted
          const idCtxA = createAzureDevOpsSession(
            {
              organizationUrl: `https://dev.azure.com/${orgA}`,
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: pat,
              defaultProject: project,
            },
            {
              sharedMetadataCache: handlesA.sharedMetadataCache,
              webApiFactory: () =>
                Promise.resolve({
                  connect: () =>
                    Promise.resolve({
                      authenticatedUser: {
                        id: `id-for-${orgA}`,
                        providerDisplayName: `User-${orgA}`,
                      },
                    }),
                } as unknown as WebApi),
            },
          );
          const idCtxB = createAzureDevOpsSession(
            {
              organizationUrl: `https://dev.azure.com/${orgB}`,
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: pat,
              defaultProject: project,
            },
            {
              sharedMetadataCache: handlesB.sharedMetadataCache,
              webApiFactory: () =>
                Promise.resolve({
                  connect: () =>
                    Promise.resolve({
                      authenticatedUser: {
                        id: `id-for-${orgB}`,
                        providerDisplayName: `User-${orgB}`,
                      },
                    }),
                } as unknown as WebApi),
            },
          );

          const resolvedA = await resolveCurrentUserId(idCtxA);
          const resolvedB = await resolveCurrentUserId(idCtxB);
          assert.strictEqual(resolvedA.id, `id-for-${orgA}`);
          assert.strictEqual(resolvedB.id, `id-for-${orgB}`);

          // 2. Analytics EDMX cache isolation when organizationId is omitted
          const analyticsCtxA = createAzureDevOpsSession(
            {
              organizationUrl: `https://dev.azure.com/${orgA}`,
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: pat,
              defaultProject: project,
            },
            {
              sharedMetadataCache: handlesA.sharedMetadataCache,
              httpClient: createMockHttpClient(() => ({
                status: 200,
                headers: {},
                data: makeEdmxForEntity('WorkItems'),
              })),
            },
          );
          const analyticsCtxB = createAzureDevOpsSession(
            {
              organizationUrl: `https://dev.azure.com/${orgB}`,
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: pat,
              defaultProject: project,
            },
            {
              sharedMetadataCache: handlesB.sharedMetadataCache,
              httpClient: createMockHttpClient(() => ({
                status: 200,
                headers: {},
                data: makeEdmxForEntity('PipelineRuns'),
              })),
            },
          );

          const schemaA = await getAnalyticsSchema(analyticsCtxA, {
            projectId: project,
            scope: 'project',
            version: 'v4.0-preview',
          });
          const schemaB = await getAnalyticsSchema(analyticsCtxB, {
            projectId: project,
            scope: 'project',
            version: 'v4.0-preview',
          });
          assert.ok('entitySets' in schemaA && 'entitySets' in schemaB);
          assert.deepStrictEqual(
            schemaA.entitySets.map((e) => e.name),
            ['WorkItems'],
          );
          assert.deepStrictEqual(
            schemaB.entitySets.map((e) => e.name),
            ['PipelineRuns'],
          );

          // 3. Work-item type cache isolation across default organizations
          const witConnA = {
            serverUrl: `https://dev.azure.com/${orgA}`,
            getWorkItemTrackingApi: () =>
              Promise.resolve({
                getWorkItemType: () =>
                  Promise.resolve({
                    name: 'User Story',
                    description: `desc-${orgA}`,
                    fieldInstances: [],
                  }),
              }),
          } as unknown as WebApi;
          const witConnB = {
            serverUrl: `https://dev.azure.com/${orgB}`,
            getWorkItemTrackingApi: () =>
              Promise.resolve({
                getWorkItemType: () =>
                  Promise.resolve({
                    name: 'User Story',
                    description: `desc-${orgB}`,
                    fieldInstances: [],
                  }),
              }),
          } as unknown as WebApi;

          const witA = await getWorkItemType(witConnA, {
            projectId: project,
            workItemType: 'User Story',
            sessionCache: handlesA.sharedMetadataCache,
            organizationKey: orgA,
          });
          const witB = await getWorkItemType(witConnB, {
            projectId: project,
            workItemType: 'User Story',
            sessionCache: handlesB.sharedMetadataCache,
            organizationKey: orgB,
          });
          assert.strictEqual(witA.description, `desc-${orgA}`);
          assert.strictEqual(witB.description, `desc-${orgB}`);

          // 4. Completion cache isolation when target.organizationId is omitted
          const serverA = createAzureDevOpsServer(
            {
              organizationUrl: `https://dev.azure.com/${orgA}`,
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: pat,
              toolsets: ['projects'],
              transport: 'http',
            },
            {
              sharedMetadataCache: handlesA.sharedMetadataCache,
              webApiFactory: () =>
                Promise.resolve({
                  getCoreApi: () =>
                    Promise.resolve({
                      getProjects: () =>
                        Promise.resolve([{ name: `Proj-${orgA}` }]),
                    }),
                } as unknown as WebApi),
            },
          );
          const serverB = createAzureDevOpsServer(
            {
              organizationUrl: `https://dev.azure.com/${orgB}`,
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: pat,
              toolsets: ['projects'],
              transport: 'http',
            },
            {
              sharedMetadataCache: handlesB.sharedMetadataCache,
              webApiFactory: () =>
                Promise.resolve({
                  getCoreApi: () =>
                    Promise.resolve({
                      getProjects: () =>
                        Promise.resolve([{ name: `Proj-${orgB}` }]),
                    }),
                } as unknown as WebApi),
            },
          );
          const pairA = await connectPair(serverA);
          const pairB = await connectPair(serverB);
          try {
            const compA = CompleteResultSchema.parse(
              await pairA.client.complete({
                ref: { type: 'ref/prompt', name: 'sprint-standup' },
                argument: { name: 'projectId', value: '' },
              }),
            );
            const compB = CompleteResultSchema.parse(
              await pairB.client.complete({
                ref: { type: 'ref/prompt', name: 'sprint-standup' },
                argument: { name: 'projectId', value: '' },
              }),
            );
            assert.deepStrictEqual(compA.completion.values, [`Proj-${orgA}`]);
            assert.deepStrictEqual(compB.completion.values, [`Proj-${orgB}`]);
          } finally {
            await pairA.close();
            await pairB.close();
          }
        },
      ),
      { numRuns: 12 },
    );
  });

  void it('caller 1 per-session fallback candidates never leak into caller 2 coalesced completion result', async () => {
    await fc.assert(
      fc.asyncProperty(
        orgSlugArb,
        projectNameArb,
        projectNameArb,
        projectNameArb,
        patArb,
        async (org, liveProject, fallbackCaller1, fallbackCaller2, pat) => {
          fc.pre(
            fallbackCaller1.toLowerCase() !== liveProject.toLowerCase() &&
              fallbackCaller2.toLowerCase() !== liveProject.toLowerCase() &&
              fallbackCaller1.toLowerCase() !== fallbackCaller2.toLowerCase(),
          );

          const store = new HttpCredentialCacheStore();
          const handles1 = store.createScopedHandles({
            personalAccessToken: pat,
          });
          const handles2 = store.createScopedHandles({
            personalAccessToken: pat,
          });

          let releaseProjects!: (value: Array<{ name: string }>) => void;
          const projectsPromise = new Promise<Array<{ name: string }>>(
            (resolve) => {
              releaseProjects = resolve;
            },
          );
          let fetchCalls = 0;
          const fakeWebApi = {
            getCoreApi: () =>
              Promise.resolve({
                getProjects: () => {
                  fetchCalls += 1;
                  return projectsPromise;
                },
              }),
          } as unknown as WebApi;

          const server1 = createAzureDevOpsServer(
            {
              organizationUrl: `https://dev.azure.com/${org}`,
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: pat,
              defaultProject: fallbackCaller1,
              toolsets: ['projects'],
              transport: 'http',
            },
            {
              sharedMetadataCache: handles1.sharedMetadataCache,
              webApiCache: handles1.webApiCache,
              webApiFactory: () => Promise.resolve(fakeWebApi),
            },
          );
          const server2 = createAzureDevOpsServer(
            {
              organizationUrl: `https://dev.azure.com/${org}`,
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: pat,
              defaultProject: fallbackCaller2,
              toolsets: ['projects'],
              transport: 'http',
            },
            {
              sharedMetadataCache: handles2.sharedMetadataCache,
              webApiCache: handles2.webApiCache,
              webApiFactory: () => Promise.resolve(fakeWebApi),
            },
          );

          const pair1 = await connectPair(server1);
          const pair2 = await connectPair(server2);
          try {
            const req = {
              ref: { type: 'ref/prompt' as const, name: 'sprint-standup' },
              argument: { name: 'projectId', value: '' },
            };
            const p1 = pair1.client.complete(req);
            const p2 = pair2.client.complete(req);

            releaseProjects([{ name: liveProject }]);

            const [raw1, raw2] = await Promise.all([p1, p2]);
            const values1 = CompleteResultSchema.parse(raw1).completion.values;
            const values2 = CompleteResultSchema.parse(raw2).completion.values;

            assert.strictEqual(fetchCalls, 1);
            assert.ok(values1.includes(liveProject));
            assert.ok(values1.includes(fallbackCaller1));
            assert.strictEqual(
              values1.includes(fallbackCaller2),
              false,
              'caller 2 fallback must not leak into caller 1 result',
            );

            assert.ok(values2.includes(liveProject));
            assert.ok(values2.includes(fallbackCaller2));
            assert.strictEqual(
              values2.includes(fallbackCaller1),
              false,
              'caller 1 fallback must not leak into caller 2 coalesced result',
            );
          } finally {
            await pair1.close();
            await pair2.close();
          }
        },
      ),
      { numRuns: 12 },
    );
  });
});
