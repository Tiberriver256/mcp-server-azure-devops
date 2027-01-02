import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CompleteResultSchema,
  ListRootsRequestSchema,
  ListToolsResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { WebApi } from 'azure-devops-node-api';
import { createAzureDevOpsServer } from '../../../server.ts';
import {
  buildAnalyticsMetadataCacheKey,
  getAnalyticsSchema,
} from '../../../features/analytics/get-analytics-schema/feature.ts';
import { buildODataBaseUrl } from '../../../features/analytics/odata-guardrails.ts';
import {
  buildFormLayoutCacheKey,
  buildWorkItemTypeMetadataCacheKey,
} from '../../../features/work-items/form-layout.ts';
import { getWorkItem } from '../../../features/work-items/get-work-item/feature.ts';
import { getWorkItemType } from '../../../features/work-items/get-work-item-type/feature.ts';
import { HttpCredentialCacheStore } from '../../../transport/http-credential-cache.ts';
import { AuthenticationMethod } from '../../auth/index.ts';
import type { AuthProvider } from '../../auth/index.ts';
import { buildCompletionCacheKey } from '../../completions/completion-core.ts';
import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '../../http/http-client.ts';
import { createAzureDevOpsSession } from '../../session/azure-devops-session.ts';
import type {
  SharedMetadataCacheHandle,
  ToolContext,
} from '../../session/azure-devops-session.ts';
import {
  resolveCurrentUserId,
  resolveIdentityId,
} from '../../session/identity-resolver.ts';

const REPO_ROOT = process.cwd();

const SAMPLE_EDMX = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Microsoft.VisualStudio.Services.Analytics.Model" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="WorkItem">
        <Key><PropertyRef Name="WorkItemId" /></Key>
        <Property Name="WorkItemId" Type="Edm.Int32" Nullable="false" />
        <Property Name="CycleTimeDays" Type="Edm.Double" />
        <Property Name="Custom_Team" Type="Edm.String" />
        <NavigationProperty Name="Area" Type="Microsoft.VisualStudio.Services.Analytics.Model.Area" />
      </EntityType>
      <EntityContainer Name="Analytics">
        <EntitySet Name="WorkItems" EntityType="Microsoft.VisualStudio.Services.Analytics.Model.WorkItem" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

