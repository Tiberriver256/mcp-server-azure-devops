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
import { WikiClient, buildUpdateWikiPageRequest } from './wiki-client.ts';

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
    const req = captured[0];
    assert.ok(req);
    assert.strictEqual(
      req.url,
      'https://ado.local:8080/tfs/DefaultCollection/test-proj/_apis/wiki/wikis/w1/pages',
    );
    assert.deepStrictEqual(req.query, {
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

    const getReq = captured[0];
    const putReq = captured[1];
    assert.ok(getReq);
    assert.ok(putReq);
    assert.strictEqual(
      getReq.url,
      'https://dev.azure.com/test-org/My%20Project/_apis/wiki/wikis/My%23Wiki/pages',
    );
    assert.strictEqual(
      putReq.url,
      'https://dev.azure.com/test-org/My%20Project/_apis/wiki/wikis/My%23Wiki/pages',
    );
    assert.strictEqual(putReq.query?.['path'], '/Guide/Intro');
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
      validated1.items.map((item) => item['path']),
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

  void it('uses metadata-only pre-flight (includeContent=false, Accept: application/json) while keeping getPage text/plain', async () => {
    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(async (req) => {
      captured.push(req);
      if (
        req.method === 'GET' &&
        req.headers?.['Accept'] === 'application/json'
      ) {
        return {
          status: 200,
          headers: { etag: '"meta-etag-7"' },
          data: { id: 1, path: '/Architecture' },
        };
      }
      if (req.method === 'GET') {
        return {
          status: 200,
          headers: { etag: '"meta-etag-7"' },
          data: '# Full Markdown Body',
        };
      }
      return {
        status: 200,
        headers: { etag: '"meta-etag-8"' },
        data: { path: '/Architecture', content: '# Updated' },
      };
    });

    const client = new WikiClient(ctx);

    const page = await client.getPage('test-proj', 'my-wiki', '/Architecture');
    assert.deepStrictEqual(page, {
      content: '# Full Markdown Body',
      eTag: 'meta-etag-7',
    });
    const getPageReq = captured[0];
    assert.ok(getPageReq);
    assert.strictEqual(getPageReq.headers?.['Accept'], 'text/plain');
    assert.strictEqual(getPageReq.responseType, 'text');
    assert.strictEqual(getPageReq.query?.['includeContent'], undefined);

    const updated = await client.updatePage(
      { content: '# Updated' },
      'test-proj',
      'my-wiki',
      '/Architecture',
    );
    assert.partialDeepStrictEqual(updated, {
      version: 'meta-etag-8',
      message: 'Page updated successfully',
    });

    const preflightReq = captured[1];
    assert.ok(preflightReq);
    assert.strictEqual(preflightReq.method, 'GET');
    assert.strictEqual(preflightReq.headers?.['Accept'], 'application/json');
    assert.strictEqual(preflightReq.responseType, 'json');
    assert.deepStrictEqual(preflightReq.query, {
      'api-version': '7.1',
      path: '/Architecture',
      includeContent: false,
    });

    const putReq = captured[2];
    assert.ok(putReq);
    assert.strictEqual(putReq.method, 'PUT');
    assert.strictEqual(putReq.headers?.['If-Match'], '"meta-etag-7"');
  });

  void it('skips pre-flight GET when caller supplies eTag to update_wiki_page or create_wiki_page', async () => {
    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(async (req) => {
      captured.push(req);
      return {
        status: 200,
        headers: { etag: '"v2"' },
        data: { path: '/Docs/Spec', content: '# Revised' },
      };
    });

    // Unquoted eTag via updateWikiPage -> single PUT with quoted If-Match
    await updateWikiPage(
      {
        projectId: 'test-proj',
        wikiId: 'my-wiki',
        pagePath: '/Docs/Spec',
        content: '# Revised',
        comment: 'Direct update',
        eTag: '  v1  ',
      },
      ctx,
    );

    assert.strictEqual(captured.length, 1);
    const firstPut = captured[0];
    assert.ok(firstPut);
    assert.strictEqual(firstPut.method, 'PUT');
    assert.strictEqual(firstPut.headers?.['If-Match'], '"v1"');

    // Weak ETag via createWikiPage -> single PUT preserving W/"..."
    await createWikiPage(
      {
        projectId: 'test-proj',
        wikiId: 'my-wiki',
        pagePath: '/Docs/Spec',
        content: '# Revised Again',
        eTag: 'W/"v2"',
      },
      ctx,
    );

    assert.strictEqual(captured.length, 2);
    const secondPut = captured[1];
    assert.ok(secondPut);
    assert.strictEqual(secondPut.method, 'PUT');
    assert.strictEqual(secondPut.headers?.['If-Match'], 'W/"v2"');
  });

  void it('validates eTag trimming/blank rejection in schemas and normalizes whitespace-only eTag in WikiClient.updatePage', async () => {
    for (const schema of [UpdateWikiPageSchema, CreateWikiPageSchema]) {
      const trimmed = schema.parse({
        wikiId: 'my-wiki',
        pagePath: '/Home',
        content: '# Hello',
        eTag: '  etag-99  ',
      });
      assert.strictEqual(trimmed.eTag, 'etag-99');

      const nullable = schema.parse({
        wikiId: 'my-wiki',
        pagePath: '/Home',
        content: '# Hello',
        eTag: null,
      });
      assert.strictEqual(nullable.eTag, null);

      const omitted = schema.parse({
        wikiId: 'my-wiki',
        pagePath: '/Home',
        content: '# Hello',
      });
      assert.strictEqual(omitted.eTag, undefined);

      for (const blank of ['', '   ', '\t\n']) {
        const res = schema.safeParse({
          wikiId: 'my-wiki',
          pagePath: '/Home',
          content: '# Hello',
          eTag: blank,
        });
        assert.strictEqual(
          res.success,
          false,
          `Expected blank eTag ${JSON.stringify(blank)} to fail schema validation`,
        );
      }
    }

    // Direct programmatic call with whitespace-only eTag triggers metadata pre-flight and sends fetched ETag
    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(async (req) => {
      captured.push(req);
      if (req.method === 'GET') {
        return {
          status: 200,
          headers: { etag: '"fetched-etag"' },
          data: { id: 1, path: '/Home' },
        };
      }
      return {
        status: 200,
        headers: { etag: '"next-etag"' },
        data: { path: '/Home', content: '# Updated' },
      };
    });

    const client = new WikiClient(ctx);
    await client.updatePage(
      { content: '# Updated' },
      'test-proj',
      'my-wiki',
      '/Home',
      { eTag: '   ', comment: 'Whitespace fallback' },
    );

    assert.strictEqual(captured.length, 2);
    const preflightGet = captured[0];
    const updatePut = captured[1];
    assert.ok(preflightGet);
    assert.ok(updatePut);
    assert.strictEqual(preflightGet.method, 'GET');
    assert.strictEqual(preflightGet.headers?.['Accept'], 'application/json');
    assert.strictEqual(preflightGet.query?.['includeContent'], false);
    assert.strictEqual(updatePut.method, 'PUT');
    assert.strictEqual(updatePut.headers?.['If-Match'], '"fetched-etag"');
  });

  void it('maps HTTP 412 conflict on stale caller-supplied eTag to AzureDevOpsValidationError without retrying', async () => {
    let calls = 0;
    const ctx = createFakeContext(async (req) => {
      calls += 1;
      throw new HttpError({
        message: 'The page version does not match',
        status: 412,
        statusText: 'Precondition Failed',
        url: req.url,
        responseData: { message: 'Specified version does not match.' },
      });
    });

    await assert.rejects(
      () =>
        updateWikiPage(
          {
            projectId: 'test-proj',
            wikiId: 'my-wiki',
            pagePath: '/Home',
            content: '# Stale write',
            eTag: 'stale-etag',
          },
          ctx,
        ),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(calls, 1);
  });

  void it('exposes optional version in get_wiki_page structuredContent while keeping plain-text output and getWikiPage string return', async () => {
    const getTool = wikisFeature.tools.find((t) => t.name === 'get_wiki_page');
    const updateTool = wikisFeature.tools.find(
      (t) => t.name === 'update_wiki_page',
    );
    assert.notStrictEqual(getTool, undefined);
    assert.notStrictEqual(updateTool, undefined);

    const captured: HttpRequestOptions[] = [];
    const ctx = createFakeContext(async (req) => {
      captured.push(req);
      if (req.method === 'GET' && req.query?.['path'] === '/NoETag') {
        return {
          status: 200,
          data: '# Page without ETag',
        };
      }
      if (req.method === 'GET') {
        return {
          status: 200,
          headers: { etag: '"rev-10"' },
          data: '# Existing Page',
        };
      }
      return {
        status: 200,
        headers: { etag: '"rev-11"' },
        data: { path: '/Guide', content: '# Updated Guide' },
      };
    });

    // getWikiPage programmatic API still returns plain string
    const plainContent = await getWikiPage(
      { projectId: 'test-proj', wikiId: 'my-wiki', pagePath: '/Guide' },
      ctx,
    );
    assert.strictEqual(plainContent, '# Existing Page');

    // get_wiki_page tool includes structuredContent.version when ETag header is returned
    const withVersionRes = await getTool!.execute(ctx, {
      projectId: 'test-proj',
      wikiId: 'my-wiki',
      pagePath: '/Guide',
    });
    assert.strictEqual(withVersionRes.content[0]?.type, 'text');
    if (withVersionRes.content[0]?.type === 'text') {
      assert.strictEqual(withVersionRes.content[0].text, '# Existing Page');
    }
    const parsedWithVersion = GetWikiPageOutputSchema.parse(
      withVersionRes.structuredContent,
    );
    assert.deepStrictEqual(parsedWithVersion, {
      wikiId: 'my-wiki',
      pagePath: '/Guide',
      content: '# Existing Page',
      version: 'rev-10',
    });

    // Round-trip: pass returned version as eTag to update_wiki_page -> single PUT, no pre-flight GET
    const requestsBeforeUpdate = captured.length;
    await updateTool!.execute(ctx, {
      projectId: 'test-proj',
      wikiId: 'my-wiki',
      pagePath: '/Guide',
      content: '# Updated Guide',
      eTag: parsedWithVersion.version,
    });
    assert.strictEqual(captured.length - requestsBeforeUpdate, 1);
    const updateReq = captured[requestsBeforeUpdate];
    assert.ok(updateReq);
    assert.strictEqual(updateReq.method, 'PUT');
    assert.strictEqual(updateReq.headers?.['If-Match'], '"rev-10"');

    // get_wiki_page omits version when response has no ETag header
    const withoutVersionRes = await getTool!.execute(ctx, {
      projectId: 'test-proj',
      wikiId: 'my-wiki',
      pagePath: '/NoETag',
    });
    const parsedWithoutVersion = GetWikiPageOutputSchema.parse(
      withoutVersionRes.structuredContent,
    );
    assert.strictEqual(parsedWithoutVersion.content, '# Page without ETag');
    assert.strictEqual(
      Object.hasOwn(withoutVersionRes.structuredContent!, 'version'),
      false,
    );
  });

  void it('reduces pre-flight bytes and HTTP request counts on a large mock wiki page', async () => {
    const largeMarkdownBody = `# Large Spec\n${'lorem ipsum '.repeat(20_000)}`;
    const metadataPayload = {
      id: 42,
      path: '/LargeSpec',
      gitItemPath: '/LargeSpec.md',
      order: 1,
    };
    const fullBodyBytes = Buffer.byteLength(largeMarkdownBody, 'utf8');
    const metadataBytes = Buffer.byteLength(
      JSON.stringify(metadataPayload),
      'utf8',
    );
    assert.ok(fullBodyBytes > 200_000);
    assert.ok(metadataBytes < 500);

    const createLargePageHarness = () => {
      let requestCount = 0;
      let preflightBytes = 0;
      const ctx = createFakeContext(async (req) => {
        requestCount += 1;
        if (req.method === 'GET') {
          if (
            req.query?.['includeContent'] === false &&
            req.headers?.['Accept'] === 'application/json'
          ) {
            preflightBytes += metadataBytes;
            return {
              status: 200,
              headers: { etag: '"large-v1"' },
              data: metadataPayload,
            };
          }
          preflightBytes += fullBodyBytes;
          return {
            status: 200,
            headers: { etag: '"large-v1"' },
            data: largeMarkdownBody,
          };
        }
        return {
          status: 200,
          headers: { etag: '"large-v2"' },
          data: { path: '/LargeSpec', content: '# Updated' },
        };
      });
      return {
        ctx,
        getStats: () => ({ requestCount, preflightBytes }),
      };
    };

    // Baseline full-body read transfers >200 KB
    const baselineRead = createLargePageHarness();
    const baselineClient = new WikiClient(baselineRead.ctx);
    await baselineClient.getPage('test-proj', 'my-wiki', '/LargeSpec');
    assert.strictEqual(baselineRead.getStats().requestCount, 1);
    assert.strictEqual(baselineRead.getStats().preflightBytes, fullBodyBytes);

    // Fallback update without eTag: 2 requests, metadata-only pre-flight (<500 bytes instead of >200 KB)
    const fallbackWrite = createLargePageHarness();
    const fallbackClient = new WikiClient(fallbackWrite.ctx);
    await fallbackClient.updatePage(
      { content: '# Updated' },
      'test-proj',
      'my-wiki',
      '/LargeSpec',
    );
    assert.strictEqual(fallbackWrite.getStats().requestCount, 2);
    assert.strictEqual(fallbackWrite.getStats().preflightBytes, metadataBytes);
    assert.ok(fallbackWrite.getStats().preflightBytes < fullBodyBytes / 100);

    // Caller-supplied eTag passthrough: 1 request (PUT only), 0 pre-flight bytes
    const passthroughWrite = createLargePageHarness();
    const passthroughClient = new WikiClient(passthroughWrite.ctx);
    await passthroughClient.updatePage(
      { content: '# Updated' },
      'test-proj',
      'my-wiki',
      '/LargeSpec',
      { eTag: 'large-v1' },
    );
    assert.strictEqual(passthroughWrite.getStats().requestCount, 1);
    assert.strictEqual(passthroughWrite.getStats().preflightBytes, 0);
  });

  void it('rejects eTag values containing CR, LF, or control characters in schemas and buildUpdateWikiPageRequest', () => {
    const badETags = [
      'rev-1\r\nX-Injected: true',
      'rev-1\nrev-2',
      'rev-1\rrev-2',
      'rev-\u0000-null',
      'rev-\u001f-ctrl',
      'rev-\u007f-del',
    ];

    for (const badETag of badETags) {
      assert.strictEqual(
        UpdateWikiPageSchema.safeParse({
          wikiId: 'my-wiki',
          pagePath: '/Home',
          content: '# Updated',
          eTag: badETag,
        }).success,
        false,
        `UpdateWikiPageSchema must reject eTag ${JSON.stringify(badETag)}`,
      );

      assert.strictEqual(
        CreateWikiPageSchema.safeParse({
          wikiId: 'my-wiki',
          pagePath: '/Home',
          content: '# Created',
          eTag: badETag,
        }).success,
        false,
        `CreateWikiPageSchema must reject eTag ${JSON.stringify(badETag)}`,
      );

      assert.throws(
        () =>
          buildUpdateWikiPageRequest({
            baseUrl: 'https://dev.azure.com/test-org',
            project: 'test-proj',
            wikiId: 'my-wiki',
            pagePath: '/Home',
            apiVersion: '7.1',
            content: { content: '# Updated' },
            options: { eTag: badETag },
          }),
        AzureDevOpsValidationError,
      );
    }
  });
});
