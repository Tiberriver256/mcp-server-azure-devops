import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { Readable } from 'stream';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { HttpError } from '../../../shared/http/http-client.ts';
import type { HttpRequestOptions } from '../../../shared/http/http-client.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { clearSearchApiVersionCache } from '../api-version.ts';
import { searchFeature } from '../index.ts';
import { searchCode } from './feature.ts';

function makeSearchContext(
  handler: (
    req: HttpRequestOptions,
  ) => Promise<{ status: number; data: unknown }>,
  organizationUrl = 'https://dev.azure.com/test-org',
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
      defaultProject: 'default-proj',
      apiVersion: '7.1',
    },
    { httpClient: http },
  );
}

void describe('searchCode', () => {
  beforeEach(() => {
    clearSearchApiVersionCache();
    mock.method(globalThis, 'fetch', () =>
      Promise.reject(new Error('offline unit test')),
    );
  });

  afterEach(() => {
    mock.restoreAll();
    clearSearchApiVersionCache();
  });

  void it('posts to almsearch.dev.azure.com, caps top to 10 when includeContent=true, and enriches file streams', async () => {
    let capturedReq: HttpRequestOptions | undefined;
    const ctx = makeSearchContext(async (req) => {
      capturedReq = req;
      return {
        status: 200,
        data: {
          count: 1,
          results: [
            {
              fileName: 'index.ts',
              path: '/src/index.ts',
              project: { name: 'proj1', id: 'p1' },
              repository: { name: 'repo1', id: 'r1', type: 'git' },
              versions: [{ branchName: 'main', changeId: 'abc123' }],
              matches: {},
            },
          ],
          facets: {},
          infoCode: 0,
        },
      };
    });

    const mockGitApi = {
      getItemContent: mock.fn(() =>
        Promise.resolve(Readable.from([Buffer.from('export const x = 1;')])),
      ),
    };
    const connection = {
      serverUrl: 'https://dev.azure.com/test-org',
      getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
    } as unknown as WebApi;

    const result = await searchCode(
      connection,
      {
        searchText: 'const x',
        projectId: 'proj1',
        top: 50,
        includeContent: true,
      },
      ctx,
    );

    assert.strictEqual(
      capturedReq?.url,
      'https://almsearch.dev.azure.com/test-org/proj1/_apis/search/codesearchresults',
    );
    assert.strictEqual(
      (capturedReq?.body as { $top?: number } | undefined)?.$top,
      10,
    );
    assert.strictEqual(result.results[0].content, 'export const x = 1;');
  });

  void it('defaults search_code to $top=100, includeSnippet=true, 0 getWebApi calls, and 0 gitApi.getItemContent calls', async () => {
    let capturedReq: HttpRequestOptions | undefined;
    const ctx = makeSearchContext(async (req) => {
      capturedReq = req;
      return {
        status: 200,
        data: {
          count: 1,
          results: [
            {
              fileName: 'index.ts',
              path: '/src/index.ts',
              project: { name: 'proj1', id: 'p1' },
              repository: { name: 'repo1', id: 'r1', type: 'git' },
              versions: [{ branchName: 'main', changeId: 'abc123' }],
              matches: {},
            },
          ],
          facets: {},
          infoCode: 0,
        },
      };
    });

    const mockGitApi = {
      getItemContent: mock.fn(() =>
        Promise.resolve(Readable.from([Buffer.from('export const x = 1;')])),
      ),
    };
    const mockGetWebApi = mock.method(ctx, 'getWebApi', async () => {
      return {
        serverUrl: 'https://dev.azure.com/test-org',
        getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
      } as unknown as WebApi;
    });

    const searchCodeTool = searchFeature.tools.find(
      (tool) => tool.name === 'search_code',
    );
    assert.ok(searchCodeTool, 'search_code tool must be registered');

    const toolResult = await searchCodeTool.execute(ctx, {
      searchText: 'const x',
      projectId: 'proj1',
    });

    assert.strictEqual(toolResult.isError, undefined);
    assert.strictEqual(
      capturedReq?.url,
      'https://almsearch.dev.azure.com/test-org/proj1/_apis/search/codesearchresults',
    );
    const body = capturedReq?.body as
      | { $top?: number; includeSnippet?: boolean }
      | undefined;
    assert.strictEqual(body?.$top, 100);
    assert.strictEqual(body?.includeSnippet, true);
    assert.strictEqual(mockGetWebApi.mock.callCount(), 0);
    assert.strictEqual(mockGitApi.getItemContent.mock.callCount(), 0);
  });

  void it('honors top > 10 and skips ctx.getWebApi when includeContent is false', async () => {
    let capturedReq: HttpRequestOptions | undefined;
    const ctx = makeSearchContext(async (req) => {
      capturedReq = req;
      return {
        status: 200,
        data: {
          count: 1,
          results: [
            {
              fileName: 'index.ts',
              path: '/src/index.ts',
              project: { name: 'proj1', id: 'p1' },
              repository: { name: 'repo1', id: 'r1', type: 'git' },
              versions: [{ branchName: 'main', changeId: 'abc123' }],
              matches: {},
            },
          ],
          facets: {},
          infoCode: 0,
        },
      };
    });

    const mockGetWebApi = mock.method(ctx, 'getWebApi', async () => {
      throw new Error('getWebApi must not be called when includeContent=false');
    });

    const searchCodeTool = searchFeature.tools.find(
      (tool) => tool.name === 'search_code',
    );
    assert.ok(searchCodeTool, 'search_code tool must be registered');

    const toolResult = await searchCodeTool.execute(ctx, {
      searchText: 'const x',
      projectId: 'proj1',
      top: 50,
      includeContent: false,
    });

    assert.strictEqual(toolResult.isError, undefined);
    assert.strictEqual(
      (capturedReq?.body as { $top?: number } | undefined)?.$top,
      50,
    );
    assert.strictEqual(mockGetWebApi.mock.callCount(), 0);
  });

  void it('lazily calls ctx.getWebApi, clamps $top to 10, and populates content when includeContent is true', async () => {
    let capturedReq: HttpRequestOptions | undefined;
    const ctx = makeSearchContext(async (req) => {
      capturedReq = req;
      return {
        status: 200,
        data: {
          count: 1,
          results: [
            {
              fileName: 'index.ts',
              path: '/src/index.ts',
              project: { name: 'proj1', id: 'p1' },
              repository: { name: 'repo1', id: 'r1', type: 'git' },
              versions: [{ branchName: 'main', changeId: 'abc123' }],
              matches: {},
            },
          ],
          facets: {},
          infoCode: 0,
        },
      };
    });

    const mockGitApi = {
      getItemContent: mock.fn(() =>
        Promise.resolve(Readable.from([Buffer.from('export const y = 2;')])),
      ),
    };
    const mockGetWebApi = mock.method(ctx, 'getWebApi', async () => {
      return {
        serverUrl: 'https://dev.azure.com/other-org',
        getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
      } as unknown as WebApi;
    });

    const result = await searchCode(ctx, {
      searchText: 'const y',
      organizationId: 'other-org',
      projectId: 'proj1',
      top: 50,
      includeContent: true,
    });

    assert.strictEqual(
      capturedReq?.url,
      'https://almsearch.dev.azure.com/other-org/proj1/_apis/search/codesearchresults',
    );
    assert.strictEqual(
      (capturedReq?.body as { $top?: number } | undefined)?.$top,
      10,
    );
    assert.strictEqual(mockGetWebApi.mock.callCount(), 1);
    assert.deepStrictEqual(mockGetWebApi.mock.calls[0].arguments, [
      'other-org',
    ]);
    assert.strictEqual(mockGitApi.getItemContent.mock.callCount(), 1);
    assert.strictEqual(result.results[0].content, 'export const y = 2;');
  });

  void it('skips ctx.getWebApi when includeContent is true but search returns 0 results', async () => {
    const ctx = makeSearchContext(async () => ({
      status: 200,
      data: { count: 0, results: [], facets: {}, infoCode: 0 },
    }));

    const mockGetWebApi = mock.method(ctx, 'getWebApi', async () => {
      throw new Error('getWebApi must not be called when results are empty');
    });

    const result = await searchCode(ctx, {
      searchText: 'nonexistent',
      projectId: 'proj1',
      includeContent: true,
    });

    assert.strictEqual(result.count, 0);
    assert.strictEqual(mockGetWebApi.mock.callCount(), 0);
  });

  void it('targets on-premises Server collection URL directly', async () => {
    let capturedUrl = '';
    const ctx = makeSearchContext(async (req) => {
      capturedUrl = req.url;
      return {
        status: 200,
        data: { count: 0, results: [], facets: {}, infoCode: 0 },
      };
    }, 'https://ado.local:8080/tfs/DefaultCollection');

    const connection = {
      serverUrl: 'https://ado.local:8080/tfs/DefaultCollection',
      getGitApi: mock.fn(),
    } as unknown as WebApi;

    await searchCode(
      connection,
      { searchText: 'foo', projectId: 'MyProj', includeContent: false },
      ctx,
    );

    assert.strictEqual(
      capturedUrl,
      'https://ado.local:8080/tfs/DefaultCollection/MyProj/_apis/search/codesearchresults',
    );
  });

  const errorStatusCases = [
    [400, AzureDevOpsValidationError],
    [401, AzureDevOpsAuthenticationError],
    [403, AzureDevOpsPermissionError],
    [404, AzureDevOpsResourceNotFoundError],
  ] as const;

  for (const [status, ExpectedError] of errorStatusCases) {
    void it(`maps HTTP ${status} to ${ExpectedError.name}`, async () => {
      const ctx = makeSearchContext(async (req) => {
        throw new HttpError({
          message: `HTTP ${status}`,
          status,
          statusText: 'Error',
          url: req.url,
        });
      });

      const connection = {
        serverUrl: 'https://dev.azure.com/test-org',
        getGitApi: mock.fn(),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          searchCode(connection, { searchText: 'x', projectId: 'proj1' }, ctx),
        ExpectedError,
      );
    });
  }
});
