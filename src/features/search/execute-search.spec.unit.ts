import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../shared/auth/index.ts';
import { resolveAzureDevOpsBaseUrls } from '../../shared/azure-devops-url.ts';
import { AzureDevOpsValidationError } from '../../shared/errors/index.ts';
import type { HttpRequestOptions } from '../../shared/http/http-client.ts';
import { createAzureDevOpsSession } from '../../shared/session/azure-devops-session.ts';
import {
  WIKI_SEARCH_LOCATION_ID,
  WORK_ITEM_SEARCH_LOCATION_ID,
  clearSearchApiVersionCache,
} from './api-version.ts';
import { executeSearch, resolveSearchProjectId } from './execute-search.ts';
import { buildWikiSearchRequest } from './search-wiki/feature.ts';
import { buildWorkItemSearchRequest } from './search-work-items/feature.ts';

function makeContext(
  handler: (
    req: HttpRequestOptions,
  ) => Promise<{ status: number; data: unknown }>,
  organizationUrl = 'https://dev.azure.com/test-org',
  defaultProject?: string,
) {
  const http = {
    request: async <T = unknown>(req: HttpRequestOptions) => {
      const res = await handler(req);
      return { status: res.status, headers: {}, data: res.data as T };
    },
    get: <T = unknown>(
      url: string,
      opts?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
    ) => http.request<T>({ ...opts, method: 'GET', url }),
    post: <T = unknown>(
      url: string,
      body?: unknown,
      opts?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
    ) => http.request<T>({ ...opts, method: 'POST', url, body }),
    put: <T = unknown>(
      url: string,
      body?: unknown,
      opts?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
    ) => http.request<T>({ ...opts, method: 'PUT', url, body }),
  };

  return createAzureDevOpsSession(
    {
      organizationUrl,
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat',
      defaultProject,
    },
    { httpClient: http },
  );
}

void describe('resolveSearchProjectId', () => {
  void it('trims explicit projectId on both Services and Server', () => {
    const servicesBaseUrls = resolveAzureDevOpsBaseUrls(
      'https://dev.azure.com/test-org',
    );
    const serverBaseUrls = resolveAzureDevOpsBaseUrls(
      'https://ado.local/tfs/DefaultCollection',
    );

    assert.strictEqual(
      resolveSearchProjectId({
        baseUrls: servicesBaseUrls,
        projectId: '  ProjA  ',
        defaultProject: 'FallbackProj',
        searchLabel: 'wiki',
      }),
      'ProjA',
    );
    assert.strictEqual(
      resolveSearchProjectId({
        baseUrls: serverBaseUrls,
        projectId: '  ProjB  ',
        defaultProject: 'FallbackProj',
        searchLabel: 'work item',
      }),
      'ProjB',
    );
  });

  void it('returns undefined on Services when projectId is omitted or blank', () => {
    const servicesBaseUrls = resolveAzureDevOpsBaseUrls(
      'https://dev.azure.com/test-org/FromUrl',
    );

    assert.strictEqual(
      resolveSearchProjectId({
        baseUrls: servicesBaseUrls,
        projectId: '   ',
        defaultProject: 'DefaultProj',
        searchLabel: 'wiki',
      }),
      undefined,
    );
  });

  void it('falls back to defaultProject and then projectFromUrl on Server', () => {
    const serverWithUrlProject = resolveAzureDevOpsBaseUrls(
      'https://ado.local/tfs/DefaultCollection/UrlProj',
      { projectId: 'UrlProj' },
    );

    assert.strictEqual(
      resolveSearchProjectId({
        baseUrls: serverWithUrlProject,
        defaultProject: 'DefaultProj',
        searchLabel: 'wiki',
      }),
      'DefaultProj',
    );

    assert.strictEqual(
      resolveSearchProjectId({
        baseUrls: serverWithUrlProject,
        searchLabel: 'work item',
      }),
      'UrlProj',
    );
  });

  void it('throws AzureDevOpsValidationError with exact messages on Server when no project ID is available', () => {
    const serverBaseUrls = resolveAzureDevOpsBaseUrls(
      'https://ado.local/tfs/DefaultCollection',
    );

    assert.throws(
      () =>
        resolveSearchProjectId({
          baseUrls: serverBaseUrls,
          searchLabel: 'wiki',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsValidationError);
        assert.strictEqual(
          err.message,
          'Project ID is required for Azure DevOps Server wiki search',
        );
        return true;
      },
    );

    assert.throws(
      () =>
        resolveSearchProjectId({
          baseUrls: serverBaseUrls,
          searchLabel: 'work item',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsValidationError);
        assert.strictEqual(
          err.message,
          'Project ID is required for Azure DevOps Server work item search',
        );
        return true;
      },
    );
  });
});