const SAMPLE_XML_FORM = `<FORM>
  <WebLayout>
    <SystemControls>
      <Control FieldName="System.Title" Type="FieldControl" />
      <Control FieldName="System.State" Type="FieldControl" />
    </SystemControls>
    <Page Label="Details">
      <Section>
        <Group Label="Planning">
          <Control FieldName="Custom.ReleaseTrack" Type="FieldControl" />
        </Group>
      </Section>
    </Page>
  </WebLayout>
</FORM>`;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createStubAuthProvider(): AuthProvider {
  return {
    method: AuthenticationMethod.AzureIdentity,
    getAuthorizationHeader: () => Promise.resolve('Bearer test-obo-token'),
    getBearerToken: () => Promise.resolve('test-obo-token'),
    createRequestHandler: () =>
      ({}) as ReturnType<AuthProvider['createRequestHandler']>,
  };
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

function createSessionWithSharedCache(options: {
  readonly sharedMetadataCache?: SharedMetadataCacheHandle;
  readonly organizationUrl?: string;
  readonly defaultProject?: string;
  readonly webApi?: WebApi;
  readonly httpClient?: HttpClient;
  readonly authProvider?: AuthProvider;
}): ToolContext {
  return createAzureDevOpsSession(
    {
      organizationUrl:
        options.organizationUrl ?? 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat-value',
      defaultProject: options.defaultProject ?? 'DemoProject',
    },
    {
      sharedMetadataCache: options.sharedMetadataCache,
      httpClient: options.httpClient,
      authProvider: options.authProvider,
      webApiFactory: options.webApi
        ? () => Promise.resolve(options.webApi as WebApi)
        : undefined,
    },
  );
}

async function connectClientPair(
  server: ReturnType<typeof createAzureDevOpsServer>,
  options: {
    readonly rootsHandler?: () => Promise<{
      roots: Array<{ uri: string; name?: string }>;
    }>;
  } = {},
) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client(
    { name: 'category-guard-client', version: '1.0.0' },
    options.rootsHandler
      ? { capabilities: { roots: { listChanged: true } } }
      : undefined,
  );
  if (options.rootsHandler) {
    client.setRequestHandler(ListRootsRequestSchema, options.rootsHandler);
  }
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function makeRawWorkItemType(name = 'User Story') {
  return {
    name,
    referenceName: `Custom.${name.replaceAll(' ', '')}`,
    description: 'Sample work item type',
    xmlForm: SAMPLE_XML_FORM,
    fieldInstances: [
      {
        referenceName: 'System.Title',
        name: 'Title',
        alwaysRequired: true,
      },
      {
        referenceName: 'System.State',
        name: 'State',
        alwaysRequired: true,
        allowedValues: ['New', 'Active', 'Closed'],
      },
      {
        referenceName: 'Custom.ReleaseTrack',
        name: 'Release Track',
        alwaysRequired: false,
        allowedValues: ['Alpha', 'Beta', 'GA'],
        defaultValue: { nested: ['v1'] },
      },
    ],
  };
}

void describe('Category 2 Guard 1: Per-request wrapper reference stability & cross-request coalescing', () => {
  void it('identity resolver hits cache and coalesces concurrent fetches across distinct sharedMetadataCache wrappers', async () => {
    const store = new HttpCredentialCacheStore();
    const provider = createStubAuthProvider();
    const user = { tid: 'tenant-a', oid: 'user-1', upn: 'alice@contoso.com' };
    const handlesA = store.createScopedHandles({
      authProvider: provider,
      user,
    });
    const handlesB = store.createScopedHandles({
      authProvider: provider,
      user,
    });

    assert.notStrictEqual(
      handlesA.sharedMetadataCache,
      handlesB.sharedMetadataCache,
    );

    const deferredConnect = createDeferred<{
      authenticatedUser: {
        id: string;
        providerDisplayName: string;
        properties: { Account: { $value: string } };
      };
    }>();
    const connectFn = mock.fn(() => deferredConnect.promise);
    const fakeWebApi = { connect: connectFn } as unknown as WebApi;

    const ctxA = createSessionWithSharedCache({
      sharedMetadataCache: handlesA.sharedMetadataCache,
      webApi: fakeWebApi,
    });
    const ctxB = createSessionWithSharedCache({
      sharedMetadataCache: handlesB.sharedMetadataCache,
      webApi: fakeWebApi,
    });

    const p1 = resolveCurrentUserId(ctxA);
    const p2 = resolveCurrentUserId(ctxB);

    deferredConnect.resolve({
      authenticatedUser: {
        id: '11111111-1111-4111-8111-111111111111',
        providerDisplayName: 'Alice',
        properties: { Account: { $value: 'alice@contoso.com' } },
      },
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.strictEqual(r1.id, '11111111-1111-4111-8111-111111111111');
    assert.strictEqual(r2.id, '11111111-1111-4111-8111-111111111111');
    assert.strictEqual(
      connectFn.mock.callCount(),
      1,
      'concurrent resolveCurrentUserId calls across distinct wrappers must coalesce to 1 upstream call',
    );

    const handlesC = store.createScopedHandles({
      authProvider: provider,
      user,
    });
    const ctxC = createSessionWithSharedCache({
      sharedMetadataCache: handlesC.sharedMetadataCache,
      webApi: fakeWebApi,
    });
    const r3 = await resolveCurrentUserId(ctxC);
    assert.strictEqual(r3.id, r1.id);
    assert.strictEqual(
      connectFn.mock.callCount(),
      1,
      'subsequent resolveCurrentUserId across a third wrapper must hit shared cache',
    );
  });

  void it('analytics EDMX metadata hits cache and coalesces concurrent fetches across distinct sharedMetadataCache wrappers', async () => {
    const store = new HttpCredentialCacheStore();
    const pat = 'pat-analytics-coalesce-1';
    const handlesA = store.createScopedHandles({ personalAccessToken: pat });
    const handlesB = store.createScopedHandles({ personalAccessToken: pat });

    assert.notStrictEqual(
      handlesA.sharedMetadataCache,
      handlesB.sharedMetadataCache,
    );

    const deferredEdmx = createDeferred<HttpResponse<string>>();
    const httpCalls = mock.fn(() => deferredEdmx.promise);
    const httpClient = createMockHttpClient(httpCalls);

    const ctxA = createSessionWithSharedCache({
      sharedMetadataCache: handlesA.sharedMetadataCache,
      httpClient,
    });
    const ctxB = createSessionWithSharedCache({
      sharedMetadataCache: handlesB.sharedMetadataCache,
      httpClient,
    });

    const p1 = getAnalyticsSchema(ctxA, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v4.0-preview',
    });
    const p2 = getAnalyticsSchema(ctxB, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v4.0-preview',
    });

    deferredEdmx.resolve({
      status: 200,
      headers: {},
      data: SAMPLE_EDMX,
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.strictEqual('entitySets' in r1 && r1.entitySets.length, 1);
    assert.strictEqual('entitySets' in r2 && r2.entitySets.length, 1);
    assert.strictEqual(
      httpCalls.mock.callCount(),
      1,
      'concurrent getAnalyticsSchema calls across distinct wrappers must coalesce to 1 upstream fetch',
    );

    const handlesC = store.createScopedHandles({ personalAccessToken: pat });
    const ctxC = createSessionWithSharedCache({
      sharedMetadataCache: handlesC.sharedMetadataCache,
      httpClient,
    });
    await getAnalyticsSchema(ctxC, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v4.0-preview',
      entitySet: 'WorkItems',
    });
    assert.strictEqual(
      httpCalls.mock.callCount(),
      1,
      'subsequent getAnalyticsSchema across a third wrapper must hit shared cache',
    );
  });

  void it('work-item type metadata hits cache and coalesces concurrent fetches across distinct sharedMetadataCache wrappers', async () => {
    const store = new HttpCredentialCacheStore();
    const pat = 'pat-wit-coalesce-1';
    const handlesA = store.createScopedHandles({ personalAccessToken: pat });
    const handlesB = store.createScopedHandles({ personalAccessToken: pat });

    assert.notStrictEqual(
      handlesA.sharedMetadataCache,
      handlesB.sharedMetadataCache,
    );

    const deferredType =
      createDeferred<ReturnType<typeof makeRawWorkItemType>>();
    const getWorkItemTypeApiFn = mock.fn(() => deferredType.promise);
    const fakeConnection = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({ getWorkItemType: getWorkItemTypeApiFn }),
    } as unknown as WebApi;

    const p1 = getWorkItemType(fakeConnection, {
      projectId: 'DemoProject',
      workItemType: 'User Story',
      sessionCache: handlesA.sharedMetadataCache,
      organizationKey: 'contoso',
    });
    const p2 = getWorkItemType(fakeConnection, {
      projectId: 'DemoProject',
      workItemType: 'User Story',
      sessionCache: handlesB.sharedMetadataCache,
      organizationKey: 'contoso',
    });

    deferredType.resolve(makeRawWorkItemType('User Story'));

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.strictEqual(r1.name, 'User Story');
    assert.strictEqual(r2.name, 'User Story');
    assert.strictEqual(
      getWorkItemTypeApiFn.mock.callCount(),
      1,
      'concurrent getWorkItemType calls across distinct wrappers must coalesce to 1 upstream fetch',
    );

    const handlesC = store.createScopedHandles({ personalAccessToken: pat });
    const r3 = await getWorkItemType(fakeConnection, {
      projectId: 'DemoProject',
      workItemType: 'User Story',
      sessionCache: handlesC.sharedMetadataCache,
      organizationKey: 'contoso',
    });
    assert.strictEqual(r3.name, 'User Story');
    assert.strictEqual(
      getWorkItemTypeApiFn.mock.callCount(),
      1,
      'subsequent getWorkItemType across a third wrapper must hit shared cache',
    );
  });

  void it('dynamic work-item output schemas in tools/list hit cache and coalesce concurrent fetches across distinct sharedMetadataCache wrappers', async () => {
    const store = new HttpCredentialCacheStore();
    const pat = 'pat-dynamic-schemas-1';
    const handlesA = store.createScopedHandles({ personalAccessToken: pat });
    const handlesB = store.createScopedHandles({ personalAccessToken: pat });

    assert.notStrictEqual(
      handlesA.sharedMetadataCache,
      handlesB.sharedMetadataCache,
    );

    const deferredTypes =
      createDeferred<Array<ReturnType<typeof makeRawWorkItemType>>>();
    const getWorkItemTypes = mock.fn(() => deferredTypes.promise);
    const getFields = mock.fn(() =>
      Promise.resolve([
        { referenceName: 'System.Title', name: 'Title', type: 0 },
        { referenceName: 'System.State', name: 'State', type: 0 },
        {
          referenceName: 'Custom.ReleaseTrack',
          name: 'Release Track',
          type: 0,
        },
      ]),
    );
    const fakeWebApi = {
      getWorkItemTrackingApi: () =>
        Promise.resolve({ getWorkItemTypes, getFields }),
    } as unknown as WebApi;

    const baseConfig = {
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: pat,
      defaultProject: 'DemoProject',
      toolsets: ['work-items'] as const,
      transport: 'http' as const,
    };

    const serverA = createAzureDevOpsServer(baseConfig, {
      sharedMetadataCache: handlesA.sharedMetadataCache,
      webApiCache: handlesA.webApiCache,
      webApiFactory: () => Promise.resolve(fakeWebApi),
    });
    const serverB = createAzureDevOpsServer(baseConfig, {
      sharedMetadataCache: handlesB.sharedMetadataCache,
      webApiCache: handlesB.webApiCache,
      webApiFactory: () => Promise.resolve(fakeWebApi),
    });

    const pairA = await connectClientPair(serverA);
    const pairB = await connectClientPair(serverB);
    try {
      const p1 = pairA.client.listTools();
      const p2 = pairB.client.listTools();

      deferredTypes.resolve([makeRawWorkItemType('User Story')]);

      const [resA, resB] = await Promise.all([p1, p2]);
      const parsedA = ListToolsResultSchema.parse(resA);
      const parsedB = ListToolsResultSchema.parse(resB);
      assert.ok(parsedA.tools.some((t) => t.name === 'get_work_item'));
      assert.ok(parsedB.tools.some((t) => t.name === 'get_work_item'));
      assert.strictEqual(
        getWorkItemTypes.mock.callCount(),
        1,
        'concurrent tools/list dynamic schema lookups across distinct wrappers must coalesce to 1 upstream fetch',
      );

      const handlesC = store.createScopedHandles({ personalAccessToken: pat });
      const serverC = createAzureDevOpsServer(baseConfig, {
        sharedMetadataCache: handlesC.sharedMetadataCache,
        webApiCache: handlesC.webApiCache,
        webApiFactory: () => Promise.resolve(fakeWebApi),
      });
      const pairC = await connectClientPair(serverC);
      try {
        await pairC.client.listTools();
        assert.strictEqual(
          getWorkItemTypes.mock.callCount(),
          1,
          'subsequent tools/list across a third wrapper must hit shared cache',
        );
      } finally {
        await pairC.close();
      }
    } finally {
      await pairA.close();
      await pairB.close();
    }
  });

  void it('completions in completion/complete hit cache and coalesce concurrent fetches across distinct sharedMetadataCache wrappers', async () => {
    const store = new HttpCredentialCacheStore();
    const pat = 'pat-completions-1';
    const handlesA = store.createScopedHandles({ personalAccessToken: pat });
    const handlesB = store.createScopedHandles({ personalAccessToken: pat });

    assert.notStrictEqual(
      handlesA.sharedMetadataCache,
      handlesB.sharedMetadataCache,
    );

    const deferredProjects = createDeferred<Array<{ name: string }>>();
    const getProjects = mock.fn(() => deferredProjects.promise);
    const fakeWebApi = {
      getCoreApi: () => Promise.resolve({ getProjects }),
    } as unknown as WebApi;

    const baseConfig = {
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: pat,
      toolsets: ['projects'] as const,
      transport: 'http' as const,
    };

    const serverA = createAzureDevOpsServer(baseConfig, {
      sharedMetadataCache: handlesA.sharedMetadataCache,
      webApiCache: handlesA.webApiCache,
      webApiFactory: () => Promise.resolve(fakeWebApi),
    });
    const serverB = createAzureDevOpsServer(baseConfig, {
      sharedMetadataCache: handlesB.sharedMetadataCache,
      webApiCache: handlesB.webApiCache,
      webApiFactory: () => Promise.resolve(fakeWebApi),
    });

    const pairA = await connectClientPair(serverA);
    const pairB = await connectClientPair(serverB);
    try {
      const req = {
        ref: { type: 'ref/prompt' as const, name: 'sprint-standup' },
        argument: { name: 'projectId', value: 'Al' },
      };
      const p1 = pairA.client.complete(req);
      const p2 = pairB.client.complete(req);

      deferredProjects.resolve([{ name: 'Alpha' }, { name: 'Beta' }]);

      const [resA, resB] = await Promise.all([p1, p2]);
      assert.deepStrictEqual(
        CompleteResultSchema.parse(resA).completion.values,
        ['Alpha'],
      );
      assert.deepStrictEqual(
        CompleteResultSchema.parse(resB).completion.values,
        ['Alpha'],
      );
      assert.strictEqual(
        getProjects.mock.callCount(),
        1,
        'concurrent completion/complete calls across distinct wrappers must coalesce to 1 upstream fetch',
      );

      const handlesC = store.createScopedHandles({ personalAccessToken: pat });
      const serverC = createAzureDevOpsServer(baseConfig, {
        sharedMetadataCache: handlesC.sharedMetadataCache,
        webApiCache: handlesC.webApiCache,
        webApiFactory: () => Promise.resolve(fakeWebApi),
      });
      const pairC = await connectClientPair(serverC);
      try {
        const resC = await pairC.client.complete(req);
        assert.deepStrictEqual(
          CompleteResultSchema.parse(resC).completion.values,
          ['Alpha'],
        );
        assert.strictEqual(
          getProjects.mock.callCount(),
          1,
          'subsequent completion/complete across a third wrapper must hit shared cache',
        );
      } finally {
        await pairC.close();
      }
    } finally {
      await pairA.close();
      await pairB.close();
    }
  });

  void it('getWorkItem form-layout lookup coalesces concurrent fetches across distinct sharedMetadataCache wrappers', async () => {
    const store = new HttpCredentialCacheStore();
    const pat = 'pat-get-work-item-layout-1';
    const handlesA = store.createScopedHandles({ personalAccessToken: pat });
    const handlesB = store.createScopedHandles({ personalAccessToken: pat });

    const deferredWit =
      createDeferred<ReturnType<typeof makeRawWorkItemType>>();
    const getWorkItemTypeMock = mock.fn(() => deferredWit.promise);
    const makeConnection = (): WebApi =>
      ({
        serverUrl: 'https://dev.azure.com/contoso',
        getWorkItemTrackingApi: () =>
          Promise.resolve({
            getWorkItem: (id: number) =>
              Promise.resolve({
                id,
                fields: {
                  'System.TeamProject': 'DemoProject',
                  'System.WorkItemType': 'User Story',
                  'System.Title': `Item ${id}`,
                  'System.State': 'Active',
                  'Custom.HiddenInternal': 'internal-only',
                },
              }),
            getWorkItemType: getWorkItemTypeMock,
          }),
      }) as unknown as WebApi;

    const pA = getWorkItem(makeConnection(), 101, 'all', {
      sessionCache: handlesA.sharedMetadataCache,
      organizationKey: 'contoso',
    });
    const pB = getWorkItem(makeConnection(), 102, 'all', {
      sessionCache: handlesB.sharedMetadataCache,
      organizationKey: 'contoso',
    });

    deferredWit.resolve(makeRawWorkItemType('User Story'));
    const [resA, resB] = await Promise.all([pA, pB]);

    assert.strictEqual(
      getWorkItemTypeMock.mock.callCount(),
      1,
      'concurrent getWorkItem calls across distinct wrappers must coalesce to 1 getWorkItemType call',
    );
    assert.strictEqual(resA.fields?.['System.Title'], 'Item 101');
    assert.strictEqual(resB.fields?.['System.Title'], 'Item 102');
    assert.strictEqual(resA.hiddenFieldCount, 1);
    assert.strictEqual(resB.hiddenFieldCount, 1);
  });
});

void describe('Category 2 Guard 3: Defensive cloning, error non-caching, and corrupt-entry eviction', () => {
  void it('mutating returned values never mutates stored cache entries across all metadata readers', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-clone-guard',
    });

    // 1. Work-item type metadata
    const witCalls = mock.fn(() =>
      Promise.resolve(makeRawWorkItemType('User Story')),
    );
    const fakeWitConnection = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({ getWorkItemType: witCalls }),
    } as unknown as WebApi;

    const wit1 = await getWorkItemType(fakeWitConnection, {
      projectId: 'DemoProject',
      workItemType: 'User Story',
      sessionCache: sharedMetadataCache,
      organizationKey: 'contoso',
    });
    (wit1.visibleFields as string[]).push('TAMPERED_FIELD');
    const releaseField = wit1.fields.find(
      (f) => f.referenceName === 'Custom.ReleaseTrack',
    );
    assert.ok(releaseField);
    (releaseField.allowedValues as string[]).push('TAMPERED_VAL');
    (releaseField.defaultValue as { nested: string[] }).nested.push(
      'TAMPERED_NESTED',
    );

    const wit2 = await getWorkItemType(fakeWitConnection, {
      projectId: 'DemoProject',
      workItemType: 'User Story',
      sessionCache: sharedMetadataCache,
      organizationKey: 'contoso',
    });
    assert.strictEqual(witCalls.mock.callCount(), 1);
    assert.strictEqual(wit2.visibleFields.includes('TAMPERED_FIELD'), false);
    const releaseField2 = wit2.fields.find(
      (f) => f.referenceName === 'Custom.ReleaseTrack',
    );
    assert.deepStrictEqual(releaseField2?.allowedValues, [
      'Alpha',
      'Beta',
      'GA',
    ]);
    assert.deepStrictEqual(releaseField2?.defaultValue, { nested: ['v1'] });

    // 2. Analytics EDMX metadata
    const edmxCalls = mock.fn(() =>
      Promise.resolve({ status: 200, headers: {}, data: SAMPLE_EDMX }),
    );
    const analyticsCtx = createSessionWithSharedCache({
      sharedMetadataCache,
      httpClient: createMockHttpClient(edmxCalls),
    });
    const schema1 = await getAnalyticsSchema(analyticsCtx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v4.0-preview',
      entitySet: 'WorkItems',
    });
    assert.ok('properties' in schema1);
    (
      schema1.properties as unknown as Array<{ name: string; type: string }>
    ).push({
      name: 'TAMPERED_PROP',
      type: 'Edm.String',
    });
    (schema1.keys as string[]).push('TAMPERED_KEY');

    const schema2 = await getAnalyticsSchema(analyticsCtx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v4.0-preview',
      entitySet: 'WorkItems',
    });
    assert.strictEqual(edmxCalls.mock.callCount(), 1);
    assert.ok('properties' in schema2);
    assert.strictEqual(
      schema2.properties.some((p) => p.name === 'TAMPERED_PROP'),
      false,
    );
    assert.strictEqual(schema2.keys.includes('TAMPERED_KEY'), false);

    // 3. Identity resolver
    const connectCalls = mock.fn(() =>
      Promise.resolve({
        authenticatedUser: {
          id: '22222222-2222-4222-8222-222222222222',
          providerDisplayName: 'Bob',
          properties: { Account: { $value: 'bob@contoso.com' } },
        },
      }),
    );
    const idCtx = createSessionWithSharedCache({
      sharedMetadataCache,
      webApi: { connect: connectCalls } as unknown as WebApi,
    });
    const id1 = await resolveCurrentUserId(idCtx);
    id1.displayName = 'TAMPERED_NAME';
    id1.uniqueName = 'tampered@evil.test';

    const id2 = await resolveCurrentUserId(idCtx);
    assert.strictEqual(connectCalls.mock.callCount(), 1);
    assert.strictEqual(id2.displayName, 'Bob');
    assert.strictEqual(id2.uniqueName, 'bob@contoso.com');

    // 4. Completions
    const getProjects = mock.fn(() =>
      Promise.resolve([{ name: 'Alpha' }, { name: 'Beta' }]),
    );
    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-clone-guard',
        toolsets: ['projects'],
        transport: 'http',
      },
      {
        sharedMetadataCache,
        webApiFactory: () =>
          Promise.resolve({
            getCoreApi: () => Promise.resolve({ getProjects }),
          } as unknown as WebApi),
      },
    );
    const pair = await connectClientPair(server);
    try {
      const comp1 = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'sprint-standup' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      comp1.completion.values.push('TAMPERED_PROJECT');

      const comp2 = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'sprint-standup' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.strictEqual(getProjects.mock.callCount(), 1);
      assert.deepStrictEqual(comp2.completion.values, ['Alpha', 'Beta']);
    } finally {
      await pair.close();
    }
  });

  void it('rejected upstream fetches never poison caches and clear in-flight slots so subsequent calls retry cleanly', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-error-retry',
    });

    // 1. Identity resolver
    let idAttempt = 0;
    const idCtx = createSessionWithSharedCache({
      sharedMetadataCache,
      webApi: {
        connect: () => {
          idAttempt += 1;
          if (idAttempt === 1) {
            return Promise.reject(new Error('transient identity outage'));
          }
          return Promise.resolve({
            authenticatedUser: {
              id: '33333333-3333-4333-8333-333333333333',
              providerDisplayName: 'Recovered User',
            },
          });
        },
      } as unknown as WebApi,
    });
    await assert.rejects(() => resolveCurrentUserId(idCtx), /transient/);
    const recoveredId = await resolveCurrentUserId(idCtx);
    assert.strictEqual(recoveredId.id, '33333333-3333-4333-8333-333333333333');
    assert.strictEqual(idAttempt, 2);

    // 2. Analytics EDMX
    let edmxAttempt = 0;
    const analyticsCtx = createSessionWithSharedCache({
      sharedMetadataCache,
      httpClient: createMockHttpClient(() => {
        edmxAttempt += 1;
        if (edmxAttempt === 1) {
          return Promise.reject(new Error('transient edmx outage'));
        }
        return Promise.resolve({
          status: 200,
          headers: {},
          data: SAMPLE_EDMX,
        });
      }),
    });
    await assert.rejects(
      () =>
        getAnalyticsSchema(analyticsCtx, {
          projectId: 'DemoProject',
          scope: 'project',
          version: 'v4.0-preview',
        }),
      /transient edmx outage/,
    );
    const recoveredSchema = await getAnalyticsSchema(analyticsCtx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v4.0-preview',
    });
    assert.strictEqual(
      'entitySets' in recoveredSchema && recoveredSchema.entitySets.length,
      1,
    );
    assert.strictEqual(edmxAttempt, 2);

    // 3. Work-item type metadata
    let witAttempt = 0;
    const fakeWitConn = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({
          getWorkItemType: () => {
            witAttempt += 1;
            if (witAttempt === 1) {
              return Promise.reject(new Error('transient wit outage'));
            }
            return Promise.resolve(makeRawWorkItemType('Bug'));
          },
        }),
    } as unknown as WebApi;
    await assert.rejects(
      () =>
        getWorkItemType(fakeWitConn, {
          projectId: 'DemoProject',
          workItemType: 'Bug',
          sessionCache: sharedMetadataCache,
          organizationKey: 'contoso',
        }),
      /transient wit outage/,
    );
    const recoveredWit = await getWorkItemType(fakeWitConn, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache: sharedMetadataCache,
      organizationKey: 'contoso',
    });
    assert.strictEqual(recoveredWit.name, 'Bug');
    assert.strictEqual(witAttempt, 2);

    // 4. Completions
    let compAttempt = 0;
    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-error-retry',
        toolsets: ['projects'],
        transport: 'http',
      },
      {
        sharedMetadataCache,
        webApiFactory: () =>
          Promise.resolve({
            getCoreApi: () =>
              Promise.resolve({
                getProjects: () => {
                  compAttempt += 1;
                  if (compAttempt === 1) {
                    return Promise.reject(
                      new Error('transient projects outage'),
                    );
                  }
                  return Promise.resolve([{ name: 'RecoveredProject' }]);
                },
              }),
          } as unknown as WebApi),
      },
    );
    const pair = await connectClientPair(server);
    try {
      const firstComp = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'sprint-standup' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.deepStrictEqual(firstComp.completion.values, []);
      const secondComp = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'sprint-standup' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.deepStrictEqual(secondComp.completion.values, [
        'RecoveredProject',
      ]);
      assert.strictEqual(compAttempt, 2);
    } finally {
      await pair.close();
    }
  });

  void it('corrupt work-item type cache entries are evicted on read even when refetch fails, and recover on retry', async () => {
    const cache = new Map<string, unknown>();
    const key = buildWorkItemTypeMetadataCacheKey(
      'contoso',
      'DemoProject',
      'Task',
    );
    cache.set(key, {
      metadata: 'corrupt-not-object',
      expiresAtMs: Date.now() + 60_000,
    });

    let attempt = 0;
    const fakeConn = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({
          getWorkItemType: () => {
            attempt += 1;
            if (attempt === 1) {
              return Promise.reject(new Error('upstream unavailable'));
            }
            return Promise.resolve(makeRawWorkItemType('Task'));
          },
        }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        getWorkItemType(fakeConn, {
          projectId: 'DemoProject',
          workItemType: 'Task',
          sessionCache: cache,
          organizationKey: 'contoso',
        }),
      /upstream unavailable/,
    );
    assert.strictEqual(
      cache.has(key),
      false,
      'corrupt work-item type entry must be evicted on read before refetch',
    );

    const recovered = await getWorkItemType(fakeConn, {
      projectId: 'DemoProject',
      workItemType: 'Task',
      sessionCache: cache,
      organizationKey: 'contoso',
    });
    assert.strictEqual(recovered.name, 'Task');
    assert.strictEqual(cache.has(key), true);
  });

  void it('corrupt analytics EDMX cache entries are evicted on read even when refetch fails, and recover on retry', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-corrupt-analytics',
    });
    const odataBaseUrl = buildODataBaseUrl({
      analyticsBaseUrl: 'https://analytics.dev.azure.com/contoso',
      scope: 'project',
      projectId: 'DemoProject',
      version: 'v4.0-preview',
    });
    const cacheKey = buildAnalyticsMetadataCacheKey(odataBaseUrl);
    sharedMetadataCache.set(cacheKey, {
      metadata: { broken: true },
      expiresAtMs: Date.now() + 60_000,
    });

    let attempt = 0;
    const ctx = createSessionWithSharedCache({
      sharedMetadataCache,
      httpClient: createMockHttpClient(() => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('analytics upstream down'));
        }
        return Promise.resolve({ status: 200, headers: {}, data: SAMPLE_EDMX });
      }),
    });

    await assert.rejects(
      () =>
        getAnalyticsSchema(ctx, {
          projectId: 'DemoProject',
          scope: 'project',
          version: 'v4.0-preview',
        }),
      /analytics upstream down/,
    );
    assert.strictEqual(
      sharedMetadataCache.get(cacheKey),
      undefined,
      'corrupt analytics EDMX entry must be evicted on read even if refetch fails',
    );

    const recovered = await getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v4.0-preview',
    });
    assert.strictEqual(
      'entitySets' in recovered && recovered.entitySets.length,
      1,
    );
  });

  void it('corrupt completion cache entries are evicted on read even when refetch fails, and recover on retry', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-corrupt-completion',
    });
    const cacheKey = buildCompletionCacheKey('projects', {
      organizationId: 'contoso',
    });
    sharedMetadataCache.set(cacheKey, {
      candidates: 'not-an-array',
      expiresAtMs: Date.now() + 60_000,
    });

    let attempt = 0;
    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-corrupt-completion',
        toolsets: ['projects'],
        transport: 'http',
      },
      {
        sharedMetadataCache,
        webApiFactory: () =>
          Promise.resolve({
            getCoreApi: () =>
              Promise.resolve({
                getProjects: () => {
                  attempt += 1;
                  if (attempt === 1) {
                    return Promise.reject(new Error('projects upstream down'));
                  }
                  return Promise.resolve([{ name: 'CleanProject' }]);
                },
              }),
          } as unknown as WebApi),
      },
    );
    const pair = await connectClientPair(server);
    try {
      await pair.client.complete({
        ref: { type: 'ref/prompt', name: 'sprint-standup' },
        argument: { name: 'projectId', value: '' },
      });
      assert.strictEqual(
        sharedMetadataCache.get(cacheKey),
        undefined,
        'corrupt completion entry must be evicted on read even if refetch fails',
      );

      const recovered = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'sprint-standup' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.deepStrictEqual(recovered.completion.values, ['CleanProject']);
    } finally {
      await pair.close();
    }
  });

  void it('corrupt identity cache store entry is replaced on read and refetched cleanly', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-corrupt-identity',
    });
    sharedMetadataCache.set('identity-resolver:cache:v1', 'corrupt-store');

    const ctx = createSessionWithSharedCache({
      sharedMetadataCache,
      httpClient: createMockHttpClient(() =>
        Promise.resolve({
          status: 200,
          headers: {},
          data: {
            value: [
              {
                id: '44444444-4444-4444-8444-444444444444',
                providerDisplayName: 'Carol',
                properties: { Mail: { $value: 'carol@contoso.com' } },
              },
            ],
          },
        }),
      ),
    });

    const resolved = await resolveIdentityId(ctx, 'carol@contoso.com');
    assert.strictEqual(resolved.id, '44444444-4444-4444-8444-444444444444');
  });

  void it('corrupt getWorkItem form-layout cache entries are evicted on read even when refetch fails, and recover on retry', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-corrupt-form-layout',
    });
    const cacheKey = buildFormLayoutCacheKey(
      'contoso',
      'DemoProject',
      'User Story',
    );
    sharedMetadataCache.set(cacheKey, {
      visibleFieldNames: null,
      hiddenControlFieldNames: null,
      hasXmlForm: true,
    });

    let witAttempt = 0;
    const fakeConn = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({
          getWorkItem: () =>
            Promise.resolve({
              id: 77,
              fields: {
                'System.TeamProject': 'DemoProject',
                'System.WorkItemType': 'User Story',
                'System.Title': 'Corrupt cache test',
                'System.State': 'Active',
                'Custom.HiddenInternal': 'hidden',
              },
            }),
          getWorkItemType: () => {
            witAttempt += 1;
            if (witAttempt === 1) {
              return Promise.reject(new Error('wit lookup down'));
            }
            return Promise.resolve(makeRawWorkItemType('User Story'));
          },
        }),
    } as unknown as WebApi;

    const degraded = await getWorkItem(fakeConn, 77, 'all', {
      sessionCache: sharedMetadataCache,
      organizationKey: 'contoso',
    });
    assert.strictEqual(degraded.fields?.['System.Title'], 'Corrupt cache test');
    assert.strictEqual(
      sharedMetadataCache.get(cacheKey),
      undefined,
      'corrupt form-layout cache entry must be evicted on read even when refetch fails',
    );

    const recovered = await getWorkItem(fakeConn, 77, 'all', {
      sessionCache: sharedMetadataCache,
      organizationKey: 'contoso',
    });
    assert.strictEqual(recovered.hiddenFieldCount, 1);
    assert.strictEqual(witAttempt, 2);
    assert.notStrictEqual(sharedMetadataCache.get(cacheKey), undefined);
  });

  void it('corrupt dynamic work-item schema cache entries are rejected, evicted even when refetch fails, and recover on retry', async () => {
    const backingMap = new Map<string, unknown>();
    const sharedMetadataCache: SharedMetadataCacheHandle = {
      get: (key) => backingMap.get(key),
      set: (key, value) => {
        backingMap.set(key, value);
      },
      delete: (key) => backingMap.delete(key),
    };

    let attempt = 0;
    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-corrupt-dynamic-schema',
        defaultProject: 'DemoProject',
        toolsets: ['work-items'],
        transport: 'http',
      },
      {
        sharedMetadataCache,
        webApiFactory: () =>
          Promise.resolve({
            getWorkItemTrackingApi: () =>
              Promise.resolve({
                getWorkItemTypes: () => {
                  attempt += 1;
                  if (attempt === 2) {
                    return Promise.reject(new Error('dynamic schema outage'));
                  }
                  return Promise.resolve([makeRawWorkItemType('User Story')]);
                },
                getFields: () => Promise.resolve([]),
              }),
          } as unknown as WebApi),
      },
    );

    const pair = await connectClientPair(server);
    try {
      const initial = ListToolsResultSchema.parse(
        await pair.client.listTools(),
      );
      assert.ok(initial.tools.length > 0);
      const schemaKey = Array.from(backingMap.keys()).find((k) =>
        k.startsWith('dynamicWorkItemTools:'),
      );
      assert.ok(
        schemaKey,
        'expected dynamic work-item schema key to be cached',
      );

      // Seed corrupt entry where result is not a valid ListToolsResult object
      backingMap.set(schemaKey, { resolved: true, result: 'garbage' });

      const fallback = ListToolsResultSchema.parse(
        await pair.client.listTools(),
      );
      assert.ok(
        Array.isArray(fallback.tools) && fallback.tools.length > 0,
        'corrupt dynamic schema entry must not be returned directly',
      );
      assert.strictEqual(
        backingMap.has(schemaKey),
        false,
        'corrupt dynamic schema entry must be evicted from shared cache even when refetch fails',
      );
      assert.strictEqual(attempt, 2);

      // Fresh server sharing the same cache recovers cleanly on retry
      const server2 = createAzureDevOpsServer(
        {
          organizationUrl: 'https://dev.azure.com/contoso',
          authMethod: AuthenticationMethod.PersonalAccessToken,
          personalAccessToken: 'pat-corrupt-dynamic-schema',
          defaultProject: 'DemoProject',
          toolsets: ['work-items'],
          transport: 'http',
        },
        {
          sharedMetadataCache,
          webApiFactory: () =>
            Promise.resolve({
              getWorkItemTrackingApi: () =>
                Promise.resolve({
                  getWorkItemTypes: () => {
                    attempt += 1;
                    return Promise.resolve([makeRawWorkItemType('User Story')]);
                  },
                  getFields: () => Promise.resolve([]),
                }),
            } as unknown as WebApi),
        },
      );
      const pair2 = await connectClientPair(server2);
      try {
        const recovered = ListToolsResultSchema.parse(
          await pair2.client.listTools(),
        );
        assert.ok(recovered.tools.length > 0);
        assert.strictEqual(attempt, 3);
        assert.strictEqual(backingMap.has(schemaKey), true);
      } finally {
        await pair2.close();
      }
    } finally {
      await pair.close();
    }
  });
});

