import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../errors/index.ts';
import {
  deleteVersionedVsoResource,
  getVersionedVsoCollection,
  hasVsoRestDel,
  hasVsoRestGet,
} from './vso-rest-client.ts';
import type {
  VsoRestClientLike,
  VsoRestDelClientLike,
  VsoRestGetClientLike,
  VsoRestResponse,
  VsoVersioningData,
} from './vso-rest-client.ts';

function createGetClient(overrides?: {
  verData?: VsoVersioningData;
  response?: VsoRestResponse<unknown>;
  formatResponse?: (
    data: unknown,
    typeInfo: unknown,
    isCollection: boolean,
  ) => unknown;
}) {
  const getVersioningData = mock.fn((..._args: unknown[]) =>
    Promise.resolve(
      overrides?.verData ?? {
        requestUrl: 'https://dev.azure.com/org/proj/_apis/test/items',
        apiVersion: '7.1',
      },
    ),
  );
  const createRequestOptions = mock.fn(
    (contentType: string, apiVersion: string) => ({
      acceptHeader: `${contentType};api-version=${apiVersion}`,
    }),
  );
  const restGet = mock.fn((..._args: unknown[]) =>
    Promise.resolve(
      overrides?.response ?? {
        statusCode: 200,
        result: { value: [{ id: 1 }, { id: 2 }] },
        headers: { 'x-ms-continuationtoken': 'tok-next' },
      },
    ),
  );

  const client: VsoRestClientLike = {
    vsoClient: { getVersioningData },
    createRequestOptions,
    rest: {
      get: <T>(url: string, options?: Record<string, unknown>) =>
        restGet(url, options) as Promise<VsoRestResponse<T>>,
    },
    ...(overrides?.formatResponse
      ? { formatResponse: overrides.formatResponse }
      : {}),
  };

  return { client, getVersioningData, createRequestOptions, restGet };
}

function createDelClient(overrides?: {
  verData?: VsoVersioningData;
  response?: VsoRestResponse<unknown>;
}) {
  const getVersioningData = mock.fn((..._args: unknown[]) =>
    Promise.resolve(
      overrides?.verData ?? {
        requestUrl: 'https://dev.azure.com/org/proj/_apis/git/reviewers/1',
        apiVersion: '7.1',
      },
    ),
  );
  const createRequestOptions = mock.fn(
    (contentType: string, apiVersion: string) => ({
      acceptHeader: `${contentType};api-version=${apiVersion}`,
    }),
  );
  const restDel = mock.fn((..._args: unknown[]) =>
    Promise.resolve(
      overrides?.response ?? {
        statusCode: 204,
        result: null,
      },
    ),
  );

  const client: VsoRestClientLike = {
    vsoClient: { getVersioningData },
    createRequestOptions,
    rest: {
      del: <T>(url: string, options?: Record<string, unknown>) =>
        restDel(url, options) as Promise<VsoRestResponse<T>>,
    },
  };

  return { client, getVersioningData, createRequestOptions, restDel };
}

