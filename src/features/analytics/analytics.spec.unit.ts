import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuthenticationMethod } from '../../shared/auth/index.ts';
import {
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/index.ts';
import { createHttpClient, HttpError } from '../../shared/http/http-client.ts';
import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '../../shared/http/http-client.ts';
import { createAzureDevOpsSession } from '../../shared/session/azure-devops-session.ts';
import type {
  SharedMetadataCacheHandle,
  ToolContext,
} from '../../shared/session/azure-devops-session.ts';
import { HttpCredentialCacheStore } from '../../transport/http-credential-cache.ts';
import {
  ANALYTICS_METADATA_CACHE_PREFIX,
  analyticsFeature,
  analyticsTools,
  buildAnalyticsMetadataCacheKey,
  compileAnalyticsMetricPreset,
  getAnalyticsMetrics,
  getAnalyticsSchema,
  queryAnalytics,
} from './index.ts';

interface RecordedRequest {
  method: string;
  url: string;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
}

function createMockToolContext(
  responder: (
    req: RecordedRequest,
  ) => HttpResponse<unknown> | Promise<HttpResponse<unknown>>,
  overrides: {
    organizationUrl?: string;
    defaultProject?: string;
    sharedMetadataCache?: SharedMetadataCacheHandle;
  } = {},
): { ctx: ToolContext; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const request = async <T = unknown>(
    options: HttpRequestOptions,
  ): Promise<HttpResponse<T>> => {
    const rec: RecordedRequest = {
      method: options.method ?? 'GET',
      url: options.url,
      query: options.query,
      headers: options.headers,
      body: options.body,
    };
    requests.push(rec);
    return (await Promise.resolve(responder(rec))) as HttpResponse<T>;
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

  const ctx = createAzureDevOpsSession(
    {
      organizationUrl:
        overrides.organizationUrl ?? 'https://dev.azure.com/myorg',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat-12345',
      defaultProject: overrides.defaultProject ?? 'DemoProject',
    },
    {
      httpClient,
      ...(overrides.sharedMetadataCache
        ? { sharedMetadataCache: overrides.sharedMetadataCache }
        : {}),
    },
  );

  return { ctx, requests };
}

const SAMPLE_METADATA_XML = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Microsoft.VisualStudio.Services.Analytics.Model" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="WorkItem">
        <Key><PropertyRef Name="WorkItemId" /></Key>
        <Property Name="WorkItemId" Type="Edm.Int32" Nullable="false" />
        <Property Name="CycleTimeDays" Type="Edm.Double" />
        <Property Name="Custom_Team" Type="Edm.String" />
        <Property Name="Custom_RiskScore" Type="Edm.Int32" />
        <NavigationProperty Name="Area" Type="Microsoft.VisualStudio.Services.Analytics.Model.Area" />
        <NavigationProperty Name="Iteration" Type="Microsoft.VisualStudio.Services.Analytics.Model.Iteration" />
        <NavigationProperty Name="AssignedTo" Type="Microsoft.VisualStudio.Services.Analytics.Model.User" />
      </EntityType>
      <EntityType Name="WorkItemSnapshot">
        <Key><PropertyRef Name="DateSK" /></Key>
        <Property Name="DateSK" Type="Edm.Int32" Nullable="false" />
      </EntityType>
      <EntityContainer Name="Analytics">
        <EntitySet Name="WorkItems" EntityType="Microsoft.VisualStudio.Services.Analytics.Model.WorkItem" />
        <EntitySet Name="WorkItemSnapshot" EntityType="Microsoft.VisualStudio.Services.Analytics.Model.WorkItemSnapshot" />
        <EntitySet Name="PipelineRuns" EntityType="Microsoft.VisualStudio.Services.Analytics.Model.PipelineRun" />
        <EntitySet Name="TestResultsDaily" EntityType="Microsoft.VisualStudio.Services.Analytics.Model.TestResultDaily" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

void describe('Analytics feature module & handlers', () => {
  void it('exports analyticsFeature and 3 read-only tools with full annotations and security/lag caveats', () => {
    assert.equal(analyticsFeature.toolset, 'analytics');
    assert.equal(analyticsFeature.tools, analyticsTools);
    assert.deepEqual(analyticsTools.map((t) => t.name).sort(), [
      'get_analytics_metrics',
      'get_analytics_schema',
      'query_analytics',
    ]);

    for (const tool of analyticsTools) {
      assert.equal(tool.readOnly, true);
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool.annotations.destructiveHint, false);
      assert.equal(tool.annotations.idempotentHint, true);
      assert.equal(tool.annotations.openWorldHint, true);

      const def = tool.toDefinition();
      assert.ok(def.inputSchema && typeof def.inputSchema === 'object');
    }

    const queryTool = analyticsTools.find((t) => t.name === 'query_analytics');
    assert.ok(queryTool);
    assert.match(queryTool.description, /no area-path-level security/i);
    assert.match(queryTool.description, /eventual consistency lag/i);
  });

  void it('get_analytics_schema lists entity sets and inspects a specific entitySet with Custom_* fields', async () => {
    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/xml' },
      data: SAMPLE_METADATA_XML,
    }));

    const summary = await getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
    });
    assert.ok('entitySets' in summary);
    assert.equal(summary.entitySetCount, 4);
    const snapshot = summary.entitySets.find(
      (es) => es.name === 'WorkItemSnapshot',
    );
    assert.equal(snapshot?.isSnapshot, true);
    assert.equal(snapshot?.requiresAggregation, true);
    assert.equal(
      requests[0].url,
      'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview/$metadata',
    );

    const detail = await getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    assert.ok('properties' in detail);
    assert.equal(detail.entitySet, 'WorkItems');
    assert.deepEqual(
      detail.customProperties.map((p) => p.name),
      ['Custom_Team', 'Custom_RiskScore'],
    );
    assert.deepEqual(
      detail.navigationProperties.map((n) => n.name),
      ['Area', 'Iteration', 'AssignedTo'],
    );

    // Unknown entitySet in metadata returns ResourceNotFoundError listing available sets
    await assert.rejects(
      () =>
        getAnalyticsSchema(ctx, {
          projectId: 'DemoProject',
          scope: 'project',
          version: 'v3.0-preview',
          entitySet: 'NonExistentSet',
        }),
      AzureDevOpsResourceNotFoundError,
    );

    // Summary, detail, and unknown entitySet lookup against the same odataBaseUrl share 1 HTTP request
    assert.equal(requests.length, 1);
  });

  void it('get_analytics_schema deduplicates concurrent requests for the same odataBaseUrl into 1 HTTP call', async () => {
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });

    const { ctx, requests } = createMockToolContext(async () => {
      await fetchGate;
      return {
        status: 200,
        headers: { 'content-type': 'application/xml' },
        data: SAMPLE_METADATA_XML,
      };
    });

    const p1 = getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    const p2 = getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItemSnapshot',
    });

    releaseFetch();
    const [workItemsSchema, snapshotSchema] = await Promise.all([p1, p2]);

    assert.equal(requests.length, 1);
    assert.ok('properties' in workItemsSchema);
    assert.equal(workItemsSchema.entitySet, 'WorkItems');
    assert.ok('properties' in snapshotSchema);
    assert.equal(snapshotSchema.entitySet, 'WorkItemSnapshot');
    assert.equal(snapshotSchema.isSnapshot, true);
  });

  void it('get_analytics_schema refreshes metadata after cache TTL expires', async () => {
    let currentTimeMs = Date.now() + 60_000;
    const now = () => currentTimeMs;
    let fetchCount = 0;

    const { ctx, requests } = createMockToolContext(() => {
      fetchCount += 1;
      const customField =
        fetchCount === 1 ? 'Custom_Team' : 'Custom_RefreshedField';
      return {
        status: 200,
        headers: { 'content-type': 'application/xml' },
        data: SAMPLE_METADATA_XML.replace('Custom_Team', customField),
      };
    });

    const first = await getAnalyticsSchema(
      ctx,
      {
        projectId: 'DemoProject',
        scope: 'project',
        version: 'v3.0-preview',
        entitySet: 'WorkItems',
      },
      { ttlMs: 5_000, now },
    );
    assert.ok('properties' in first);
    assert.ok(first.customProperties.some((p) => p.name === 'Custom_Team'));
    assert.equal(requests.length, 1);

    // Within TTL window -> cache hit
    currentTimeMs += 4_999;
    const cached = await getAnalyticsSchema(
      ctx,
      {
        projectId: 'DemoProject',
        scope: 'project',
        version: 'v3.0-preview',
        entitySet: 'WorkItems',
      },
      { ttlMs: 5_000, now },
    );
    assert.ok('properties' in cached);
    assert.ok(cached.customProperties.some((p) => p.name === 'Custom_Team'));
    assert.equal(requests.length, 1);

    // At/past TTL expiration -> fresh HTTP request and updated cache entry
    currentTimeMs += 1;
    const refreshed = await getAnalyticsSchema(
      ctx,
      {
        projectId: 'DemoProject',
        scope: 'project',
        version: 'v3.0-preview',
        entitySet: 'WorkItems',
      },
      { ttlMs: 5_000, now },
    );
    assert.ok('properties' in refreshed);
    assert.ok(
      refreshed.customProperties.some(
        (p) => p.name === 'Custom_RefreshedField',
      ),
    );
    assert.equal(requests.length, 2);
  });

  void it('get_analytics_schema does not cache HTTP or XML parse failures and retries cleanly on recovery', async () => {
    let attempt = 0;
    const { ctx, requests } = createMockToolContext(() => {
      attempt += 1;
      if (attempt === 1) {
        throw new HttpError({
          message: 'Service Unavailable',
          status: 503,
          statusText: 'Service Unavailable',
          url: 'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview/$metadata',
        });
      }
      if (attempt === 2) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          data: '<html>not edmx</html>',
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'application/xml' },
        data: SAMPLE_METADATA_XML,
      };
    });

    const cacheKey = buildAnalyticsMetadataCacheKey(
      'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview',
    );

    // Attempt 1: HTTP 503 failure
    await assert.rejects(() =>
      getAnalyticsSchema(ctx, {
        projectId: 'DemoProject',
        scope: 'project',
        version: 'v3.0-preview',
      }),
    );
    assert.equal(ctx.sessionCache?.has(cacheKey), false);
    assert.equal(requests.length, 1);

    // Attempt 2: malformed XML parse failure
    await assert.rejects(() =>
      getAnalyticsSchema(ctx, {
        projectId: 'DemoProject',
        scope: 'project',
        version: 'v3.0-preview',
      }),
    );
    assert.equal(ctx.sessionCache?.has(cacheKey), false);
    assert.equal(requests.length, 2);

    // Attempt 3: upstream recovers and populates cache
    const recovered = await getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
    });
    assert.ok('entitySets' in recovered);
    assert.equal(recovered.entitySetCount, 4);
    assert.equal(ctx.sessionCache?.has(cacheKey), true);
    assert.equal(requests.length, 3);

    // Subsequent call uses the recovered cached metadata
    const cachedDetail = await getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    assert.ok('properties' in cachedDetail);
    assert.equal(requests.length, 3);
  });

  void it('get_analytics_schema isolates cache entries by projectId, scope, version, organizationId, and session', async () => {
    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/xml' },
      data: SAMPLE_METADATA_XML,
    }));

    // 1. Project A, project scope, v3.0-preview, default org
    await getAnalyticsSchema(ctx, {
      projectId: 'ProjectA',
      scope: 'project',
      version: 'v3.0-preview',
    });
    // 2. Project B -> distinct cache key
    await getAnalyticsSchema(ctx, {
      projectId: 'ProjectB',
      scope: 'project',
      version: 'v3.0-preview',
    });
    // 3. Organization scope -> distinct cache key
    await getAnalyticsSchema(ctx, {
      scope: 'organization',
      version: 'v3.0-preview',
    });
    // 4. Different OData version -> distinct cache key
    await getAnalyticsSchema(ctx, {
      projectId: 'ProjectA',
      scope: 'project',
      version: 'v4.0-preview',
    });
    // 5. Different organizationId -> distinct cache key
    await getAnalyticsSchema(ctx, {
      projectId: 'ProjectA',
      scope: 'project',
      version: 'v3.0-preview',
      organizationId: 'otherorg',
    });

    assert.equal(requests.length, 5);

    // Repeating each combination hits the cache (0 additional HTTP requests)
    await getAnalyticsSchema(ctx, {
      projectId: 'ProjectA',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    await getAnalyticsSchema(ctx, {
      projectId: 'ProjectB',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    await getAnalyticsSchema(ctx, {
      scope: 'organization',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    await getAnalyticsSchema(ctx, {
      projectId: 'ProjectA',
      scope: 'project',
      version: 'v4.0-preview',
      entitySet: 'WorkItems',
    });
    await getAnalyticsSchema(ctx, {
      projectId: 'ProjectA',
      scope: 'project',
      version: 'v3.0-preview',
      organizationId: 'otherorg',
      entitySet: 'WorkItems',
    });
    assert.equal(requests.length, 5);

    // A separate session never shares cache entries with the first session
    const otherSession = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/xml' },
      data: SAMPLE_METADATA_XML,
    }));
    await getAnalyticsSchema(otherSession.ctx, {
      projectId: 'ProjectA',
      scope: 'project',
      version: 'v3.0-preview',
    });
    assert.equal(otherSession.requests.length, 1);
  });

  void it('get_analytics_schema enforces bounded cache eviction without touching unrelated sessionCache keys', async () => {
    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/xml' },
      data: SAMPLE_METADATA_XML,
    }));

    ctx.sessionCache?.set('unrelated:key', { keep: true });

    await getAnalyticsSchema(
      ctx,
      { projectId: 'Proj1', scope: 'project', version: 'v3.0-preview' },
      { maxEntries: 2 },
    );
    await getAnalyticsSchema(
      ctx,
      { projectId: 'Proj2', scope: 'project', version: 'v3.0-preview' },
      { maxEntries: 2 },
    );
    await getAnalyticsSchema(
      ctx,
      { projectId: 'Proj3', scope: 'project', version: 'v3.0-preview' },
      { maxEntries: 2 },
    );

    assert.equal(requests.length, 3);
    assert.deepEqual(ctx.sessionCache?.get('unrelated:key'), { keep: true });

    const analyticsKeys = Array.from(ctx.sessionCache?.keys() ?? []).filter(
      (k) => k.startsWith(ANALYTICS_METADATA_CACHE_PREFIX),
    );
    assert.equal(analyticsKeys.length, 2);
    assert.equal(
      ctx.sessionCache?.has(
        buildAnalyticsMetadataCacheKey(
          'https://analytics.dev.azure.com/myorg/Proj1/_odata/v3.0-preview',
        ),
      ),
      false,
    );
    assert.equal(
      ctx.sessionCache?.has(
        buildAnalyticsMetadataCacheKey(
          'https://analytics.dev.azure.com/myorg/Proj2/_odata/v3.0-preview',
        ),
      ),
      true,
    );
    assert.equal(
      ctx.sessionCache?.has(
        buildAnalyticsMetadataCacheKey(
          'https://analytics.dev.azure.com/myorg/Proj3/_odata/v3.0-preview',
        ),
      ),
      true,
    );
  });

  void it('get_analytics_schema falls back to direct HTTP fetch when sessionCache is undefined and prevents caller mutation of cached data', async () => {
    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/xml' },
      data: SAMPLE_METADATA_XML,
    }));

    const ctxWithoutCache: ToolContext = {
      ...ctx,
      sessionCache: undefined,
    };

    await getAnalyticsSchema(ctxWithoutCache, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
    });
    await getAnalyticsSchema(ctxWithoutCache, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    assert.equal(requests.length, 2);

    // Caller mutations on cached detail response must not corrupt cached ParsedEdmxMetadata
    const firstDetail = await getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    assert.ok('properties' in firstDetail);
    (firstDetail.keys as unknown as string[]).push('InjectedKey');
    (firstDetail.properties as unknown as { name: string }[])[0].name =
      'MutatedName';
    (firstDetail.properties as unknown as { name: string }[]).push({
      name: 'Extra',
    });
    (firstDetail.navigationProperties as unknown as { name: string }[]).pop();

    const secondDetail = await getAnalyticsSchema(ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    assert.ok('properties' in secondDetail);
    assert.deepEqual(secondDetail.keys, ['WorkItemId']);
    assert.equal(secondDetail.properties[0].name, 'WorkItemId');
    assert.equal(secondDetail.properties.length, 4);
    assert.equal(secondDetail.navigationProperties.length, 3);
    // Only 1 additional HTTP request was made for the cached session
    assert.equal(requests.length, 3);
  });

  void it('get_analytics_schema uses sharedMetadataCache.coalesce to deduplicate concurrent fetches across distinct contexts', async () => {
    let fetchCount = 0;
    let resolveFetch!: (value: HttpResponse<unknown>) => void;
    const pendingFetch = new Promise<HttpResponse<unknown>>((resolve) => {
      resolveFetch = resolve;
    });

    const backingStore = new Map<string, unknown>();
    const inFlight = new Map<string, Promise<unknown>>();
    let coalesceCalls = 0;

    const makeSharedHandle = () => ({
      get: (key: string) => backingStore.get(key),
      set: (key: string, value: unknown) => {
        backingStore.set(key, value);
      },
      delete: (key: string) => backingStore.delete(key),
      coalesce: <T>(key: string, loader: () => Promise<T>): Promise<T> => {
        coalesceCalls += 1;
        const existing = inFlight.get(key) as Promise<T> | undefined;
        if (existing) {
          return existing;
        }
        const promise = loader().finally(() => {
          if (inFlight.get(key) === promise) {
            inFlight.delete(key);
          }
        });
        inFlight.set(key, promise);
        return promise;
      },
    });

    const { ctx: base1 } = createMockToolContext(() => {
      fetchCount += 1;
      return pendingFetch;
    });
    const { ctx: base2 } = createMockToolContext(() => {
      fetchCount += 1;
      return pendingFetch;
    });

    // Distinct wrapper handles (simulating stateless HTTP requests sharing one pool)
    const ctx1: ToolContext = {
      ...base1,
      sharedMetadataCache: makeSharedHandle(),
    };
    const ctx2: ToolContext = {
      ...base2,
      sharedMetadataCache: makeSharedHandle(),
    };

    const p1 = getAnalyticsSchema(ctx1, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
    });
    const p2 = getAnalyticsSchema(ctx2, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });

    resolveFetch({
      status: 200,
      headers: { 'content-type': 'application/xml' },
      data: SAMPLE_METADATA_XML,
    });

    const [summary, detail] = await Promise.all([p1, p2]);
    assert.equal(fetchCount, 1);
    assert.equal(coalesceCalls, 2);
    assert.ok('entitySets' in summary);
    assert.ok('properties' in detail);
    assert.equal(detail.entitySet, 'WorkItems');
  });

  void it('get_analytics_schema prefers sharedMetadataCache across stateless contexts without calling entries()', async () => {
    const backing = new Map<string, unknown>();
    // Minimal SharedMetadataCacheHandle with only get/set/delete (no entries() method)
    const sharedMetadataCache: SharedMetadataCacheHandle = {
      get: (key) => backing.get(key),
      set: (key, value) => {
        backing.set(key, value);
      },
      delete: (key) => backing.delete(key),
    };

    const req1 = createMockToolContext(
      () => ({
        status: 200,
        headers: { 'content-type': 'application/xml' },
        data: SAMPLE_METADATA_XML,
      }),
      { sharedMetadataCache },
    );
    const req2 = createMockToolContext(
      () => ({
        status: 200,
        headers: { 'content-type': 'application/xml' },
        data: SAMPLE_METADATA_XML,
      }),
      { sharedMetadataCache },
    );

    const summary = await getAnalyticsSchema(req1.ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
    });
    assert.ok('entitySets' in summary);
    assert.equal(summary.entitySetCount, 4);
    assert.equal(req1.requests.length, 1);

    // Second stateless context with a fresh sessionCache hits sharedMetadataCache
    const detail = await getAnalyticsSchema(req2.ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    assert.ok('properties' in detail);
    assert.equal(detail.entitySet, 'WorkItems');
    assert.equal(req2.requests.length, 0);
    assert.equal(req1.ctx.sessionCache?.size, 0);
    assert.equal(req2.ctx.sessionCache?.size, 0);
  });

  void it('get_analytics_schema isolates sharedMetadataCache entries by credential partition in HttpCredentialCacheStore', async () => {
    const store = new HttpCredentialCacheStore();
    const patAlphaReq1 = createMockToolContext(
      () => ({
        status: 200,
        headers: { 'content-type': 'application/xml' },
        data: SAMPLE_METADATA_XML.replace('Custom_Team', 'Custom_AlphaField'),
      }),
      {
        sharedMetadataCache: store.createScopedHandles({
          personalAccessToken: 'pat-alpha',
        }).sharedMetadataCache,
      },
    );
    const patBetaReq1 = createMockToolContext(
      () => ({
        status: 200,
        headers: { 'content-type': 'application/xml' },
        data: SAMPLE_METADATA_XML.replace('Custom_Team', 'Custom_BetaField'),
      }),
      {
        sharedMetadataCache: store.createScopedHandles({
          personalAccessToken: 'pat-beta',
        }).sharedMetadataCache,
      },
    );
    const patAlphaReq2 = createMockToolContext(
      () => {
        throw new Error('should hit pat-alpha sharedMetadataCache');
      },
      {
        sharedMetadataCache: store.createScopedHandles({
          personalAccessToken: 'pat-alpha',
        }).sharedMetadataCache,
      },
    );

    const alpha1 = await getAnalyticsSchema(patAlphaReq1.ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    const beta1 = await getAnalyticsSchema(patBetaReq1.ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    assert.ok('customProperties' in alpha1);
    assert.ok('customProperties' in beta1);
    assert.ok(
      alpha1.customProperties.some((p) => p.name === 'Custom_AlphaField'),
    );
    assert.ok(
      beta1.customProperties.some((p) => p.name === 'Custom_BetaField'),
    );
    assert.equal(patAlphaReq1.requests.length, 1);
    assert.equal(patBetaReq1.requests.length, 1);

    // Sequential stateless request with pat-alpha reuses pat-alpha's cached metadata
    const alpha2 = await getAnalyticsSchema(patAlphaReq2.ctx, {
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      entitySet: 'WorkItems',
    });
    assert.ok('customProperties' in alpha2);
    assert.ok(
      alpha2.customProperties.some((p) => p.name === 'Custom_AlphaField'),
    );
    assert.equal(patAlphaReq2.requests.length, 0);

    // Clearing the credential store invalidates cached analytics metadata
    store.clear();
    await assert.rejects(
      () =>
        getAnalyticsSchema(patAlphaReq2.ctx, {
          projectId: 'DemoProject',
          scope: 'project',
          version: 'v3.0-preview',
          entitySet: 'WorkItems',
        }),
      /should hit pat-alpha sharedMetadataCache/,
    );
  });

  void it('query_analytics executes project-scoped, org-scoped, and on-prem Server queries', async () => {
    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: {
        '@odata.context':
          'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview/$metadata#WorkItems',
        '@odata.count': 2,
        value: [{ WorkItemId: 101, State: 'Active' }],
      },
    }));

    const res = await queryAnalytics(ctx, {
      entitySet: 'WorkItems',
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      select: ['WorkItemId', 'State'],
      filter: "State eq 'Active'",
      orderby: 'WorkItemId asc',
      top: 1,
      count: true,
    });

    assert.equal(res['@odata.count'], 2);
    assert.equal(res.returnedCount, 1);
    assert.equal(res.value[0].WorkItemId, 101);
    assert.equal(
      requests[0].url,
      'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview/WorkItems',
    );
    assert.equal(requests[0].query?.$count, 'true');
    assert.equal(requests[0].query?.$top, 1);

    // Org-scoped omits project segment even when defaultProject is set
    await queryAnalytics(ctx, {
      entitySet: 'WorkItems',
      scope: 'organization',
      version: 'v3.0-preview',
      select: ['WorkItemId'],
    });
    assert.equal(
      requests[1].url,
      'https://analytics.dev.azure.com/myorg/_odata/v3.0-preview/WorkItems',
    );

    // On-prem Server routes to collection base URL
    const serverMock = createMockToolContext(
      () => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: { value: [] },
      }),
      { organizationUrl: 'https://ado.corp:8080/tfs/DefaultCollection' },
    );
    await queryAnalytics(serverMock.ctx, {
      entitySet: 'WorkItems',
      scope: 'project',
      version: 'v3.0-preview',
    });
    assert.equal(
      serverMock.requests[0].url,
      'https://ado.corp:8080/tfs/DefaultCollection/DemoProject/_odata/v3.0-preview/WorkItems',
    );
    // Injected safe default $select
    assert.ok(
      typeof serverMock.requests[0].query?.$select === 'string' &&
        serverMock.requests[0].query.$select.includes('WorkItemId'),
    );
  });

  void it('query_analytics upgrades >2,800-char GET queries to single-op POST $batch', async () => {
    const respBoundary = 'batchresponse_unit_test';
    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: {
        'content-type': `multipart/mixed; boundary=${respBoundary}`,
      },
      data:
        `--${respBoundary}\r\n` +
        `Content-Type: application/http\r\n` +
        `Content-Transfer-Encoding: binary\r\n\r\n` +
        `HTTP/1.1 200 OK\r\n` +
        `Content-Type: application/json\r\n\r\n` +
        `{"value":[{"WorkItemId":101,"Title":"Batch Result"}]}\r\n` +
        `--${respBoundary}--\r\n`,
    }));

    const longFilter = Array.from(
      { length: 180 },
      (_, idx) => `WorkItemId eq ${101 + idx}`,
    ).join(' or ');

    const res = await queryAnalytics(ctx, {
      entitySet: 'WorkItems',
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      select: ['WorkItemId', 'Title'],
      filter: longFilter,
    });

    assert.equal(res.usedBatch, true);
    assert.equal(res.value[0].WorkItemId, 101);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'POST');
    assert.equal(
      requests[0].url,
      'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview/$batch',
    );
    const body = String(requests[0].body ?? '');
    assert.equal((body.match(/^GET\s+/gm) ?? []).length, 1);
  });

  void it('query_analytics upgrades >2,800-char nextLink pagination URLs to single-op POST $batch and maps inner errors', async () => {
    const respBoundary = 'batchresponse_nextlink_test';
    const base =
      'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview/WorkItems';
    const longFilter = Array.from(
      { length: 180 },
      (_, idx) => `WorkItemId%20eq%20${101 + idx}`,
    ).join('%20or%20');
    const longNextLink = `${base}?$select=WorkItemId,Title&$filter=${longFilter}&$skiptoken=2`;

    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: {
        'content-type': `multipart/mixed; boundary=${respBoundary}`,
      },
      data:
        `--${respBoundary}\r\n` +
        `Content-Type: application/http\r\n` +
        `Content-Transfer-Encoding: binary\r\n\r\n` +
        `HTTP/1.1 200 OK\r\n` +
        `Content-Type: application/json\r\n\r\n` +
        `{"value":[{"WorkItemId":202,"Title":"Batch Page 2"}]}\r\n` +
        `--${respBoundary}--\r\n`,
    }));

    const res = await queryAnalytics(ctx, {
      entitySet: 'WorkItems',
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      nextLink: longNextLink,
    });

    assert.equal(res.usedBatch, true);
    assert.equal(res.value[0].WorkItemId, 202);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'POST');
    assert.equal(
      requests[0].url,
      'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview/$batch',
    );
    const body = String(requests[0].body ?? '');
    assert.equal((body.match(/^GET\s+/gm) ?? []).length, 1);
    assert.ok(body.includes('GET WorkItems?'));
    assert.ok(body.includes('$skiptoken=2'));

    // Inner 403 inside $batch maps cleanly to AzureDevOpsPermissionError
    const errMock = createMockToolContext(() => ({
      status: 200,
      headers: {
        'content-type': `multipart/mixed; boundary=${respBoundary}`,
      },
      data:
        `--${respBoundary}\r\n` +
        `Content-Type: application/http\r\n` +
        `Content-Transfer-Encoding: binary\r\n\r\n` +
        `HTTP/1.1 403 Forbidden\r\n` +
        `Content-Type: application/json\r\n\r\n` +
        `{"error":{"code":"VS403483","message":"View analytics required"}}\r\n` +
        `--${respBoundary}--\r\n`,
    }));

    await assert.rejects(
      () =>
        queryAnalytics(errMock.ctx, {
          entitySet: 'WorkItems',
          projectId: 'DemoProject',
          scope: 'project',
          version: 'v3.0-preview',
          nextLink: longNextLink,
        }),
      AzureDevOpsPermissionError,
    );
  });

  void it('query_analytics strips cross-origin @odata.nextLink and blocks untrusted nextLink input before HTTP', async () => {
    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: {
        '@odata.nextLink': 'https://evil.example/steal?token=1',
        value: [{ WorkItemId: 101 }],
      },
    }));

    const res = await queryAnalytics(ctx, {
      entitySet: 'WorkItems',
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      select: ['WorkItemId'],
    });
    assert.equal(res['@odata.nextLink'], undefined);
    assert.equal(res.nextLinkBlocked, true);
    assert.ok(res.warnings && res.warnings.length === 1);
    assert.ok(!JSON.stringify(res).includes('evil.example'));
    assert.equal(requests.length, 1);

    // Direct cross-origin nextLink input rejected with zero HTTP calls
    await assert.rejects(
      () =>
        queryAnalytics(ctx, {
          entitySet: 'WorkItems',
          projectId: 'DemoProject',
          scope: 'project',
          version: 'v3.0-preview',
          nextLink: 'https://evil.example/steal',
        }),
      AzureDevOpsValidationError,
    );
    assert.equal(requests.length, 1);
  });

  void it('query_analytics validates nextLink query options before HTTP and allows legitimate $skiptoken pages', async () => {
    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: {
        value: [{ WorkItemId: 202, Title: 'Page 2 Item' }],
      },
    }));

    const base =
      'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview/WorkItems';

    // Legitimate server-issued nextLink with $select, $top, and $skiptoken passes
    const page2 = await queryAnalytics(ctx, {
      entitySet: 'WorkItems',
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      nextLink: `${base}?$select=WorkItemId,Title&$top=2&$skiptoken=2`,
    });
    assert.equal(page2.returnedCount, 1);
    assert.equal(page2.value[0].WorkItemId, 202);
    assert.equal(requests.length, 1);

    // Legitimate minimal server-issued nextLink with only $skiptoken passes
    const page3 = await queryAnalytics(ctx, {
      entitySet: 'WorkItems',
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      nextLink: `${base}?$select=WorkItemId,Title&$expand=AssignedTo($select=UserName)&$skiptoken=4`,
    });
    assert.equal(page3.returnedCount, 1);
    assert.equal(requests.length, 2);

    // Smuggled query options in same-origin nextLink must be rejected with zero extra HTTP calls
    const maliciousNextLinks = [
      `${base}?$select=WorkItemId&$top=50000&$skiptoken=2`,
      `${base}?$select=WorkItemId&$top=abc&$skiptoken=2`,
      `${base}?$select=WorkItemId&$expand=Revisions&$skiptoken=2`,
      `${base}?$select=WorkItemId&$filter=ChangedDate%20ge%202026-11-01T00:00:00&$skiptoken=2`,
      `${base}?$select=WorkItemId&$filter=%24search%3Dsecret&$skiptoken=2`,
      `${base}?$select=WorkItemId&$top=10&$top=50000&$skiptoken=2`,
      `${base}?$select=WorkItemId&$search=secret&$skiptoken=2`,
    ];

    for (const badNextLink of maliciousNextLinks) {
      await assert.rejects(
        () =>
          queryAnalytics(ctx, {
            entitySet: 'WorkItems',
            projectId: 'DemoProject',
            scope: 'project',
            version: 'v3.0-preview',
            nextLink: badNextLink,
          }),
        AzureDevOpsValidationError,
        `Expected nextLink "${badNextLink}" to be rejected`,
      );
    }
    assert.equal(requests.length, 2);
  });

  void it('query_analytics surfaces actionable 403/404 Analytics guidance', async () => {
    const { ctx } = createMockToolContext(() => {
      throw new HttpError({
        message: 'Forbidden',
        status: 403,
        statusText: 'Forbidden',
        url: 'https://analytics.dev.azure.com/myorg/DemoProject/_odata/v3.0-preview/WorkItems',
        responseData: {
          error: { code: 'VS403483', message: 'View analytics required' },
        },
      });
    });

    await assert.rejects(
      () =>
        queryAnalytics(ctx, {
          entitySet: 'WorkItems',
          scope: 'project',
          version: 'v3.0-preview',
        }),
      (err: unknown) =>
        err instanceof AzureDevOpsPermissionError &&
        /View analytics/i.test(err.message) &&
        /vso\.analytics/i.test(err.message),
    );
  });

  void it('get_analytics_metrics compiles and runs all 6 curated $apply presets cleanly', async () => {
    const fixedNow = new Date('2026-11-25T12:00:00Z');
    const presets = [
      'pipeline_pass_rate',
      'pipeline_duration_percentiles',
      'flaky_tests',
      'failed_tests',
      'work_item_cycle_time',
      'work_item_counts',
    ] as const;

    for (const metric of presets) {
      const compiled = compileAnalyticsMetricPreset(
        {
          metric,
          scope: 'project',
          version: 'v3.0-preview',
          days: 14,
          pipelineName: "CI'Main",
          branchName: 'refs/heads/main',
          workflow: 'Build',
          workItemType: 'User Story',
          areaPath: 'DemoProject\\Backend',
          iterationPath: 'DemoProject\\Sprint 2',
        },
        fixedNow,
      );
      assert.ok(compiled.apply.includes('groupby('));
      assert.ok(compiled.apply.includes('aggregate('));
      // Ensure single quotes are safely escaped when pipelineName is embedded
      if (compiled.apply.includes('CI')) {
        assert.ok(compiled.apply.includes("'CI''Main'"));
      }
    }

    // Verify end-to-end enrichment on pipeline_pass_rate
    const { ctx, requests } = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: {
        value: [
          {
            Pipeline: { PipelineId: 10, PipelineName: 'CI-Main' },
            TotalRuns: 2,
            SucceededRuns: 1,
            FailedRuns: 1,
            PartiallySucceededRuns: 0,
            CanceledRuns: 0,
          },
        ],
      },
    }));

    const result = await getAnalyticsMetrics(ctx, {
      metric: 'pipeline_pass_rate',
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
    });

    assert.equal(result.entitySet, 'PipelineRuns');
    assert.equal(result.value[0].PassRatePercent, 50);
    assert.equal(requests.length, 1);
    assert.ok(typeof requests[0].query?.$apply === 'string');
  });

  void it('get_analytics_metrics computes accurate multi-day FailRatePercent/FlakyRatePercent using post-groupby filtering', async () => {
    const fixedNow = new Date('2026-11-25T12:00:00Z');

    // failed_tests: no pre-groupby ResultFailCount filter; post-groupby /filter(FailedCount gt 0)
    const failedCompiled = compileAnalyticsMetricPreset(
      {
        metric: 'failed_tests',
        scope: 'project',
        version: 'v3.0-preview',
        days: 14,
      },
      fixedNow,
    );
    const failedGroupByIdx = failedCompiled.apply.indexOf('groupby(');
    assert.ok(failedGroupByIdx > 0);
    const failedPreGroupBy = failedCompiled.apply.slice(0, failedGroupByIdx);
    assert.ok(!failedPreGroupBy.includes('ResultFailCount gt 0'));
    assert.ok(failedCompiled.apply.endsWith('/filter(FailedCount gt 0)'));

    // Without optional date/filter params, groupby starts immediately (no empty filter prefix)
    const failedNoFilter = compileAnalyticsMetricPreset(
      {
        metric: 'failed_tests',
        scope: 'project',
        version: 'v3.0-preview',
      },
      fixedNow,
    );
    assert.ok(failedNoFilter.apply.startsWith('groupby('));
    assert.ok(failedNoFilter.apply.endsWith('/filter(FailedCount gt 0)'));

    // flaky_tests: no pre-groupby ResultFlakyCount filter; post-groupby /filter(FlakyCount gt 0)
    const flakyCompiled = compileAnalyticsMetricPreset(
      {
        metric: 'flaky_tests',
        scope: 'project',
        version: 'v3.0-preview',
        days: 14,
      },
      fixedNow,
    );
    const flakyGroupByIdx = flakyCompiled.apply.indexOf('groupby(');
    assert.ok(flakyGroupByIdx > 0);
    const flakyPreGroupBy = flakyCompiled.apply.slice(0, flakyGroupByIdx);
    assert.ok(!flakyPreGroupBy.includes('ResultFlakyCount gt 0'));
    assert.ok(flakyCompiled.apply.endsWith('/filter(FlakyCount gt 0)'));

    // End-to-end failed_tests: 1 fail yesterday + 9 passes today => 10% (not 100%), and 0-fail rows stripped
    const failedMock = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: {
        value: [
          {
            Test: { TestName: 'Checkout.PlacesOrder' },
            FailedCount: 1,
            TotalResults: 10,
            PassedCount: 9,
            FlakyCount: 0,
          },
          {
            Test: { TestName: 'Checkout.AlwaysPasses' },
            FailedCount: 0,
            TotalResults: 10,
            PassedCount: 10,
            FlakyCount: 0,
          },
        ],
      },
    }));

    const failedResult = await getAnalyticsMetrics(failedMock.ctx, {
      metric: 'failed_tests',
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      days: 7,
    });
    assert.equal(failedResult.returnedCount, 1);
    assert.equal(failedResult.value.length, 1);
    assert.equal(failedResult.value[0].FailRatePercent, 10);
    assert.ok(
      typeof failedMock.requests[0].query?.$apply === 'string' &&
        !failedMock.requests[0].query.$apply.includes('ResultFailCount gt 0') &&
        failedMock.requests[0].query.$apply.endsWith(
          '/filter(FailedCount gt 0)',
        ),
    );

    // End-to-end flaky_tests: 1 flaky out of 10 total => 10% (not 100%), and 0-flaky rows stripped
    const flakyMock = createMockToolContext(() => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: {
        value: [
          {
            Test: { TestName: 'Search.IntermittentTimeout' },
            FlakyCount: 1,
            TotalResults: 10,
            FailedCount: 0,
            PassedCount: 9,
          },
          {
            Test: { TestName: 'Search.Stable' },
            FlakyCount: 0,
            TotalResults: 10,
            FailedCount: 0,
            PassedCount: 10,
          },
        ],
      },
    }));

    const flakyResult = await getAnalyticsMetrics(flakyMock.ctx, {
      metric: 'flaky_tests',
      projectId: 'DemoProject',
      scope: 'project',
      version: 'v3.0-preview',
      days: 7,
    });
    assert.equal(flakyResult.returnedCount, 1);
    assert.equal(flakyResult.value.length, 1);
    assert.equal(flakyResult.value[0].FlakyRatePercent, 10);
    assert.ok(
      typeof flakyMock.requests[0].query?.$apply === 'string' &&
        !flakyMock.requests[0].query.$apply.includes('ResultFlakyCount gt 0') &&
        flakyMock.requests[0].query.$apply.endsWith('/filter(FlakyCount gt 0)'),
    );
  });

  void it('compileAnalyticsMetricPreset emits exact $apply filter clauses for all 6 presets across date windows, escaped strings, and empty filters', () => {
    const fixedNow = new Date('2026-11-25T12:00:00.500Z');
    const sharedFilters = {
      scope: 'project' as const,
      version: 'v3.0-preview' as const,
      days: 14,
      startDate: '2026-11-01T00:00:00Z',
      endDate: '2026-11-25T23:59:59Z',
      pipelineName: "CI'Main",
      branchName: "refs/heads/feat'1",
      workflow: 'Build' as const,
      workItemType: "User's Story",
      areaPath: "DemoProject\\Team'A",
      iterationPath: "DemoProject\\Sprint'2",
    };

    const fullExpected = {
      pipeline_pass_rate:
        "filter(CompletedDateSK ge 20261111 and CompletedDate ge 2026-11-01T00:00:00Z and CompletedDate le 2026-11-25T23:59:59Z and Pipeline/PipelineName eq 'CI''Main' and Branch/BranchName eq 'refs/heads/feat''1')/" +
        'groupby((Pipeline/PipelineId,Pipeline/PipelineName),' +
        'aggregate($count as TotalRuns,SucceededCount with sum as SucceededRuns,FailedCount with sum as FailedRuns,PartiallySucceededCount with sum as PartiallySucceededRuns,CanceledCount with sum as CanceledRuns))',
      pipeline_duration_percentiles:
        "filter(CompletedDateSK ge 20261111 and CompletedDate ge 2026-11-01T00:00:00Z and CompletedDate le 2026-11-25T23:59:59Z and Pipeline/PipelineName eq 'CI''Main' and Branch/BranchName eq 'refs/heads/feat''1')/" +
        'groupby((Pipeline/PipelineId,Pipeline/PipelineName),' +
        'aggregate($count as TotalRuns,TotalDurationSeconds with average as AvgTotalDurationSeconds,TotalDurationSeconds with min as MinTotalDurationSeconds,TotalDurationSeconds with max as MaxTotalDurationSeconds,QueueDurationSeconds with average as AvgQueueDurationSeconds,RunDurationSeconds with average as AvgRunDurationSeconds))',
      flaky_tests:
        "filter(DateSK ge 20261111 and Date/Date ge 2026-11-01T00:00:00Z and Date/Date le 2026-11-25T23:59:59Z and Workflow eq 'Build' and Pipeline/PipelineName eq 'CI''Main' and Branch/BranchName eq 'refs/heads/feat''1')/" +
        'groupby((Test/TestName),' +
        'aggregate(ResultFlakyCount with sum as FlakyCount,ResultCount with sum as TotalResults,ResultFailCount with sum as FailedCount,ResultPassCount with sum as PassedCount))' +
        '/filter(FlakyCount gt 0)',
      failed_tests:
        "filter(DateSK ge 20261111 and Date/Date ge 2026-11-01T00:00:00Z and Date/Date le 2026-11-25T23:59:59Z and Workflow eq 'Build' and Pipeline/PipelineName eq 'CI''Main' and Branch/BranchName eq 'refs/heads/feat''1')/" +
        'groupby((Test/TestName),' +
        'aggregate(ResultFailCount with sum as FailedCount,ResultCount with sum as TotalResults,ResultPassCount with sum as PassedCount,ResultFlakyCount with sum as FlakyCount))' +
        '/filter(FailedCount gt 0)',
      work_item_cycle_time:
        "filter(StateCategory eq 'Completed' and CompletedDateSK ge 20261111 and CompletedDate ge 2026-11-01T00:00:00Z and CompletedDate le 2026-11-25T23:59:59Z and WorkItemType eq 'User''s Story' and Area/AreaPath eq 'DemoProject\\Team''A' and Iteration/IterationPath eq 'DemoProject\\Sprint''2')/" +
        'groupby((WorkItemType),' +
        'aggregate($count as CompletedCount,CycleTimeDays with average as AvgCycleTimeDays,LeadTimeDays with average as AvgLeadTimeDays,CycleTimeDays with min as MinCycleTimeDays,CycleTimeDays with max as MaxCycleTimeDays))',
      work_item_counts:
        "filter(ChangedDate ge 2026-11-11T12:00:00Z and ChangedDate ge 2026-11-01T00:00:00Z and ChangedDate le 2026-11-25T23:59:59Z and WorkItemType eq 'User''s Story' and Area/AreaPath eq 'DemoProject\\Team''A' and Iteration/IterationPath eq 'DemoProject\\Sprint''2')/" +
        'groupby((WorkItemType,State,StateCategory),' +
        'aggregate($count as Count,StoryPoints with sum as TotalStoryPoints))',
    } as const;

    const presets = [
      'pipeline_pass_rate',
      'pipeline_duration_percentiles',
      'flaky_tests',
      'failed_tests',
      'work_item_cycle_time',
      'work_item_counts',
    ] as const;

    for (const metric of presets) {
      const compiled = compileAnalyticsMetricPreset(
        {
          metric,
          ...sharedFilters,
        },
        fixedNow,
      );
      assert.equal(compiled.apply, fullExpected[metric]);
    }

    // Empty / omitted optional filters: empty strings omitted, only work_item_cycle_time keeps StateCategory filter
    const emptyExpected = {
      pipeline_pass_rate:
        'groupby((Pipeline/PipelineId,Pipeline/PipelineName),' +
        'aggregate($count as TotalRuns,SucceededCount with sum as SucceededRuns,FailedCount with sum as FailedRuns,PartiallySucceededCount with sum as PartiallySucceededRuns,CanceledCount with sum as CanceledRuns))',
      pipeline_duration_percentiles:
        'groupby((Pipeline/PipelineId,Pipeline/PipelineName),' +
        'aggregate($count as TotalRuns,TotalDurationSeconds with average as AvgTotalDurationSeconds,TotalDurationSeconds with min as MinTotalDurationSeconds,TotalDurationSeconds with max as MaxTotalDurationSeconds,QueueDurationSeconds with average as AvgQueueDurationSeconds,RunDurationSeconds with average as AvgRunDurationSeconds))',
      flaky_tests:
        'groupby((Test/TestName),' +
        'aggregate(ResultFlakyCount with sum as FlakyCount,ResultCount with sum as TotalResults,ResultFailCount with sum as FailedCount,ResultPassCount with sum as PassedCount))' +
        '/filter(FlakyCount gt 0)',
      failed_tests:
        'groupby((Test/TestName),' +
        'aggregate(ResultFailCount with sum as FailedCount,ResultCount with sum as TotalResults,ResultPassCount with sum as PassedCount,ResultFlakyCount with sum as FlakyCount))' +
        '/filter(FailedCount gt 0)',
      work_item_cycle_time:
        "filter(StateCategory eq 'Completed')/" +
        'groupby((WorkItemType),' +
        'aggregate($count as CompletedCount,CycleTimeDays with average as AvgCycleTimeDays,LeadTimeDays with average as AvgLeadTimeDays,CycleTimeDays with min as MinCycleTimeDays,CycleTimeDays with max as MaxCycleTimeDays))',
      work_item_counts:
        'groupby((WorkItemType,State,StateCategory),' +
        'aggregate($count as Count,StoryPoints with sum as TotalStoryPoints))',
    } as const;

    for (const metric of presets) {
      const compiled = compileAnalyticsMetricPreset(
        {
          metric,
          scope: 'project',
          version: 'v3.0-preview',
          startDate: '',
          endDate: '',
          pipelineName: '',
          branchName: '',
          workItemType: '',
          areaPath: '',
          iterationPath: '',
        },
        fixedNow,
      );
      assert.equal(compiled.apply, emptyExpected[metric]);
    }

    // days: 0 must still emit the lookback clause (checked via !== undefined, not truthiness)
    const zeroDaysPipeline = compileAnalyticsMetricPreset(
      {
        metric: 'pipeline_pass_rate',
        scope: 'project',
        version: 'v3.0-preview',
        days: 0,
      },
      fixedNow,
    );
    assert.ok(
      zeroDaysPipeline.apply.startsWith('filter(CompletedDateSK ge 20261125)/'),
    );

    const zeroDaysCounts = compileAnalyticsMetricPreset(
      {
        metric: 'work_item_counts',
        scope: 'project',
        version: 'v3.0-preview',
        days: 0,
      },
      fixedNow,
    );
    assert.ok(
      zeroDaysCounts.apply.startsWith(
        'filter(ChangedDate ge 2026-11-25T12:00:00Z)/',
      ),
    );
  });

  void it('executes RegisteredTool end-to-end via createHttpClient and percent-encodes +08:00 as %2B08 on wire', async () => {
    const fetchedUrls: string[] = [];
    const fetchedAuthHeaders: string[] = [];

    const httpClient = createHttpClient({
      fetchFn: async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        fetchedUrls.push(urlStr);
        const headers = init?.headers as Record<string, string> | undefined;
        if (headers?.Authorization) {
          fetchedAuthHeaders.push(headers.Authorization);
        }
        return new Response(
          JSON.stringify({
            value: [{ WorkItemId: 102, ChangedDate: '2026-11-22T14:00:00Z' }],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      },
    });

    const ctx = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/myorg',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'wire-test-pat',
        defaultProject: 'DemoProject',
      },
      { httpClient },
    );

    const queryTool = analyticsTools.find((t) => t.name === 'query_analytics');
    assert.ok(queryTool);

    const mcpResult = await queryTool.execute(ctx, {
      entitySet: 'WorkItems',
      select: ['WorkItemId', 'ChangedDate'],
      filter: 'ChangedDate ge 2026-11-22T00:00:00+08:00',
      scope: 'organization',
    });

    assert.equal(fetchedUrls.length, 1);
    assert.match(
      fetchedUrls[0],
      /^https:\/\/analytics\.dev\.azure\.com\/myorg\/_odata\/v3\.0-preview\/WorkItems\?/,
    );
    assert.match(fetchedUrls[0], /%2B08/i);
    assert.equal(fetchedAuthHeaders.length, 1);
    assert.match(fetchedAuthHeaders[0], /^Basic /);

    const parsed = JSON.parse(mcpResult.content[0].text);
    assert.equal(parsed.value[0].WorkItemId, 102);

    // Schema-level top > 1000 rejected before fetch
    await assert.rejects(() =>
      queryTool.execute(ctx, {
        entitySet: 'WorkItems',
        top: 50000,
      }),
    );
    assert.equal(fetchedUrls.length, 1);
  });
});