void describe('Category 2 Guard 4: Clear / onclose / roots-changed lifecycle race invariants', () => {
  void it('identity resolver does not repopulate HttpCredentialCacheStore when store.clear() runs mid-flight', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-clear-identity',
    });

    const deferred = createDeferred<{
      authenticatedUser: { id: string; providerDisplayName: string };
    }>();
    const ctx = createSessionWithSharedCache({
      sharedMetadataCache,
      webApi: { connect: () => deferred.promise } as unknown as WebApi,
    });

    const pending = resolveCurrentUserId(ctx);
    store.clear();
    deferred.resolve({
      authenticatedUser: {
        id: '55555555-5555-4555-8555-555555555555',
        providerDisplayName: 'Stale',
      },
    });
    await pending;

    assert.strictEqual(
      store.getStats().metadataEntries,
      0,
      'stale in-flight identity resolution must not repopulate a cleared HttpCredentialCacheStore',
    );
  });

  void it('analytics EDMX does not repopulate HttpCredentialCacheStore when store.clear() runs mid-flight', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-clear-analytics',
    });

    const deferred = createDeferred<HttpResponse<string>>();
    const ctx = createSessionWithSharedCache({
      sharedMetadataCache,
      httpClient: createMockHttpClient(() => deferred.promise),
    });

    const pending = getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v4.0-preview',
    });
    store.clear();
    deferred.resolve({ status: 200, headers: {}, data: SAMPLE_EDMX });
    await pending;

    assert.strictEqual(
      store.getStats().metadataEntries,
      0,
      'stale in-flight analytics EDMX fetch must not repopulate a cleared HttpCredentialCacheStore',
    );
  });

  void it('work-item type metadata does not repopulate HttpCredentialCacheStore when store.clear() runs mid-flight', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-clear-wit',
    });

    const deferred = createDeferred<ReturnType<typeof makeRawWorkItemType>>();
    const fakeConn = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({ getWorkItemType: () => deferred.promise }),
    } as unknown as WebApi;

    const pending = getWorkItemType(fakeConn, {
      projectId: 'DemoProject',
      workItemType: 'User Story',
      sessionCache: sharedMetadataCache,
      organizationKey: 'contoso',
    });
    store.clear();
    deferred.resolve(makeRawWorkItemType('User Story'));
    await pending;

    assert.strictEqual(
      store.getStats().metadataEntries,
      0,
      'stale in-flight getWorkItemType fetch must not repopulate a cleared HttpCredentialCacheStore',
    );
  });

  void it('completions do not repopulate HttpCredentialCacheStore when store.clear() runs mid-flight', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-clear-completions',
    });

    const deferred = createDeferred<Array<{ name: string }>>();
    const started = createDeferred<void>();
    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-clear-completions',
        toolsets: ['projects'],
        transport: 'http',
      },
      {
        sharedMetadataCache,
        webApiFactory: () =>
          Promise.resolve({
            getCoreApi: () =>
              Promise.resolve({
                getProjects: () => {
                  started.resolve();
                  return deferred.promise;
                },
              }),
          } as unknown as WebApi),
      },
    );
    const pair = await connectClientPair(server);
    try {
      const pending = pair.client.complete({
        ref: { type: 'ref/prompt', name: 'sprint-standup' },
        argument: { name: 'projectId', value: '' },
      });
      await started.promise;
      store.clear();
      deferred.resolve([{ name: 'StaleProject' }]);
      await pending;

      assert.strictEqual(
        store.getStats().metadataEntries,
        0,
        'stale in-flight completion fetch must not repopulate a cleared HttpCredentialCacheStore',
      );
    } finally {
      await pair.close();
    }
  });

  void it('dynamic work-item schemas do not repopulate HttpCredentialCacheStore when store.clear() runs mid-flight', async () => {
    const store = new HttpCredentialCacheStore();
    const { sharedMetadataCache } = store.createScopedHandles({
      personalAccessToken: 'pat-clear-dynamic-schemas',
    });

    const deferredTypes =
      createDeferred<Array<ReturnType<typeof makeRawWorkItemType>>>();
    const started = createDeferred<void>();
    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-clear-dynamic-schemas',
        defaultProject: 'DemoProject',
        toolsets: ['work-items'],
        transport: 'http',
      },
      {
        sharedMetadataCache,
        webApiFactory: () =>
          Promise.resolve({
            getWorkItemTrackingApi: () =>
              Promise.resolve({
                getWorkItemTypes: () => {
                  started.resolve();
                  return deferredTypes.promise;
                },
                getFields: () => Promise.resolve([]),
              }),
          } as unknown as WebApi),
      },
    );
    const pair = await connectClientPair(server);
    try {
      const pending = pair.client.listTools();
      await started.promise;
      store.clear();
      deferredTypes.resolve([makeRawWorkItemType('User Story')]);
      await pending;

      assert.strictEqual(
        store.getStats().metadataEntries,
        0,
        'stale in-flight dynamic schema fetch must not repopulate a cleared HttpCredentialCacheStore',
      );
    } finally {
      await pair.close();
    }
  });

  void it('long-lived HttpCredentialCacheStore handles remain usable after store.clear() and dispose stale in-flight WebApi instances', async () => {
    const store = new HttpCredentialCacheStore();
    const handles = store.createScopedHandles({
      personalAccessToken: 'pat-long-lived-handle',
    });

    const disposeStale = mock.fn();
    const disposeFresh = mock.fn();
    const deferredWebApi = createDeferred<WebApi>();
    const started = createDeferred<void>();
    let factoryCalls = 0;

    const session = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-long-lived-handle',
        defaultProject: 'DemoProject',
      },
      {
        webApiCache: handles.webApiCache,
        sharedMetadataCache: handles.sharedMetadataCache,
        webApiFactory: () => {
          factoryCalls += 1;
          if (factoryCalls === 1) {
            started.resolve();
            return deferredWebApi.promise;
          }
          return Promise.resolve({
            http: { dispose: disposeFresh },
          } as unknown as WebApi);
        },
        httpClient: createMockHttpClient(() =>
          Promise.resolve({
            status: 200,
            headers: {},
            data: {
              value: [
                {
                  id: '66666666-6666-4666-8666-666666666666',
                  providerDisplayName: 'PostClearUser',
                  properties: { Mail: { $value: 'post@contoso.com' } },
                },
              ],
            },
          }),
        ),
      },
    );

    const stalePending = session.getWebApi();
    await started.promise;
    store.clear();
    deferredWebApi.resolve({
      http: { dispose: disposeStale },
    } as unknown as WebApi);
    await stalePending;
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    assert.strictEqual(
      disposeStale.mock.callCount(),
      1,
      'stale in-flight WebApi evicted by store.clear() must be disposed',
    );
    assert.strictEqual(store.getStats().webApiEntries, 0);

    // Post-clear reuse of the same long-lived handle must succeed for direct set(), getWebApi(), and identity resolution
    handles.sharedMetadataCache.set('direct-key', 'post-clear-value');
    assert.strictEqual(
      handles.sharedMetadataCache.get('direct-key'),
      'post-clear-value',
    );

    const api1 = await session.getWebApi();
    const api2 = await session.getWebApi();
    assert.strictEqual(api1, api2);
    assert.strictEqual(factoryCalls, 2);
    assert.strictEqual(store.getStats().webApiEntries, 1);
    assert.strictEqual(disposeFresh.mock.callCount(), 0);

    const identity = await resolveIdentityId(session, 'post@contoso.com');
    assert.strictEqual(identity.id, '66666666-6666-4666-8666-666666666666');
    assert.ok(store.getStats().metadataEntries >= 2);
  });

  void it('server.onclose() on Server A does not block sharedMetadataCache population when Server B joined the shared coalesce', async () => {
    const store = new HttpCredentialCacheStore();
    const pat = 'pat-shared-onclose';
    const handlesA = store.createScopedHandles({ personalAccessToken: pat });
    const handlesB = store.createScopedHandles({ personalAccessToken: pat });

    // 1. Completions shared coalesce
    const deferredProjects = createDeferred<Array<{ name: string }>>();
    const projectsStarted = createDeferred<void>();
    const getProjects = mock.fn(() => {
      projectsStarted.resolve();
      return deferredProjects.promise;
    });

    const baseCompConfig = {
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: pat,
      toolsets: ['projects'] as const,
      transport: 'http' as const,
    };
    const compWebApi = {
      getCoreApi: () => Promise.resolve({ getProjects }),
    } as unknown as WebApi;

    const compServerA = createAzureDevOpsServer(baseCompConfig, {
      sharedMetadataCache: handlesA.sharedMetadataCache,
      webApiFactory: () => Promise.resolve(compWebApi),
    });
    const compServerB = createAzureDevOpsServer(baseCompConfig, {
      sharedMetadataCache: handlesB.sharedMetadataCache,
      webApiFactory: () => Promise.resolve(compWebApi),
    });
    const compPairA = await connectClientPair(compServerA);
    const compPairB = await connectClientPair(compServerB);
    try {
      const req = {
        ref: { type: 'ref/prompt' as const, name: 'sprint-standup' },
        argument: { name: 'projectId', value: '' },
      };
      const pA = compPairA.client.complete(req).catch(() => undefined);
      await projectsStarted.promise;
      const pB = compPairB.client.complete(req);

      await compPairA.close();
      deferredProjects.resolve([{ name: 'SharedProject' }]);
      await pA;
      const resB = CompleteResultSchema.parse(await pB);
      assert.deepStrictEqual(resB.completion.values, ['SharedProject']);
      assert.strictEqual(getProjects.mock.callCount(), 1);
      assert.strictEqual(
        store.getStats().metadataEntries,
        1,
        'closing Server A must not prevent shared completion cache population for Server B',
      );
    } finally {
      await compPairB.close();
    }

    // 2. Dynamic work-item schemas + formLayouts shared coalesce
    store.clear();
    const deferredTypes =
      createDeferred<Array<ReturnType<typeof makeRawWorkItemType>>>();
    const typesStarted = createDeferred<void>();
    const getWorkItemTypes = mock.fn(() => {
      typesStarted.resolve();
      return deferredTypes.promise;
    });

    const baseToolsConfig = {
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: pat,
      defaultProject: 'DemoProject',
      toolsets: ['work-items'] as const,
      transport: 'http' as const,
    };
    const toolsWebApi = {
      getWorkItemTrackingApi: () =>
        Promise.resolve({
          getWorkItemTypes,
          getFields: () => Promise.resolve([]),
        }),
    } as unknown as WebApi;

    const toolsServerA = createAzureDevOpsServer(baseToolsConfig, {
      sharedMetadataCache: handlesA.sharedMetadataCache,
      webApiFactory: () => Promise.resolve(toolsWebApi),
    });
    const toolsServerB = createAzureDevOpsServer(baseToolsConfig, {
      sharedMetadataCache: handlesB.sharedMetadataCache,
      webApiFactory: () => Promise.resolve(toolsWebApi),
    });
    const toolsPairA = await connectClientPair(toolsServerA);
    const toolsPairB = await connectClientPair(toolsServerB);
    try {
      const pA = toolsPairA.client.listTools().catch(() => undefined);
      await typesStarted.promise;
      const pB = toolsPairB.client.listTools();

      await toolsPairA.close();
      deferredTypes.resolve([makeRawWorkItemType('User Story')]);
      await pA;
      const resB = ListToolsResultSchema.parse(await pB);
      assert.ok(resB.tools.length > 0);
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);
      assert.ok(
        store.getStats().metadataEntries >= 2,
        'closing Server A must not prevent shared dynamic schema and form-layout cache population',
      );
      assert.notStrictEqual(
        handlesB.sharedMetadataCache.get(
          buildFormLayoutCacheKey('contoso', 'DemoProject', 'User Story'),
        ),
        undefined,
        'form layout entry must be cached in sharedMetadataCache after Server A closes',
      );
    } finally {
      await toolsPairB.close();
    }
  });

  void it('server.onclose() mid-flight prevents stale completion fetches from repopulating session cache', async () => {
    const deferred = createDeferred<Array<{ name: string }>>();
    const started = createDeferred<void>();
    const getProjects = mock.fn(() => {
      started.resolve();
      return deferred.promise;
    });

    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-onclose-completion',
        toolsets: ['projects'],
      },
      {
        webApiFactory: () =>
          Promise.resolve({
            getCoreApi: () => Promise.resolve({ getProjects }),
          } as unknown as WebApi),
      },
    );

    const pair = await connectClientPair(server);
    const pending = pair.client
      .complete({
        ref: { type: 'ref/prompt', name: 'sprint-standup' },
        argument: { name: 'projectId', value: '' },
      })
      .catch(() => undefined);

    await started.promise;
    await pair.close();
    deferred.resolve([{ name: 'StaleAfterClose' }]);
    await pending;

    // Re-trigger completion on the same server instance after close to verify
    // the stale fetch did not populate sessionCache (would serve stale without calling getProjects again).
    const pair2 = await connectClientPair(server);
    try {
      await pair2.client.complete({
        ref: { type: 'ref/prompt', name: 'sprint-standup' },
        argument: { name: 'projectId', value: '' },
      });
      assert.strictEqual(
        getProjects.mock.callCount(),
        2,
        'stale completion fetch resolved after server.onclose() must not repopulate sessionCache',
      );
    } finally {
      await pair2.close();
    }
  });

  void it('roots/list_changed mid-flight prevents stale dynamic work-item schema fetch from poisoning session cache', async () => {
    let activeRoot = 'file:///workspace/project-alpha';
    const deferredAlpha =
      createDeferred<Array<ReturnType<typeof makeRawWorkItemType>>>();
    const alphaStarted = createDeferred<void>();
    let fetchCount = 0;

    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-roots-race',
        toolsets: ['work-items'],
      },
      {
        detectGitRemote: (cwd) => ({
          orgUrl: 'https://dev.azure.com/contoso',
          project: cwd.endsWith('project-alpha')
            ? 'ProjectAlpha'
            : 'ProjectBeta',
          isCloud: true,
        }),
        webApiFactory: () =>
          Promise.resolve({
            getWorkItemTrackingApi: () =>
              Promise.resolve({
                getWorkItemTypes: (project: string) => {
                  fetchCount += 1;
                  if (project === 'ProjectAlpha' && fetchCount === 1) {
                    alphaStarted.resolve();
                    return deferredAlpha.promise;
                  }
                  return Promise.resolve([
                    makeRawWorkItemType(
                      project === 'ProjectBeta' ? 'BetaStory' : 'AlphaFresh',
                    ),
                  ]);
                },
                getFields: () => Promise.resolve([]),
              }),
          } as unknown as WebApi),
      },
    );

    const pair = await connectClientPair(server, {
      rootsHandler: () => Promise.resolve({ roots: [{ uri: activeRoot }] }),
    });
    try {
      const staleListPromise = pair.client.listTools();
      await alphaStarted.promise;

      activeRoot = 'file:///workspace/project-beta';
      await pair.client.sendRootsListChanged();
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });

      deferredAlpha.resolve([makeRawWorkItemType('AlphaStale')]);
      await staleListPromise;

      // Switch back to ProjectAlpha: if stale result had been cached, fetchCount would stay at 1.
      activeRoot = 'file:///workspace/project-alpha';
      await pair.client.sendRootsListChanged();
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });

      await pair.client.listTools();
      assert.strictEqual(
        fetchCount,
        2,
        'stale dynamic schema fetch from prior rootsGeneration must not be cached',
      );
    } finally {
      await pair.close();
    }
  });

  void it('resolveWorkspaceHint does not repopulate session cache when server.onclose() fires mid-flight', async () => {
    const deferredRoots = createDeferred<{ roots: Array<{ uri: string }> }>();
    const rootsStarted = createDeferred<void>();
    let listRootsCalls = 0;

    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat-workspace-hint-onclose',
        toolsets: ['projects'],
      },
      {
        detectGitRemote: () => ({
          orgUrl: 'https://dev.azure.com/contoso',
          project: 'DetectedProject',
          isCloud: true,
        }),
        webApiFactory: () =>
          Promise.resolve({
            getCoreApi: () =>
              Promise.resolve({
                getProjects: () => Promise.resolve([]),
              }),
          } as unknown as WebApi),
      },
    );

    const pair1 = await connectClientPair(server, {
      rootsHandler: () => {
        listRootsCalls += 1;
        rootsStarted.resolve();
        return deferredRoots.promise;
      },
    });
    const pending = pair1.client
      .complete({
        ref: { type: 'ref/prompt', name: 'sprint-standup' },
        argument: { name: 'projectId', value: '' },
      })
      .catch(() => undefined);

    await rootsStarted.promise;
    await pair1.close();
    deferredRoots.resolve({
      roots: [{ uri: 'file:///workspace/stale-project' }],
    });
    await pending;

    const pair2 = await connectClientPair(server, {
      rootsHandler: () => {
        listRootsCalls += 1;
        return Promise.resolve({
          roots: [{ uri: 'file:///workspace/fresh-project' }],
        });
      },
    });
    try {
      await pair2.client.complete({
        ref: { type: 'ref/prompt', name: 'sprint-standup' },
        argument: { name: 'projectId', value: '' },
      });
      assert.strictEqual(
        listRootsCalls,
        2,
        'stale resolveWorkspaceHint resolved after server.onclose() must not repopulate sessionCache',
      );
    } finally {
      await pair2.close();
    }
  });
});