void describe('vso-rest-client unit', () => {
  void describe('capability guards', () => {
    void it('hasVsoRestGet identifies GET-capable clients and rejects incomplete mocks', () => {
      const { client } = createGetClient();
      assert.strictEqual(hasVsoRestGet(client), true);
      const typed: VsoRestGetClientLike | undefined = hasVsoRestGet(client)
        ? client
        : undefined;
      assert.ok(typed);

      assert.strictEqual(hasVsoRestGet(null), false);
      assert.strictEqual(hasVsoRestGet(undefined), false);
      assert.strictEqual(hasVsoRestGet('not-an-object'), false);
      assert.strictEqual(hasVsoRestGet({}), false);
      assert.strictEqual(
        hasVsoRestGet({
          vsoClient: {},
          createRequestOptions: () => ({}),
          rest: { get: () => Promise.resolve({ result: [] }) },
        }),
        false,
      );
      assert.strictEqual(
        hasVsoRestGet({
          vsoClient: { getVersioningData: () => Promise.resolve({}) },
          rest: { get: () => Promise.resolve({ result: [] }) },
        }),
        false,
      );
      assert.strictEqual(
        hasVsoRestGet({
          vsoClient: { getVersioningData: () => Promise.resolve({}) },
          createRequestOptions: () => ({}),
          rest: { del: () => Promise.resolve({ result: null }) },
        }),
        false,
      );
    });

    void it('hasVsoRestDel identifies DELETE-capable clients and rejects incomplete mocks', () => {
      const { client } = createDelClient();
      assert.strictEqual(hasVsoRestDel(client), true);
      const typed: VsoRestDelClientLike | undefined = hasVsoRestDel(client)
        ? client
        : undefined;
      assert.ok(typed);

      assert.strictEqual(hasVsoRestDel(null), false);
      assert.strictEqual(hasVsoRestDel(undefined), false);
      assert.strictEqual(hasVsoRestDel(42), false);
      assert.strictEqual(hasVsoRestDel({}), false);
      assert.strictEqual(
        hasVsoRestDel({
          vsoClient: { getVersioningData: () => Promise.resolve({}) },
          createRequestOptions: () => ({}),
          rest: { get: () => Promise.resolve({ result: [] }) },
        }),
        false,
      );
    });
  });

  void describe('getVersionedVsoCollection', () => {
    void it('returns { handled: false } when client lacks required REST capabilities', async () => {
      const res = await getVersionedVsoCollection({
        client: {},
        apiVersion: '7.1',
        area: 'git',
        locationId: 'loc-1',
      });
      assert.deepStrictEqual(res, { handled: false });
    });

    void it('strips undefined queryParams, applies transformUrl, extracts continuation token, and falls back when formatResponse is absent', async () => {
      const { client, getVersioningData, createRequestOptions, restGet } =
        createGetClient({
          response: {
            statusCode: 200,
            result: { value: [{ id: 10 }, { id: 20 }] },
            headers: { 'X-MS-ContinuationToken': ' page-2 ' },
          },
        });

      const res = await getVersionedVsoCollection<{ id: number }>({
        client,
        apiVersion: '7.2-preview.1',
        area: 'git',
        locationId: 'loc-1',
        routeValues: { project: 'proj' },
        queryParams: { top: 50, filter: undefined, includeStatuses: true },
        transformUrl: (url, ver) => `${url}?transformed=${ver}`,
      });

      assert.deepStrictEqual(res, {
        handled: true,
        items: [{ id: 10 }, { id: 20 }],
        continuationToken: 'page-2',
      });
      assert.deepStrictEqual(getVersioningData.mock.calls[0]?.arguments, [
        '7.2-preview.1',
        'git',
        'loc-1',
        { project: 'proj' },
        { top: 50, includeStatuses: true },
      ]);
      assert.deepStrictEqual(createRequestOptions.mock.calls[0]?.arguments, [
        'application/json',
        '7.1',
      ]);
      assert.strictEqual(
        restGet.mock.calls[0]?.arguments[0],
        'https://dev.azure.com/org/proj/_apis/test/items?transformed=7.1',
      );
    });

    void it('handles raw array result and null result without formatResponse', async () => {
      const arrayCase = createGetClient({
        response: { statusCode: 200, result: [{ id: 1 }], headers: {} },
      });
      const arrayRes = await getVersionedVsoCollection<{ id: number }>({
        client: arrayCase.client,
        apiVersion: '7.1',
        area: 'testplan',
        locationId: 'loc-1',
      });
      assert.deepStrictEqual(arrayRes, {
        handled: true,
        items: [{ id: 1 }],
        continuationToken: undefined,
      });

      const nullCase = createGetClient({
        response: { statusCode: 200, result: null, headers: {} },
      });
      const nullRes = await getVersionedVsoCollection<{ id: number }>({
        client: nullCase.client,
        apiVersion: '7.1',
        area: 'testplan',
        locationId: 'loc-1',
      });
      assert.deepStrictEqual(nullRes, {
        handled: true,
        items: [],
        continuationToken: undefined,
      });
    });

    void it('applies formatResponse when present and guards non-array return values', async () => {
      const typeInfo = { name: 'Item' };
      const formatResponse = mock.fn(() => [{ id: 99 }]);
      const { client } = createGetClient({ formatResponse });

      const res = await getVersionedVsoCollection<{ id: number }>({
        client,
        apiVersion: '7.1',
        area: 'testplan',
        locationId: 'loc-1',
        typeInfo,
      });

      assert.deepStrictEqual(res, {
        handled: true,
        items: [{ id: 99 }],
        continuationToken: 'tok-next',
      });
      assert.strictEqual(formatResponse.mock.callCount(), 1);
      assert.deepStrictEqual(formatResponse.mock.calls[0]?.arguments, [
        { value: [{ id: 1 }, { id: 2 }] },
        typeInfo,
        true,
      ]);

      const badFormat = createGetClient({
        formatResponse: () => ({ notAnArray: true }),
      });
      const badRes = await getVersionedVsoCollection<{ id: number }>({
        client: badFormat.client,
        apiVersion: '7.1',
        area: 'testplan',
        locationId: 'loc-1',
      });
      assert.deepStrictEqual(badRes, {
        handled: true,
        items: [],
        continuationToken: 'tok-next',
      });
    });

    void it('rejects missing verData.requestUrl or verData.apiVersion', async () => {
      const missingUrl = createGetClient({
        verData: { requestUrl: '', apiVersion: '7.1' },
      });
      await assert.rejects(
        () =>
          getVersionedVsoCollection({
            client: missingUrl.client,
            apiVersion: '7.1',
            area: 'git',
            locationId: 'loc-1',
            onMissingVersioningData: () =>
              new AzureDevOpsError('custom missing url'),
          }),
        (err: unknown) =>
          err instanceof AzureDevOpsError &&
          err.message === 'custom missing url',
      );
      assert.strictEqual(missingUrl.restGet.mock.callCount(), 0);

      const missingVersion = createGetClient({
        verData: {
          requestUrl: 'https://dev.azure.com/org/proj/_apis/test/items',
          apiVersion: '',
        },
      });
      await assert.rejects(
        () =>
          getVersionedVsoCollection({
            client: missingVersion.client,
            apiVersion: '7.1',
            area: 'git',
            locationId: 'loc-1',
          }),
        AzureDevOpsError,
      );
      assert.strictEqual(missingVersion.restGet.mock.callCount(), 0);
    });

    void it('handles HTTP 404 via caller error factory or default AzureDevOpsResourceNotFoundError', async () => {
      const { client } = createGetClient({
        response: { statusCode: 404, result: null, headers: {} },
      });

      await assert.rejects(
        () =>
          getVersionedVsoCollection({
            client,
            apiVersion: '7.1',
            area: 'git',
            locationId: 'loc-1',
            onNotFound: (url) =>
              new AzureDevOpsResourceNotFoundError(`Custom 404: ${url}`),
          }),
        (err: unknown) =>
          err instanceof AzureDevOpsResourceNotFoundError &&
          err.message.startsWith('Custom 404: https://dev.azure.com/'),
      );

      await assert.rejects(
        () =>
          getVersionedVsoCollection({
            client,
            apiVersion: '7.1',
            area: 'git',
            locationId: 'loc-1',
          }),
        AzureDevOpsResourceNotFoundError,
      );
    });
  });

  void describe('deleteVersionedVsoResource', () => {
    void it('returns { handled: false } when client lacks required REST capabilities', async () => {
      const res = await deleteVersionedVsoResource({
        client: {},
        apiVersion: '7.1',
        area: 'git',
        locationId: 'loc-del',
      });
      assert.deepStrictEqual(res, { handled: false });
    });

    void it('returns { handled: true } on successful DELETE', async () => {
      const { client, getVersioningData, restDel } = createDelClient();

      const res = await deleteVersionedVsoResource({
        client,
        apiVersion: '7.2-preview.1',
        area: 'git',
        locationId: 'loc-del',
        routeValues: { project: 'proj', reviewerId: '1' },
      });

      assert.deepStrictEqual(res, { handled: true });
      assert.deepStrictEqual(getVersioningData.mock.calls[0]?.arguments, [
        '7.2-preview.1',
        'git',
        'loc-del',
        { project: 'proj', reviewerId: '1' },
      ]);
      assert.strictEqual(restDel.mock.callCount(), 1);
    });

    void it('rejects missing verData.requestUrl or verData.apiVersion', async () => {
      const { client, restDel } = createDelClient({
        verData: { requestUrl: undefined, apiVersion: '7.1' },
      });

      await assert.rejects(
        () =>
          deleteVersionedVsoResource({
            client,
            apiVersion: '7.1',
            area: 'git',
            locationId: 'loc-del',
            onMissingVersioningData: () =>
              new AzureDevOpsError('missing delete url'),
          }),
        (err: unknown) =>
          err instanceof AzureDevOpsError &&
          err.message === 'missing delete url',
      );
      assert.strictEqual(restDel.mock.callCount(), 0);
    });

    void it('delegates HTTP 404 and >= 400 status codes to caller error factories', async () => {
      const notFoundCase = createDelClient({
        response: { statusCode: 404, result: null },
      });
      await assert.rejects(
        () =>
          deleteVersionedVsoResource({
            client: notFoundCase.client,
            apiVersion: '7.1',
            area: 'git',
            locationId: 'loc-del',
            onNotFound: () =>
              new AzureDevOpsResourceNotFoundError('reviewer missing'),
          }),
        (err: unknown) =>
          err instanceof AzureDevOpsResourceNotFoundError &&
          err.message === 'reviewer missing',
      );

      const serverErrorCase = createDelClient({
        response: { statusCode: 500, result: null },
      });
      await assert.rejects(
        () =>
          deleteVersionedVsoResource({
            client: serverErrorCase.client,
            apiVersion: '7.1',
            area: 'git',
            locationId: 'loc-del',
            onErrorStatus: (status) =>
              new AzureDevOpsError(`failed with HTTP ${status}`),
          }),
        (err: unknown) =>
          err instanceof AzureDevOpsError &&
          err.message === 'failed with HTTP 500',
      );
    });
  });
});