void describe('executeSearch', () => {
  const originalEnv = {
    AZURE_DEVOPS_PAT: process.env['AZURE_DEVOPS_PAT'],
    AZURE_DEVOPS_AUTH_METHOD: process.env['AZURE_DEVOPS_AUTH_METHOD'],
    AZURE_DEVOPS_DEFAULT_PROJECT: process.env['AZURE_DEVOPS_DEFAULT_PROJECT'],
    AZURE_DEVOPS_API_VERSION: process.env['AZURE_DEVOPS_API_VERSION'],
  };

  beforeEach(() => {
    clearSearchApiVersionCache();
  });

  afterEach(() => {
    mock.restoreAll();
    clearSearchApiVersionCache();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  void it('validates server project ID before issuing an OPTIONS negotiation request', async () => {
    let fetchCalled = false;
    mock.method(globalThis, 'fetch', async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    });

    const ctx = makeContext(
      async () => ({ status: 200, data: {} }),
      'https://ado.local/tfs/DefaultCollection',
    );

    await assert.rejects(
      () =>
        executeSearch({
          connectionOrContext: ctx,
          options: { searchText: 'onboarding' },
          buildRequest: buildWikiSearchRequest,
          locationId: WIKI_SEARCH_LOCATION_ID,
          resourceName: 'wikiSearchResults',
          context: 'searching wiki',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsValidationError);
        assert.strictEqual(
          err.message,
          'Project ID is required for Azure DevOps Server wiki search',
        );
        return true;
      },
    );

    assert.strictEqual(fetchCalled, false);

    await assert.rejects(
      () =>
        executeSearch({
          connectionOrContext: ctx,
          options: { searchText: 'bug' },
          buildRequest: buildWorkItemSearchRequest,
          locationId: WORK_ITEM_SEARCH_LOCATION_ID,
          resourceName: 'workItemSearchResults',
          context: 'searching work items',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsValidationError);
        assert.strictEqual(
          err.message,
          'Project ID is required for Azure DevOps Server work item search',
        );
        return true;
      },
    );

    assert.strictEqual(fetchCalled, false);
  });

  void it('creates a session from env when given a WebApi connection and executes search', async () => {
    process.env['AZURE_DEVOPS_PAT'] = 'env-test-pat';
    process.env['AZURE_DEVOPS_AUTH_METHOD'] = 'pat';
    delete process.env['AZURE_DEVOPS_DEFAULT_PROJECT'];
    process.env['AZURE_DEVOPS_API_VERSION'] = '7.1';

    const fetchCalls: Array<{ url: string; method?: string | undefined }> = [];
    mock.method(
      globalThis,
      'fetch',
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        fetchCalls.push({ url, method: init?.method });
        if (init?.method === 'OPTIONS') {
          return new Response(
            JSON.stringify({
              count: 1,
              value: [
                {
                  id: WIKI_SEARCH_LOCATION_ID,
                  area: 'search',
                  resourceName: 'wikiSearchResults',
                  resourceVersion: 1,
                  minVersion: '1.0',
                  maxVersion: '7.1',
                  releasedVersion: '7.1',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ count: 1, results: [], facets: {}, infoCode: 0 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    );

    const webApi = {
      serverUrl: 'https://dev.azure.com/fallback-org',
    } as unknown as WebApi;

    const result = await executeSearch({
      connectionOrContext: webApi,
      options: { searchText: 'architecture', projectId: 'CoreProj' },
      buildRequest: buildWikiSearchRequest,
      locationId: WIKI_SEARCH_LOCATION_ID,
      resourceName: 'wikiSearchResults',
      context: 'searching wiki',
    });

    assert.deepStrictEqual(result, {
      count: 1,
      results: [],
      facets: {},
      infoCode: 0,
    });
    assert.strictEqual(fetchCalls.length, 2);
    assert.strictEqual(fetchCalls[0]?.method, 'OPTIONS');
    assert.strictEqual(
      fetchCalls[0]?.url,
      'https://almsearch.dev.azure.com/fallback-org/_apis/search',
    );
    assert.strictEqual(fetchCalls[1]?.method, 'POST');
    assert.strictEqual(
      fetchCalls[1]?.url,
      'https://almsearch.dev.azure.com/fallback-org/CoreProj/_apis/search/wikisearchresults?api-version=7.1',
    );
  });
});