interface OxcParserApi {
  readonly parseSync: (
    filename: string,
    sourceText: string,
    options?: { readonly lang?: 'js' | 'jsx' | 'ts' | 'tsx' | 'dts' },
  ) => {
    readonly program: { readonly body?: readonly unknown[] };
    readonly errors: ReadonlyArray<{ readonly message: string }>;
  };
  readonly visitorKeys: Readonly<Record<string, readonly string[]>>;
}

const requireFromRepo = createRequire(
  pathToFileURL(path.join(REPO_ROOT, 'package.json')),
);
const { parseSync, visitorKeys } = requireFromRepo(
  'oxc-parser',
) as OxcParserApi;

type AstNode = Record<string, unknown> & { readonly type: string };

const WRAPPER_NODE_TYPES = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'ParenthesizedExpression',
]);

const MUTATING_COLLECTION_METHODS = new Set(['set', 'add', 'delete', 'clear']);

/**
 * Explicit allowlist of empty-initialized top-level Maps/Sets in `src/` that
 * are either populated once at module initialization (static lookup table) or
 * explicitly size-bounded with a constant cap.
 */
const ALLOWED_TOP_LEVEL_MUTABLE_COLLECTIONS = new Set<string>([
  // Static tool-name -> toolset lookup populated once from KNOWN_TOOLS_BY_TOOLSET at module load
  'src/features/toolset-loader.ts::TOOL_NAME_TO_TOOLSET',
  // Explicitly bounded by MAX_SOURCE_CACHE_ENTRIES = 512
  'src/shared/security/spotlighting.ts::sanitizedSourceCache',
  'src/shared/security/spotlighting.ts::toolSourceLabelCache',
]);

