import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { AuthenticationMethod } from '../../shared/auth/index.ts';
import {
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/index.ts';
import { HttpError } from '../../shared/http/http-client.ts';
import type { HttpRequestOptions } from '../../shared/http/http-client.ts';
import { createAzureDevOpsSession } from '../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';
import { clearWikiApiVersionCache } from './api-version.ts';
import { createWiki } from './create-wiki/feature.ts';
import { createWikiPage } from './create-wiki-page/feature.ts';
import { getWikiPage } from './get-wiki-page/feature.ts';
import { wikisFeature } from './index.ts';
import { listWikiPagesPage } from './list-wiki-pages/feature.ts';
import {
  GetWikiPageOutputSchema,
  ListWikiPagesOutputSchema,
} from './output-schemas.ts';
import {
  CreateWikiPageSchema,
  ListWikiPagesSchema,
  UpdateWikiPageSchema,
  WikiType,
} from './schemas.ts';
import { updateWikiPage } from './update-wiki-page/feature.ts';
import { WikiClient } from './wiki-client.ts';

function createFakeContext(
  handler: (req: HttpRequestOptions) => Promise<{
    status: number;
    headers?: Record<string, string>;
    data: unknown;
  }>,
  overrides: { organizationUrl?: string; apiVersion?: string } = {},
): ToolContext {
  const requests: HttpRequestOptions[] = [];
  const http = {
    request: async <T = unknown>(req: HttpRequestOptions) => {
      requests.push(req);
      const res = await handler(req);
      return {
        status: res.status,
        headers: res.headers ?? {},
        data: res.data as T,
      };
    },
    get: async <T = unknown>(
      url: string,
      opts?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
    ) => http.request<T>({ ...opts, method: 'GET', url }),
    post: async <T = unknown>(
      url: string,
      body?: unknown,
      opts?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
    ) => http.request<T>({ ...opts, method: 'POST', url, body }),
    put: async <T = unknown>(
      url: string,
      body?: unknown,
      opts?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
    ) => http.request<T>({ ...opts, method: 'PUT', url, body }),
  };

  return createAzureDevOpsSession(
    {
      organizationUrl:
        overrides.organizationUrl ?? 'https://dev.azure.com/test-org',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat',
      defaultProject: 'test-proj',
      apiVersion: overrides.apiVersion ?? '7.1',
    },
    { httpClient: http },
  );
}

void describe('WikiClient & Wiki feature operations', () => {
  beforeEach(() => {
    clearWikiApiVersionCache();
    mock.method(globalThis, 'fetch', () =>
      Promise.reject(new Error('offline unit test')),
    );
  });

  afterEach(() => {
    mock.restoreAll();
    clearWikiApiVersionCache();
  });

  void it('passes raw Unicode pagePath to query params so paths are never double-encoded', async () => {
    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(async (req) => {
      captured.push(req);
      if (req.method === 'GET') {
        throw new HttpError({
          message: 'Not found',
          status: 404,
          statusText: 'Not Found',
          url: req.url,
        });
      }
      return {
        status: 201,
        headers: { etag: '"v1"' },
        data: { path: '/Über/Spaced Page', content: '# Hallo' },
      };
    });

    const result = await createWikiPage(
      {
        projectId: 'test-proj',
        wikiId: 'my-wiki',
        pagePath: '/Über/Spaced Page',
        content: '# Hallo',
        comment: 'Initial commit',
      },
      ctx,
    );

    assert.partialDeepStrictEqual(result, {
      path: '/Über/Spaced Page',
      version: 'v1',
      message: 'Page created successfully',
    });

    const putReq = captured.find((r) => r.method === 'PUT');
    assert.notStrictEqual(putReq, undefined);
    assert.deepStrictEqual(putReq?.query, {
      'api-version': '7.1',
      path: '/Über/Spaced Page',
      comment: 'Initial commit',
    });
    assert.strictEqual(putReq?.headers?.['If-Match'], undefined);
  });

  void it('sends quoted If-Match ETag when updating an existing page', async () => {
    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(async (req) => {
      captured.push(req);
      if (req.method === 'GET') {
        return {
          status: 200,
          headers: { etag: '"etag-42"' },
          data: 'old content',
        };
      }
      return {
        status: 200,
        headers: { etag: '"etag-43"' },
        data: { path: '/Home', content: 'new content' },
      };
    });

    const client = new WikiClient(ctx);
    const result = await client.updatePage(
      { content: 'new content' },
      'test-proj',
      'my-wiki',
      '/Home',
    );

    assert.partialDeepStrictEqual(result, {
      version: 'etag-43',
      message: 'Page updated successfully',
    });
    const putReq = captured.find((r) => r.method === 'PUT');
    assert.strictEqual(putReq?.headers?.['If-Match'], '"etag-42"');
  });

  void it('paginates listWikiPages via continuationToken, sorts by (order, path), and guards cycles', async () => {
    let call = 0;
    const ctx = createFakeContext(async () => {
      call += 1;
      if (call === 1) {
        return {
          status: 200,
          data: {
            value: [
              { id: 3, path: '/Zeta', order: 2 },
              { id: 4, path: '/NoOrder' },
            ],
            continuationToken: 'tok-2',
          },
        };
      }
      return {
        status: 200,
        data: {
          value: [
            { id: 1, path: '/Beta', order: 1 },
            { id: 2, path: '/Alpha', order: 1 },
          ],
        },
      };
    });

    const client = new WikiClient(ctx);
    const pages = await client.listWikiPages('test-proj', 'my-wiki');
    assert.deepStrictEqual(
      pages.map((p) => p.path),
      ['/Alpha', '/Beta', '/Zeta', '/NoOrder'],
    );

    // Cycle detection
    const cyclicCtx = createFakeContext(async () => ({
      status: 200,
      data: { value: [{ id: 1, path: '/A' }], continuationToken: 'same-token' },
    }));
    const cyclicClient = new WikiClient(cyclicCtx);
    await assert.rejects(
      () => cyclicClient.listWikiPages('test-proj', 'my-wiki'),
      AzureDevOpsError,
    );
  });

  void it('validates codeWiki requires repositoryId and maps HTTP errors accurately', async () => {
    const ctx = createFakeContext(async (req) => {
      if (req.url.includes('/_apis/projects/')) {
        throw new HttpError({
          message: 'Forbidden',
          status: 403,
          statusText: 'Forbidden',
          url: req.url,
        });
      }
      return { status: 200, data: {} };
    });

    await assert.rejects(
      () =>
        createWiki(ctx, {
          projectId: 'test-proj',
          name: 'code-wiki',
          type: WikiType.CodeWiki,
        }),
      AzureDevOpsValidationError,
    );

    await assert.rejects(
      () =>
        createWiki(ctx, {
          projectId: 'test-proj',
          name: 'proj-wiki',
          type: WikiType.ProjectWiki,
        }),
      AzureDevOpsPermissionError,
    );
  });

  void it('uses configured on-prem server collection URL and apiVersion', async () => {
    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(
      async (req) => {
        captured.push(req);
        return {
          status: 200,
          data: 'on-prem content',
          headers: { etag: '"1"' },
        };
      },
      {
        organizationUrl: 'https://ado.local:8080/tfs/DefaultCollection',
        apiVersion: '7.0',
      },
    );

    const client = new WikiClient(ctx);
    const page = await client.getPage('test-proj', 'w1', 'Guide');
    assert.deepStrictEqual(page, { content: 'on-prem content', eTag: '1' });
    assert.strictEqual(
      captured[0].url,
      'https://ado.local:8080/tfs/DefaultCollection/test-proj/_apis/wiki/wikis/w1/pages',
    );
    assert.deepStrictEqual(captured[0].query, {
      'api-version': '7.0',
      path: '/Guide',
    });
  });

  void it('maps 404 from getPage to AzureDevOpsResourceNotFoundError', async () => {
    const ctx = createFakeContext(async (req) => {
      throw new HttpError({
        message: 'Page not found',
        status: 404,
        statusText: 'Not Found',
        url: req.url,
      });
    });

    const client = new WikiClient(ctx);
    await assert.rejects(
      () => client.getPage('test-proj', 'w1', '/Missing'),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('paginates listWikiPages using x-ms-continuationtoken response header when body omits token', async () => {
    let call = 0;
    const bodies: unknown[] = [];
    const ctx = createFakeContext(async (req) => {
      call += 1;
      bodies.push(req.body);
      if (call === 1) {
        const headers: Record<string, string> = {
          'x-ms-continuationtoken': 'hdr-tok-2',
        };
        return {
          status: 200,
          headers,
          data: { value: [{ id: 1, path: '/Page1', order: 1 }] },
        };
      }
      return {
        status: 200,
        data: { value: [{ id: 2, path: '/Page2', order: 2 }] },
      };
    });

    const client = new WikiClient(ctx);
    const pages = await client.listWikiPages('test-proj', 'my-wiki');
    assert.deepStrictEqual(
      pages.map((p) => p.path),
      ['/Page1', '/Page2'],
    );
    assert.deepStrictEqual(bodies[1], {
      top: 100,
      continuationToken: 'hdr-tok-2',
    });
  });

  void it('encodes spaced/special-character project & wiki IDs and normalizes updatePage path', async () => {
    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(async (req) => {
      captured.push(req);
      if (req.method === 'GET') {
        return { status: 200, headers: { etag: '"e1"' }, data: 'old' };
      }
      return {
        status: 200,
        headers: { etag: '"e2"' },
        data: { path: '/Guide/Intro' },
      };
    });

    const client = new WikiClient(ctx);
    await client.updatePage(
      { content: 'updated' },
      'My Project',
      'My#Wiki',
      'Guide/Intro',
    );

    assert.strictEqual(
      captured[0].url,
      'https://dev.azure.com/test-org/My%20Project/_apis/wiki/wikis/My%23Wiki/pages',
    );
    assert.strictEqual(
      captured[1].url,
      'https://dev.azure.com/test-org/My%20Project/_apis/wiki/wikis/My%23Wiki/pages',
    );
    assert.strictEqual(captured[1].query?.path, '/Guide/Intro');
  });

  void it('validates ListWikiPagesSchema top bounds and trims continuationToken before HTTP', () => {
    const defaults = ListWikiPagesSchema.parse({
      wikiId: 'my-wiki',
    });
    assert.strictEqual(defaults.top, 100);
    assert.strictEqual(defaults.continuationToken, undefined);

    const parsed = ListWikiPagesSchema.parse({
      projectId: 'test-proj',
      wikiId: 'my-wiki',
      top: 25,
      continuationToken: '  tok-page-2  ',
    });
    assert.strictEqual(parsed.top, 25);
    assert.strictEqual(parsed.continuationToken, 'tok-page-2');

    for (const invalidTop of [0, -1, 101, 1.5]) {
      const res = ListWikiPagesSchema.safeParse({
        wikiId: 'my-wiki',
        top: invalidTop,
      });
      assert.strictEqual(
        res.success,
        false,
        `Expected top=${String(invalidTop)} to fail validation`,
      );
    }

    for (const invalidToken of ['', '   ']) {
      const res = ListWikiPagesSchema.safeParse({
        wikiId: 'my-wiki',
        continuationToken: invalidToken,
      });
      assert.strictEqual(
        res.success,
        false,
        `Expected continuationToken=${JSON.stringify(invalidToken)} to fail validation`,
      );
    }
  });

  void it('fetches a single sorted page in WikiClient.listWikiPagesPage and extracts body or header tokens', async () => {
    const capturedBodies: unknown[] = [];
    let call = 0;
    const ctx = createFakeContext(async (req) => {
      call += 1;
      capturedBodies.push(req.body);
      if (call === 1) {
        return {
          status: 200,
          data: {
            value: [
              { id: 3, path: '/Zeta', order: 2 },
              { id: 2, path: '/Beta', order: 1 },
              { id: 1, path: '/Alpha', order: 1 },
            ],
            continuationToken: 'body-tok-2',
          },
        };
      }
      if (call === 2) {
        return {
          status: 200,
          headers: { 'x-ms-continuationtoken': 'hdr-tok-3' },
          data: {
            value: [{ id: 4, path: '/Delta', order: 3 }],
          },
        };
      }
      return {
        status: 200,
        data: {
          value: [{ id: 5, path: '/Omega', order: 4 }],
          continuationToken: '   ',
        },
      };
    });

    const client = new WikiClient(ctx);

    const page1 = await client.listWikiPagesPage('test-proj', 'my-wiki', {
      top: 3,
    });
    assert.strictEqual(call, 1);
    assert.deepStrictEqual(capturedBodies[0], { top: 3 });
    assert.deepStrictEqual(
      page1.items.map((p) => p.path),
      ['/Alpha', '/Beta', '/Zeta'],
    );
    assert.strictEqual(page1.hasMore, true);
    assert.strictEqual(page1.continuationToken, 'body-tok-2');

    const page2 = await client.listWikiPagesPage('test-proj', 'my-wiki', {
      top: 1,
      continuationToken: page1.continuationToken,
    });
    assert.strictEqual(call, 2);
    assert.deepStrictEqual(capturedBodies[1], {
      top: 1,
      continuationToken: 'body-tok-2',
    });
    assert.strictEqual(page2.hasMore, true);
    assert.strictEqual(page2.continuationToken, 'hdr-tok-3');

    const page3 = await client.listWikiPagesPage('test-proj', 'my-wiki', {
      continuationToken: page2.continuationToken,
    });
    assert.strictEqual(call, 3);
    assert.deepStrictEqual(capturedBodies[2], {
      top: 100,
      continuationToken: 'hdr-tok-3',
    });
    assert.strictEqual(page3.hasMore, false);
    assert.strictEqual(Object.hasOwn(page3, 'continuationToken'), false);
  });

  void it('returns cursor-paginated structuredContent from list_wiki_pages tool handler', async () => {
    const listTool = wikisFeature.tools.find(
      (t) => t.name === 'list_wiki_pages',
    );
    assert.notStrictEqual(listTool, undefined);
    assert.match(listTool!.description, /paginated/i);
    assert.match(listTool!.description, /hasMore/);
    assert.match(listTool!.description, /continuationToken/);

    let calls = 0;
    const ctx = createFakeContext(async (req) => {
      calls += 1;
      const body = req.body as { top?: number; continuationToken?: string };
      if (!body.continuationToken) {
        return {
          status: 200,
          headers: { 'x-ms-continuationtoken': 'cursor-2' },
          data: {
            value: [
              { id: 2, path: '/Second', order: 2 },
              { id: 1, path: '/First', order: 1 },
            ],
          },
        };
      }
      return {
        status: 200,
        data: {
          value: [{ id: 3, path: '/Third', order: 3 }],
        },
      };
    });

    // Invalid top fails schema validation before any HTTP request runs
    await assert.rejects(() =>
      listTool!.execute(ctx, {
        projectId: 'test-proj',
        wikiId: 'my-wiki',
        top: 101,
      }),
    );
    assert.strictEqual(calls, 0);

    // First page without pagination params defaults to top=100 and executes 1 HTTP request
    const res1 = await listTool!.execute(ctx, {
      projectId: 'test-proj',
      wikiId: 'my-wiki',
    });
    assert.strictEqual(calls, 1);
    assert.notStrictEqual(res1.structuredContent, undefined);
    const validated1 = ListWikiPagesOutputSchema.parse(res1.structuredContent);
    assert.strictEqual(validated1.count, 2);
    assert.strictEqual(validated1.hasMore, true);
    assert.strictEqual(validated1.continuationToken, 'cursor-2');
    assert.deepStrictEqual(
      validated1.items.map((item) => item.path),
      ['/First', '/Second'],
    );

    // Second (final) page forwards continuationToken and omits it when done
    const res2 = await listTool!.execute(ctx, {
      projectId: 'test-proj',
      wikiId: 'my-wiki',
      continuationToken: validated1.continuationToken ?? undefined,
    });
    assert.strictEqual(calls, 2);
    assert.notStrictEqual(res2.structuredContent, undefined);
    const validated2 = ListWikiPagesOutputSchema.parse(res2.structuredContent);
    assert.strictEqual(validated2.count, 1);
    assert.strictEqual(validated2.hasMore, false);
    assert.strictEqual(
      Object.hasOwn(res2.structuredContent!, 'continuationToken'),
      false,
    );
  });

  void it('reduces 500-page mock wiki listing from 5 sequential HTTP calls to 1 HTTP call', async () => {
    const totalPages = 500;
    const allMockPages = Array.from({ length: totalPages }, (_, index) => ({
      id: index + 1,
      path: `/Page-${String(index + 1).padStart(3, '0')}`,
      order: index + 1,
    }));

    const create500PageContext = () => {
      let httpCalls = 0;
      const ctx = createFakeContext(async (req) => {
        httpCalls += 1;
        const body = (req.body ?? {}) as {
          top?: number;
          continuationToken?: string;
        };
        const top = body.top ?? 100;
        const offset = body.continuationToken
          ? Number.parseInt(body.continuationToken, 10)
          : 0;
        const slice = allMockPages.slice(offset, offset + top);
        const nextOffset = offset + slice.length;
        const nextToken =
          nextOffset < allMockPages.length ? String(nextOffset) : undefined;
        return {
          status: 200,
          ...(nextToken
            ? { headers: { 'x-ms-continuationtoken': nextToken } }
            : {}),
          data: { value: slice },
        };
      });
      return { ctx, getHttpCalls: () => httpCalls };
    };

    // Before (legacy full-drain client): 5 sequential pagesbatch calls for 500 pages
    const before = create500PageContext();
    const legacyClient = new WikiClient(before.ctx);
    const fullTree = await legacyClient.listWikiPages('test-proj', 'big-wiki');
    assert.strictEqual(fullTree.length, 500);
    assert.strictEqual(before.getHttpCalls(), 5);

    // After (cursor-paginated listWikiPagesPage): 1 pagesbatch call per invocation
    const after = create500PageContext();
    const firstPage = await listWikiPagesPage(
      {
        projectId: 'test-proj',
        wikiId: 'big-wiki',
      },
      after.ctx,
    );
    assert.strictEqual(after.getHttpCalls(), 1);
    assert.strictEqual(firstPage.count, 100);
    assert.strictEqual(firstPage.items.length, 100);
    assert.strictEqual(firstPage.hasMore, true);
    assert.strictEqual(firstPage.continuationToken, '100');
  });

  void it('uses metadata-only GET (includeContent=false, Accept: application/json) during pre-write ETag resolution', async () => {
    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(async (req) => {
      captured.push(req);
      if (req.method === 'GET') {
        assert.strictEqual(
          req.query?.includeContent,
          false,
          'Pre-write ETag lookup must send includeContent=false',
        );
        assert.notStrictEqual(
          req.headers?.Accept,
          'text/plain',
          'Pre-write ETag lookup must not request text/plain markdown body',
        );
        assert.strictEqual(req.headers?.Accept, 'application/json');
        return {
          status: 200,
          headers: { etag: 'W/"meta-etag-7"' },
          data: { id: 12, path: '/Architecture' },
        };
      }
      return {
        status: 200,
        headers: { etag: '"meta-etag-8"' },
        data: { path: '/Architecture', content: '# Updated' },
      };
    });

    const client = new WikiClient(ctx);
    const result = await client.updatePage(
      { content: '# Updated' },
      'test-proj',
      'my-wiki',
      '/Architecture',
    );

    assert.strictEqual(captured.length, 2);
    assert.strictEqual(captured[0].method, 'GET');
    assert.strictEqual(captured[0].query?.includeContent, false);
    assert.strictEqual(captured[0].headers?.Accept, 'application/json');
    assert.strictEqual(captured[1].method, 'PUT');
    assert.strictEqual(captured[1].headers?.['If-Match'], 'W/"meta-etag-7"');
    assert.partialDeepStrictEqual(result, {
      version: 'meta-etag-8',
      message: 'Page updated successfully',
    });
  });

  void it('skips pre-write GET when eTag is supplied to WikiClient.updatePage, updateWikiPage, and createWikiPage', async () => {
    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(async (req) => {
      captured.push(req);
      assert.notStrictEqual(
        req.method,
        'GET',
        'Supplying eTag must skip the pre-write GET request',
      );
      return {
        status: 200,
        headers: { etag: '"next-etag"' },
        data: { path: req.query?.path, content: '# Body' },
      };
    });

    // 1. Direct WikiClient.updatePage with unquoted eTag
    const client = new WikiClient(ctx);
    await client.updatePage(
      { content: '# Body 1' },
      'test-proj',
      'my-wiki',
      '/Direct',
      { eTag: 'etag-direct-1' },
    );

    // 2. updateWikiPage feature helper with already-quoted eTag
    await updateWikiPage(
      {
        projectId: 'test-proj',
        wikiId: 'my-wiki',
        pagePath: '/Updated',
        content: '# Body 2',
        comment: 'With ETag',
        eTag: '"etag-update-2"',
      },
      ctx,
    );

    // 3. createWikiPage feature helper with weak eTag
    await createWikiPage(
      {
        projectId: 'test-proj',
        wikiId: 'my-wiki',
        pagePath: '/Created',
        content: '# Body 3',
        comment: 'With weak ETag',
        eTag: 'W/"etag-create-3"',
      },
      ctx,
    );

    assert.strictEqual(captured.length, 3);
    assert.strictEqual(captured.filter((r) => r.method === 'GET').length, 0);
    assert.strictEqual(captured[0].headers?.['If-Match'], '"etag-direct-1"');
    assert.strictEqual(captured[1].headers?.['If-Match'], '"etag-update-2"');
    assert.strictEqual(captured[2].headers?.['If-Match'], 'W/"etag-create-3"');

    // Schemas reject empty/whitespace-only eTag values while keeping eTag optional
    assert.strictEqual(
      UpdateWikiPageSchema.safeParse({
        wikiId: 'my-wiki',
        pagePath: '/Home',
        content: '# Hi',
      }).success,
      true,
    );
    assert.strictEqual(
      UpdateWikiPageSchema.safeParse({
        wikiId: 'my-wiki',
        pagePath: '/Home',
        content: '# Hi',
        eTag: '   ',
      }).success,
      false,
    );
    assert.strictEqual(
      CreateWikiPageSchema.safeParse({
        wikiId: 'my-wiki',
        content: '# Hi',
      }).success,
      true,
    );
    assert.strictEqual(
      CreateWikiPageSchema.safeParse({
        wikiId: 'my-wiki',
        content: '# Hi',
        eTag: '',
      }).success,
      false,
    );
  });

  void it('returns eTag in get_wiki_page structuredContent while keeping plain-text content and getWikiPage unchanged', async () => {
    const getTool = wikisFeature.tools.find((t) => t.name === 'get_wiki_page');
    const updateTool = wikisFeature.tools.find(
      (t) => t.name === 'update_wiki_page',
    );
    assert.notStrictEqual(getTool, undefined);
    assert.notStrictEqual(updateTool, undefined);

    const captured: HttpRequestOptions[] = [];
    const ctxWithETag = createFakeContext(async (req) => {
      captured.push(req);
      if (req.method === 'GET') {
        assert.strictEqual(req.headers?.Accept, 'text/plain');
        assert.strictEqual(req.query?.includeContent, undefined);
        return {
          status: 200,
          headers: { etag: '"page-v5"' },
          data: '# Wiki Home\n\nFull markdown body.',
        };
      }
      return {
        status: 200,
        headers: { etag: '"page-v6"' },
        data: { path: '/Home', content: '# Wiki Home\n\nEdited body.' },
      };
    });

    // Direct TypeScript helper remains backward compatible (returns plain string)
    const plainText = await getWikiPage(
      { projectId: 'test-proj', wikiId: 'my-wiki', pagePath: '/Home' },
      ctxWithETag,
    );
    assert.strictEqual(plainText, '# Wiki Home\n\nFull markdown body.');

    // MCP tool returns plain-text content and structuredContent with eTag
    const toolRes = await getTool!.execute(ctxWithETag, {
      projectId: 'test-proj',
      wikiId: 'my-wiki',
      pagePath: '/Home',
    });
    assert.strictEqual(
      toolRes.content[0].text,
      '# Wiki Home\n\nFull markdown body.',
    );
    const parsedOutput = GetWikiPageOutputSchema.parse(
      toolRes.structuredContent,
    );
    assert.deepStrictEqual(parsedOutput, {
      wikiId: 'my-wiki',
      pagePath: '/Home',
      content: '# Wiki Home\n\nFull markdown body.',
      eTag: 'page-v5',
    });

    // Passing returned eTag to update_wiki_page skips pre-write GET (1 PUT only)
    captured.length = 0;
    await updateTool!.execute(ctxWithETag, {
      projectId: 'test-proj',
      wikiId: 'my-wiki',
      pagePath: '/Home',
      content: '# Wiki Home\n\nEdited body.',
      eTag: parsedOutput.eTag,
    });
    assert.strictEqual(captured.length, 1);
    assert.strictEqual(captured[0].method, 'PUT');
    assert.strictEqual(captured[0].headers?.['If-Match'], '"page-v5"');

    // When server omits ETag header, structuredContent omits eTag cleanly
    const ctxWithoutETag = createFakeContext(async () => ({
      status: 200,
      headers: {},
      data: '# No ETag Page',
    }));
    const noETagRes = await getTool!.execute(ctxWithoutETag, {
      projectId: 'test-proj',
      wikiId: 'my-wiki',
      pagePath: '/NoETag',
    });
    assert.strictEqual(noETagRes.content[0].text, '# No ETag Page');
    const parsedNoETag = GetWikiPageOutputSchema.parse(
      noETagRes.structuredContent,
    );
    assert.strictEqual(parsedNoETag.eTag, undefined);
    assert.strictEqual(
      Object.hasOwn(noETagRes.structuredContent!, 'eTag'),
      false,
    );
  });

  void it('propagates non-404 metadata lookup errors and maps HTTP 412 precondition failures', async () => {
    const forbiddenCtx = createFakeContext(async (req) => {
      throw new HttpError({
        message: 'Forbidden',
        status: 403,
        statusText: 'Forbidden',
        url: req.url,
      });
    });
    const forbiddenClient = new WikiClient(forbiddenCtx);
    await assert.rejects(
      () =>
        forbiddenClient.updatePage(
          { content: '# Blocked' },
          'test-proj',
          'my-wiki',
          '/Secret',
        ),
      AzureDevOpsPermissionError,
    );

    const conflictCtx = createFakeContext(async (req) => {
      throw new HttpError({
        message: 'The version does not match the current version of the page.',
        status: 412,
        statusText: 'Precondition Failed',
        url: req.url,
      });
    });
    const conflictClient = new WikiClient(conflictCtx);
    await assert.rejects(
      () =>
        conflictClient.updatePage(
          { content: '# Stale write' },
          'test-proj',
          'my-wiki',
          '/Home',
          { eTag: 'stale-etag' },
        ),
      AzureDevOpsValidationError,
    );
  });

  void it('benchmarks 100 KiB page pre-write transfer: metadata-only cuts bytes >95% and supplied eTag cuts HTTP calls from 2 to 1', async () => {
    const fullMarkdownBody = `# Large Page\n\n${'A'.repeat(100 * 1024)}`;
    const metadataJsonPayload = JSON.stringify({
      id: 42,
      path: '/Large-Page',
      order: 1,
      gitItemPath: '/Large-Page.md',
      url: 'https://dev.azure.com/test-org/test-proj/_apis/wiki/wikis/my-wiki/pages/42',
    });

    const createSizedWikiContext = () => {
      let httpCalls = 0;
      let preWriteBytesTransferred = 0;
      const ctx = createFakeContext(async (req) => {
        httpCalls += 1;
        if (req.method === 'GET') {
          if (
            req.query?.includeContent === false &&
            req.headers?.Accept === 'application/json'
          ) {
            preWriteBytesTransferred += Buffer.byteLength(
              metadataJsonPayload,
              'utf8',
            );
            return {
              status: 200,
              headers: { etag: '"v100"' },
              data: JSON.parse(metadataJsonPayload),
            };
          }
          preWriteBytesTransferred += Buffer.byteLength(
            fullMarkdownBody,
            'utf8',
          );
          return {
            status: 200,
            headers: { etag: '"v100"' },
            data: fullMarkdownBody,
          };
        }
        return {
          status: 200,
          headers: { etag: '"v101"' },
          data: { path: '/Large-Page', content: '# Updated' },
        };
      });
      return {
        ctx,
        getHttpCalls: () => httpCalls,
        getPreWriteBytes: () => preWriteBytesTransferred,
      };
    };

    // Baseline (full-body GET as previously executed before every updatePage)
    const baseline = createSizedWikiContext();
    const baselineClient = new WikiClient(baseline.ctx);
    await baselineClient.getPage('test-proj', 'my-wiki', '/Large-Page');
    const baselineBytes = baseline.getPreWriteBytes();
    assert.ok(baselineBytes > 100 * 1024);

    // After (metadata-only pre-write GET when eTag is omitted): >95% fewer bytes
    const metadataOnly = createSizedWikiContext();
    const metadataClient = new WikiClient(metadataOnly.ctx);
    await metadataClient.updatePage(
      { content: '# Updated' },
      'test-proj',
      'my-wiki',
      '/Large-Page',
    );
    const metadataBytes = metadataOnly.getPreWriteBytes();
    const byteReductionRatio = 1 - metadataBytes / baselineBytes;
    assert.strictEqual(metadataOnly.getHttpCalls(), 2);
    assert.ok(
      byteReductionRatio > 0.95,
      `Expected >95% pre-write byte reduction, got ${(byteReductionRatio * 100).toFixed(2)}% (${baselineBytes} -> ${metadataBytes} bytes)`,
    );

    // After (caller-supplied eTag): 1 HTTP request and 0 pre-write bytes
    const withETag = createSizedWikiContext();
    const withETagClient = new WikiClient(withETag.ctx);
    await withETagClient.updatePage(
      { content: '# Updated' },
      'test-proj',
      'my-wiki',
      '/Large-Page',
      { eTag: 'v100' },
    );
    assert.strictEqual(withETag.getHttpCalls(), 1);
    assert.strictEqual(withETag.getPreWriteBytes(), 0);
  });
});
