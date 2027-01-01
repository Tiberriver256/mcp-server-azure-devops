import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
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
import {
  COMMIT_SEARCH_API_VERSION,
  clearSearchApiVersionCache,
} from '../api-version.ts';
import { searchCommits } from './feature.ts';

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

void describe('searchCommits', () => {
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

  void it('queries Services almsearch commitSearchResults with 7.2-preview.1 fallback, normalized filters, and orderBy', async () => {
    let captured: HttpRequestOptions | undefined;
    const ctx = makeContext(async (req) => {
      captured = req;
      return {
        status: 200,
        data: {
          count: 1,
          results: [
            {
              commitId: 'abc123def456',
              comment: 'fix(auth): handle token refresh',
              author: { name: 'Jane Doe', email: 'jane@example.com' },
              repository: { id: 'repo-1', name: 'web-app' },
              project: { id: 'proj-1', name: 'Platform' },
            },
          ],
          facets: {},
          infoCode: 0,
        },
      };
    });

    const response = await searchCommits(ctx, {
      searchText: '  token refresh  ',
      projectId: 'Platform',
      filters: {
        projectName: ['Platform', 'ExtraProject'],
        repositoryName: ['web-app', 'web-app'],
        branchName: ['refs/heads/main', 'main', 'refs/heads/release/1.0'],
        authorName: ['Jane Doe'],
        commitStartDate: '2026-01-01',
        commitEndDate: '2026-12-31T23:59:59Z',
      },
      orderBy: 'DESC',
      top: 10,
      skip: 5,
      includeFacets: true,
    });

    assert.strictEqual(response.count, 1);
    assert.strictEqual(
      captured?.url,
      'https://almsearch.dev.azure.com/test-org/_apis/search/commitSearchResults',
    );
    assert.deepStrictEqual(captured?.query, {
      'api-version': COMMIT_SEARCH_API_VERSION,
    });
    assert.deepStrictEqual(captured?.body, {
      searchText: 'token refresh',
      $skip: 5,
      $top: 10,
      includeFacets: true,
      filters: {
        projectName: ['Platform', 'ExtraProject'],
        repositoryName: ['web-app'],
        branchName: ['main', 'release/1.0'],
        authorName: ['Jane Doe'],
        commitStartDate: ['2026-01-01'],
        commitEndDate: ['2026-12-31T23:59:59Z'],
      },
      $orderBy: [{ field: 'commitDate', sortOrder: 'DESC' }],
    });
  });

  void it('supports org-wide search on Services when projectId and filters are omitted', async () => {
    let captured: HttpRequestOptions | undefined;
    const ctx = makeContext(async (req) => {
      captured = req;
      return {
        status: 200,
        data: { count: 0, results: [], infoCode: 0 },
      };
    });

    await searchCommits(ctx, { searchText: 'hotfix' });

    assert.strictEqual(
      captured?.url,
      'https://almsearch.dev.azure.com/test-org/_apis/search/commitSearchResults',
    );
    assert.deepStrictEqual(captured?.body, {
      searchText: 'hotfix',
      $skip: 0,
      $top: 25,
      includeFacets: false,
      filters: {},
    });
  });

  void it('requires projectId for Azure DevOps Server on-prem commit search when defaultProject is unset', async () => {
    const ctx = makeContext(
      async () => ({ status: 200, data: {} }),
      'https://ado.local/tfs/DefaultCollection',
    );

    await assert.rejects(
      () => searchCommits(ctx, { searchText: 'hotfix' }),
      AzureDevOpsValidationError,
    );
  });

  void it('routes Azure DevOps Server commit search to collection URL with project segment and without almsearch host leakage', async () => {
    const urls: string[] = [];
    const collectionCtx = makeContext(
      async (req) => {
        urls.push(req.url);
        return { status: 200, data: { count: 0, results: [], facets: {} } };
      },
      'https://ado.local/tfs/DefaultCollection',
      'My Project',
    );
    await searchCommits(collectionCtx, { searchText: 'hotfix' });

    const projectSuffixedCtx = makeContext(
      async (req) => {
        urls.push(req.url);
        return { status: 200, data: { count: 0, results: [], facets: {} } };
      },
      'https://ado.local/tfs/DefaultCollection/MyProject',
      'MyProject',
    );
    await searchCommits(projectSuffixedCtx, { searchText: 'hotfix' });

    assert.deepStrictEqual(urls, [
      'https://ado.local/tfs/DefaultCollection/My%20Project/_apis/search/commitSearchResults',
      'https://ado.local/tfs/DefaultCollection/MyProject/_apis/search/commitSearchResults',
    ]);
  });

  void it('rejects empty searchText, invalid dates, and inverted date ranges', async () => {
    const ctx = makeContext(async () => ({ status: 200, data: {} }));

    await assert.rejects(
      () => searchCommits(ctx, { searchText: '   ' }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () =>
        searchCommits(ctx, {
          searchText: 'fix',
          filters: { commitStartDate: 'not-a-date' },
        }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () =>
        searchCommits(ctx, {
          searchText: 'fix',
          filters: {
            commitStartDate: '2026-06-01',
            commitEndDate: '2026-01-01',
          },
        }),
      AzureDevOpsValidationError,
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
      const ctx = makeContext(async (req) => {
        throw new HttpError({
          message: `HTTP ${status}`,
          status,
          statusText: 'Error',
          url: req.url,
        });
      });

      await assert.rejects(
        () => searchCommits(ctx, { searchText: 'x', projectId: 'proj1' }),
        ExpectedError,
      );
    });
  }
});