function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

function unwrapExpression(node: unknown): AstNode | null {
  let current = node;
  while (isAstNode(current) && WRAPPER_NODE_TYPES.has(current.type)) {
    current = current['expression'];
  }
  return isAstNode(current) ? current : null;
}

function collectMutatedIdentifiers(program: AstNode): ReadonlySet<string> {
  const mutated = new Set<string>();

  const visit = (node: unknown): void => {
    if (!isAstNode(node)) {
      return;
    }
    if (node.type === 'CallExpression' && isAstNode(node['callee'])) {
      const callee = unwrapExpression(node['callee']);
      if (
        callee &&
        callee.type === 'MemberExpression' &&
        callee['computed'] !== true &&
        isAstNode(callee['object']) &&
        callee['object'].type === 'Identifier' &&
        typeof callee['object']['name'] === 'string' &&
        isAstNode(callee['property']) &&
        callee['property'].type === 'Identifier' &&
        typeof callee['property']['name'] === 'string' &&
        MUTATING_COLLECTION_METHODS.has(callee['property']['name'])
      ) {
        mutated.add(callee['object']['name']);
      }
    }
    const keys = visitorKeys[node.type];
    if (!keys) {
      return;
    }
    for (const key of keys) {
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          visit(item);
        }
      } else {
        visit(child);
      }
    }
  };

  visit(program);
  return mutated;
}

