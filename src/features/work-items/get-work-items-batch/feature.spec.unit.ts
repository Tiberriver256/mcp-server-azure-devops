import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { workItemsFeature } from '../index.ts';
import { getWorkItemsBatch } from './feature.ts';

function connectionWith(api: Record<string, unknown>): WebApi {
  return {
    serverUrl: 'https://dev.azure.com/org',
    getWorkItemTrackingApi: mock.fn(() => Promise.resolve(api)),
  } as unknown as WebApi;
}

void describe('getWorkItemsBatch unit', () => {
  void test('sends ids, fields, asOf Date, $expand, errorPolicy and project to the SDK', async () => {
    const mockBatch = mock.fn((..._args: unknown[]) =>
      Promise.resolve([{ id: 3 }, { id: 1 }]),
    );
    const connection = connectionWith({ getWorkItemsBatch: mockBatch });

    await getWorkItemsBatch(connection, {
      ids: [1, 3, 1],
      projectId: 'DemoProject',
      fields: [' System.Title ', 'System.Title', 'System.State'],
      asOf: '2026-01-31',
      expand: 'none',
      errorPolicy: 'fail',
    });

    assert.strictEqual(mockBatch.mock.callCount(), 1);
    const [request, project] = mockBatch.mock.calls[0]?.arguments ?? [];
    assert.deepStrictEqual(request, {
      ids: [1, 3],
      errorPolicy: 1,
      fields: ['System.Title', 'System.State'],
      asOf: new Date('2026-01-31T00:00:00Z'),
      $expand: 0,
    });
    assert.strictEqual(
      Object.prototype.toString.call((request as { asOf: unknown }).asOf),
      '[object Date]',
    );
    assert.strictEqual(project, 'DemoProject');
  });

  void test('defaults errorPolicy to omit and omits optional request keys', async () => {
    const mockBatch = mock.fn((..._args: unknown[]) =>
      Promise.resolve([{ id: 5 }]),
    );
    await getWorkItemsBatch(connectionWith({ getWorkItemsBatch: mockBatch }), {
      ids: [5],
      expand: 'relations',
    });
    assert.deepStrictEqual(mockBatch.mock.calls[0]?.arguments, [
      { ids: [5], errorPolicy: 2, $expand: 1 },
      undefined,
    ]);
  });

  void test('preserves requested order and reports missing IDs', async () => {
    const connection = connectionWith({
      getWorkItemsBatch: mock.fn(() =>
        Promise.resolve([{ id: 30 }, null, { id: 10 }]),
      ),
    });

    const result = await getWorkItemsBatch(connection, { ids: [10, 20, 30] });

    assert.deepStrictEqual(
      result.items.map((item) => item.id),
      [10, 30],
    );
    assert.deepStrictEqual(result.missingIds, [20]);
    assert.strictEqual(result.count, 2);
    assert.strictEqual(result.requestedCount, 3);
  });

  void test('handles an empty or undefined SDK response as all missing', async () => {
    const connection = connectionWith({
      getWorkItemsBatch: mock.fn(() => Promise.resolve(undefined)),
    });
    const result = await getWorkItemsBatch(connection, { ids: [1, 2] });
    assert.deepStrictEqual(result.items, []);
    assert.deepStrictEqual(result.missingIds, [1, 2]);
  });

  void test('rejects invalid input with AzureDevOpsValidationError before any network call', async () => {
    const getApi = mock.fn();
    const connection = {
      getWorkItemTrackingApi: getApi,
    } as unknown as WebApi;

    const invalidInputs = [
      { ids: [] },
      { ids: [0] },
      { ids: [1.5] },
      { ids: Array.from({ length: 201 }, (_, i) => i + 1) },
      { ids: [1], asOf: '2026-02-31' },
      { ids: [1], asOf: 'yesterday' },
      { ids: [1], fields: ['System.Title'], expand: 'all' as const },
    ];
    for (const input of invalidInputs) {
      await assert.rejects(
        () => getWorkItemsBatch(connection, input),
        AzureDevOpsValidationError,
      );
    }
    assert.strictEqual(getApi.mock.callCount(), 0);
  });

  void test('maps a 404 to AzureDevOpsResourceNotFoundError', async () => {
    const connection = connectionWith({
      getWorkItemsBatch: mock.fn(() =>
        Promise.reject(Object.assign(new Error('nope'), { statusCode: 404 })),
      ),
    });
    await assert.rejects(
      () => getWorkItemsBatch(connection, { ids: [1], errorPolicy: 'fail' }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void test('wraps unexpected errors in AzureDevOpsError', async () => {
    const connection = connectionWith({
      getWorkItemsBatch: mock.fn(() =>
        Promise.reject(new Error('Network failure')),
      ),
    });
    await assert.rejects(
      () => getWorkItemsBatch(connection, { ids: [1] }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.strictEqual(
          err.message,
          'Failed to get work items batch: Network failure',
        );
        return true;
      },
    );
  });

  void test('registers get_work_items_batch as a read-only closed-world tool with structuredContent', async () => {
    const tool = workItemsFeature.tools.find(
      (t) => t.name === 'get_work_items_batch',
    );
    assert.ok(tool);
    assert.strictEqual(tool.readOnly, true);
    assert.strictEqual(tool.annotations.readOnlyHint, true);
    assert.strictEqual(tool.annotations.destructiveHint, false);
    assert.strictEqual(tool.annotations.idempotentHint, true);
    assert.strictEqual(tool.annotations.openWorldHint, false);

    const mockBatch = mock.fn((..._args: unknown[]) =>
      Promise.resolve([{ id: 7, fields: { 'System.Title': 'Seven' } }]),
    );
    const ctx = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        defaultProject: 'DemoProject',
      },
      {
        webApiFactory: mock.fn(() =>
          Promise.resolve(connectionWith({ getWorkItemsBatch: mockBatch })),
        ),
      },
    );

    const result = await tool.execute(ctx, { ids: [7, 8] });
    assert.deepStrictEqual(result.structuredContent, {
      items: [{ id: 7, fields: { 'System.Title': 'Seven' } }],
      count: 1,
      requestedCount: 2,
      missingIds: [8],
    });
    assert.strictEqual(mockBatch.mock.callCount(), 1);
  });
});