function findUnboundedTopLevelCaches(
  relPath: string,
  source: string,
): readonly string[] {
  const parsed = parseSync(relPath, source, { lang: 'ts' });
  const violations: string[] = parsed.errors.map(
    (err) => `${relPath}: parse error: ${err.message}`,
  );
  const program = parsed.program as AstNode;
  const body = Array.isArray(program['body']) ? program['body'] : [];
  const mutatedIdentifiers = collectMutatedIdentifiers(program);

  for (const stmt of body) {
    if (!isAstNode(stmt)) {
      continue;
    }
    const decl =
      stmt.type === 'ExportNamedDeclaration' && isAstNode(stmt['declaration'])
        ? stmt['declaration']
        : stmt;
    if (
      decl.type !== 'VariableDeclaration' ||
      !Array.isArray(decl['declarations'])
    ) {
      continue;
    }
    for (const entry of decl['declarations']) {
      if (!isAstNode(entry)) {
        continue;
      }
      const init = unwrapExpression(entry['init']);
      if (
        !init ||
        init.type !== 'NewExpression' ||
        !isAstNode(init['callee']) ||
        init['callee'].type !== 'Identifier'
      ) {
        continue;
      }
      const ctorName = init['callee']['name'];
      if (ctorName !== 'Map' && ctorName !== 'Set') {
        continue;
      }
      const varName =
        isAstNode(entry['id']) &&
        entry['id'].type === 'Identifier' &&
        typeof entry['id']['name'] === 'string'
          ? entry['id']['name']
          : '<destructured>';
      const argCount = Array.isArray(init['arguments'])
        ? init['arguments'].length
        : 0;
      const key = `${relPath}::${varName}`;

      // Static read-only lookup table initialized with entries and never mutated.
      if (argCount >= 1 && !mutatedIdentifiers.has(varName)) {
        continue;
      }
      if (ALLOWED_TOP_LEVEL_MUTABLE_COLLECTIONS.has(key)) {
        continue;
      }
      violations.push(
        `${key}: unbounded top-level new ${ctorName}() cache (use BoundedLruMap, WeakMap, or HttpCredentialCacheStore)`,
      );
    }
  }

  return violations;
}

function collectProductionSourceFiles(
  dir: string,
  out: string[] = [],
): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'test' || entry.name === '__test__') {
        continue;
      }
      collectProductionSourceFiles(fullPath, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.includes('.spec.')) {
      out.push(fullPath);
    }
  }
  return out;
}

void describe('Category 2 Guard 5: Static AST guardrail for unbounded module-level caches (oxc-parser)', () => {
  void it('detector flags synthetic unbounded top-level Map/Set caches and allows WeakMap, BoundedLruMap, and read-only lookup tables', () => {
    const badSource = `
      const requestCache = new Map<string, unknown>();
      const seenKeys = new Set<string>();
      export function record(k: string, v: unknown) {
        requestCache.set(k, v);
        seenKeys.add(k);
      }
    `;
    const badViolations = findUnboundedTopLevelCaches(
      'src/synthetic/bad.ts',
      badSource,
    );
    assert.strictEqual(badViolations.length, 2);
    const [v0, v1] = badViolations;
    assert.ok(v0 !== undefined && v1 !== undefined);
    assert.match(v0, /requestCache/);
    assert.match(v1, /seenKeys/);

    const goodSource = `
      const LOOKUP_SET = new Set(['a', 'b']);
      const LOOKUP_MAP = new Map([['a', 1]]);
      const weak = new WeakMap<object, string>();
      const bounded = new BoundedLruMap<string, string>(64);
      export function read(k: string) {
        return LOOKUP_SET.has(k) ? LOOKUP_MAP.get(k) : bounded.get(k);
      }
    `;
    const goodViolations = findUnboundedTopLevelCaches(
      'src/synthetic/good.ts',
      goodSource,
    );
    assert.deepStrictEqual(goodViolations, []);
  });

  void it('no production module in src/ introduces an unapproved unbounded top-level Map or Set cache', () => {
    const files = collectProductionSourceFiles(path.join(REPO_ROOT, 'src'));
    assert.ok(
      files.length > 50,
      'expected to scan all production files in src/',
    );

    const violations: string[] = [];
    for (const fullPath of files) {
      const relPath = path.relative(REPO_ROOT, fullPath).replaceAll('\\', '/');
      const source = fs.readFileSync(fullPath, 'utf8');
      violations.push(...findUnboundedTopLevelCaches(relPath, source));
    }

    assert.deepStrictEqual(violations, []);
  });
});
