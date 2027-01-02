import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { listWorkItems } from './feature.ts';
import {
  AzureDevOpsError,
  AzureDevOpsAuthenticationError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';

void describe('listWorkItems unit', () => {
  void test('returns empty array without calling getWorkItems when WIQL matches nothing', async () => {
    const getWorkItems = mock.fn();
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: mock.fn(() => Promise.resolve({ workItems: [] })),
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const result = await listWorkItems(mockConnection, {
      projectId: 'test-project',
    });

    assert.deepStrictEqual(result, []);
    assert.strictEqual(getWorkItems.mock.callCount(), 0);
  });

  void test('applies skip and top pagination to the IDs requested from getWorkItems', async () => {
    const mockWorkItemRefs = [
      { id: 1 },
      { id: 2 },
      { id: 3 },
      { id: 4 },
      { id: 5 },
    ];
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(
        ids.map((id) => ({ id, fields: { 'System.Title': `Item ${id}` } })),
      ),
    );

    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: mock.fn(() =>
            Promise.resolve({ workItems: mockWorkItemRefs }),
          ),
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const result = await listWorkItems(mockConnection, {
      projectId: 'test-project',
      skip: 2,
      top: 2,
    });

    assert.strictEqual(getWorkItems.mock.callCount(), 1);
    assert.deepStrictEqual(getWorkItems.mock.calls[0]?.arguments[0], [3, 4]);
    assert.deepStrictEqual(result, [
      { id: 3, fields: { 'System.Title': 'Item 3' } },
      { id: 4, fields: { 'System.Title': 'Item 4' } },
    ]);
  });

  void test('chunks getWorkItems requests into batches of at most 200 IDs', async () => {
    const mockWorkItemRefs = Array.from({ length: 450 }, (_, i) => ({
      id: i + 1,
    }));
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(
        ids.map((id) => ({ id, fields: { 'System.Title': `Item ${id}` } })),
      ),
    );

    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: mock.fn(() =>
            Promise.resolve({ workItems: mockWorkItemRefs }),
          ),
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const result = await listWorkItems(mockConnection, {
      projectId: 'test-project',
      top: 450,
    });

    assert.strictEqual(getWorkItems.mock.callCount(), 3);
    assert.strictEqual(getWorkItems.mock.calls[0]?.arguments[0].length, 200);
    assert.strictEqual(getWorkItems.mock.calls[1]?.arguments[0].length, 200);
    assert.strictEqual(getWorkItems.mock.calls[2]?.arguments[0].length, 50);
    assert.strictEqual(result.length, 450);
    assert.strictEqual(result[0]?.id, 1);
    assert.strictEqual(result[449]?.id, 450);
  });

  void test('returns the work items of a link query from workItemRelations', async () => {
    // Tree and one-hop queries return workItemRelations, not workItems
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(ids.map((id) => ({ id, fields: {} }))),
    );
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryById: mock.fn(() =>
            Promise.resolve({
              queryResultType: 2,
              workItemRelations: [
                { target: { id: 10 } },
                {
                  rel: 'System.LinkTypes.Hierarchy-Forward',
                  source: { id: 10 },
                  target: { id: 11 },
                },
                {
                  rel: 'System.LinkTypes.Related',
                  source: { id: 12 },
                  target: { id: 11 },
                },
                { target: { id: 12 } },
              ],
            }),
          ),
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const result = await listWorkItems(mockConnection, {
      projectId: 'test-project',
      queryId: '00000000-0000-0000-0000-000000000001',
    });

    assert.strictEqual(getWorkItems.mock.callCount(), 1);
    assert.deepStrictEqual(
      getWorkItems.mock.calls[0]?.arguments[0],
      [10, 11, 12],
    );
    assert.deepStrictEqual(
      result.map((wi) => wi.id),
      [10, 11, 12],
    );
  });

  void test('merges and deduplicates requested fields with default fields', async () => {
    const getWorkItems = mock.fn((..._args: unknown[]) =>
      Promise.resolve([{ id: 1, fields: { 'System.Title': 'Item 1' } }]),
    );
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: mock.fn(() =>
            Promise.resolve({ workItems: [{ id: 1 }] }),
          ),
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      fields: ['System.Title', 'Microsoft.VSTS.Scheduling.StoryPoints'],
    });

    assert.strictEqual(getWorkItems.mock.callCount(), 1);
    assert.deepStrictEqual(getWorkItems.mock.calls[0]?.arguments[1], [
      'System.Id',
      'System.Title',
      'System.State',
      'System.AssignedTo',
      'Microsoft.VSTS.Scheduling.StoryPoints',
    ]);
  });

  void test('maps authentication, not-found, and generic errors to typed AzureDevOpsError subclasses', async () => {
    const makeFailingConn = (message: string) =>
      ({
        getWorkItemTrackingApi: mock.fn(() =>
          Promise.resolve({
            queryByWiql: mock.fn(() => Promise.reject(new Error(message))),
          }),
        ),
      }) as unknown as WebApi;

    await assert.rejects(
      () =>
        listWorkItems(
          makeFailingConn('Authentication failed: Invalid credentials'),
          {
            projectId: 'p',
          },
        ),
      AzureDevOpsAuthenticationError,
    );

    await assert.rejects(
      () =>
        listWorkItems(makeFailingConn('Project does not exist'), {
          projectId: 'p',
        }),
      AzureDevOpsResourceNotFoundError,
    );

    await assert.rejects(
      () =>
        listWorkItems(makeFailingConn('Unexpected error'), { projectId: 'p' }),
      AzureDevOpsError,
    );
  });

  void test('fetches multi-batch work items concurrently up to 5 in flight, preserves order, reports monotonic progress, and skips null/undefined items', async () => {
    const totalItems = 1400; // 7 batches of 200
    const mockWorkItemRefs = Array.from({ length: totalItems }, (_, i) => ({
      id: i + 1,
    }));
    let inFlight = 0;
    let maxInFlight = 0;
    const progressCalls: Array<{
      progress: number;
      total?: number | undefined;
      message?: string | undefined;
    }> = [];

    const getWorkItems = mock.fn(async (ids: number[]) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const firstId = ids[0];
      assert.ok(firstId !== undefined);
      const batchIndex = Math.floor((firstId - 1) / 200);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, (7 - batchIndex) * 5);
      });
      inFlight -= 1;
      // Inject null and undefined into batch 0 to verify filtering.
      if (batchIndex === 0) {
        return [
          { id: ids[0], fields: { 'System.Title': `Item ${ids[0]}` } },
          null,
          undefined,
          ...ids
            .slice(1)
            .map((id) => ({ id, fields: { 'System.Title': `Item ${id}` } })),
        ];
      }
      return ids.map((id) => ({
        id,
        fields: { 'System.Title': `Item ${id}` },
      }));
    });

    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: mock.fn(() =>
            Promise.resolve({ workItems: mockWorkItemRefs }),
          ),
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const result = await listWorkItems(
      mockConnection,
      { projectId: 'test-project', top: totalItems },
      {
        reportProgress: (progress, total, message) => {
          progressCalls.push({ progress, total, message });
          return Promise.resolve();
        },
      },
    );

    assert.strictEqual(getWorkItems.mock.callCount(), 7);
    assert.ok(
      maxInFlight > 1,
      `Expected concurrent batch fetches, but maxInFlight was ${maxInFlight}`,
    );
    assert.strictEqual(maxInFlight, 5);
    assert.strictEqual(result.length, totalItems);
    assert.deepStrictEqual(
      result.map((wi) => wi.id),
      mockWorkItemRefs.map((ref) => ref.id),
    );
    assert.deepStrictEqual(
      progressCalls.map((call) => [call.progress, call.total]),
      [
        [1, 7],
        [2, 7],
        [3, 7],
        [4, 7],
        [5, 7],
        [6, 7],
        [7, 7],
      ],
    );
  });

  void test('passes bounded $top = skip + (top ?? 200) to queryByWiql for default and flat custom WIQL, capped at 20000', async () => {
    const queryByWiql = mock.fn((..._args: unknown[]) =>
      Promise.resolve({ workItems: [{ id: 1 }] }),
    );
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(ids.map((id) => ({ id, fields: {} }))),
    );
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql,
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    // Default WIQL with default top (200) and default skip (0)
    await listWorkItems(mockConnection, { projectId: 'test-project' });
    assert.strictEqual(queryByWiql.mock.calls[0]?.arguments[3], 200);

    // Custom flat WIQL with skip and top
    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      wiql: "SELECT [System.Id] FROM WorkItems WHERE [System.State] = 'Active'",
      skip: 15,
      top: 25,
    });
    assert.strictEqual(queryByWiql.mock.calls[1]?.arguments[3], 40);

    // Clamped at 20000 when skip + top exceeds 20000
    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      skip: 19950,
      top: 200,
    });
    assert.strictEqual(queryByWiql.mock.calls[2]?.arguments[3], 20000);
  });

  void test('omits $top for custom WIQL queries targeting WorkItemLinks (case-insensitive)', async () => {
    const queryByWiql = mock.fn((..._args: unknown[]) =>
      Promise.resolve({
        queryResultType: 2,
        workItemRelations: [{ target: { id: 10 } }, { target: { id: 11 } }],
      }),
    );
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(ids.map((id) => ({ id, fields: {} }))),
    );
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql,
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      wiql: 'select [System.Id]\nfrom   workitemlinks\nmode (MustContain)',
      skip: 0,
      top: 10,
    });

    assert.strictEqual(queryByWiql.mock.callCount(), 1);
    assert.strictEqual(queryByWiql.mock.calls[0]?.arguments.length, 2);
    assert.strictEqual(queryByWiql.mock.calls[0]?.arguments[3], undefined);
  });

  void test('returns empty array immediately without calling Azure DevOps when top is 0 or negative', async () => {
    const getWorkItemTrackingApi = mock.fn(() =>
      Promise.resolve({
        queryByWiql: mock.fn(),
        queryById: mock.fn(),
        getWorkItems: mock.fn(),
      }),
    );
    const mockConnection = {
      getWorkItemTrackingApi,
    } as unknown as WebApi;

    assert.deepStrictEqual(
      await listWorkItems(mockConnection, { projectId: 'p', top: 0 }),
      [],
    );
    assert.deepStrictEqual(
      await listWorkItems(mockConnection, { projectId: 'p', top: -5 }),
      [],
    );
    assert.deepStrictEqual(
      await listWorkItems(mockConnection, {
        projectId: 'p',
        queryId: '00000000-0000-0000-0000-000000000001',
        top: 0,
      }),
      [],
    );
    assert.strictEqual(getWorkItemTrackingApi.mock.callCount(), 0);
  });

  void test('omits $top when skip is negative or non-finite to preserve Array.prototype.slice behavior', async () => {
    const queryByWiql = mock.fn((..._args: unknown[]) =>
      Promise.resolve({
        workItems: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
      }),
    );
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(ids.map((id) => ({ id, fields: {} }))),
    );
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql,
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const negativeSkipResult = await listWorkItems(mockConnection, {
      projectId: 'test-project',
      skip: -2,
      top: 2,
    });
    assert.strictEqual(queryByWiql.mock.calls[0]?.arguments.length, 2);
    assert.deepStrictEqual(
      negativeSkipResult.map((wi) => wi.id),
      [3, 4],
    );

    const nanSkipResult = await listWorkItems(mockConnection, {
      projectId: 'test-project',
      skip: Number.NaN,
      top: 2,
    });
    assert.strictEqual(queryByWiql.mock.calls[1]?.arguments.length, 2);
    assert.deepStrictEqual(
      nanSkipResult.map((wi) => wi.id),
      [1, 2],
    );
  });

  void test('queryById retries once without $top when workItemRelations hits $top cap and deduplicates below skip + top', async () => {
    const allRelations = [
      { target: { id: 10 } },
      {
        rel: 'System.LinkTypes.Related',
        source: { id: 1 },
        target: { id: 10 },
      },
      {
        rel: 'System.LinkTypes.Related',
        source: { id: 2 },
        target: { id: 10 },
      },
      { target: { id: 20 } },
      { target: { id: 30 } },
    ];
    const queryById = mock.fn(
      (_id: string, _ctx: unknown, _tp?: boolean, top?: number) =>
        Promise.resolve({
          queryResultType: 2,
          workItemRelations:
            top !== undefined ? allRelations.slice(0, top) : allRelations,
        }),
    );
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(ids.map((id) => ({ id, fields: {} }))),
    );
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryById,
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const result = await listWorkItems(mockConnection, {
      projectId: 'test-project',
      queryId: '00000000-0000-0000-0000-000000000001',
      skip: 1,
      top: 2,
    });

    assert.strictEqual(queryById.mock.callCount(), 2);
    assert.strictEqual(queryById.mock.calls[0]?.arguments[3], 3);
    assert.strictEqual(queryById.mock.calls[1]?.arguments.length, 2);
    assert.strictEqual(queryById.mock.calls[1]?.arguments[3], undefined);
    assert.deepStrictEqual(
      result.map((wi) => wi.id),
      [20, 30],
    );
  });

  void test('queryById does not retry when workItemRelations has enough unique targets or stays below $top cap', async () => {
    const queryById = mock.fn(
      (_id: string, _ctx: unknown, _tp?: boolean, top?: number) => {
        const all = [
          { target: { id: 10 } },
          { target: { id: 20 } },
          { target: { id: 30 } },
        ];
        return Promise.resolve({
          queryResultType: 2,
          workItemRelations: top !== undefined ? all.slice(0, top) : all,
        });
      },
    );
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(ids.map((id) => ({ id, fields: {} }))),
    );
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryById,
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const result = await listWorkItems(mockConnection, {
      projectId: 'test-project',
      queryId: '00000000-0000-0000-0000-000000000001',
      top: 2,
    });

    assert.strictEqual(queryById.mock.callCount(), 1);
    assert.strictEqual(queryById.mock.calls[0]?.arguments[3], 2);
    assert.deepStrictEqual(
      result.map((wi) => wi.id),
      [10, 20],
    );
  });

  void test('respects queryType hint on queryById (sends $top for flat, omits $top for tree/oneHop)', async () => {
    const queryById = mock.fn((..._args: unknown[]) =>
      Promise.resolve({
        queryResultType: 2,
        workItemRelations: [{ target: { id: 10 } }, { target: { id: 10 } }],
      }),
    );
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(ids.map((id) => ({ id, fields: {} }))),
    );
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryById,
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      queryId: '00000000-0000-0000-0000-000000000001',
      top: 2,
      queryType: 'flat',
    });
    assert.strictEqual(queryById.mock.callCount(), 1);
    assert.strictEqual(queryById.mock.calls[0]?.arguments[3], 2);

    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      queryId: '00000000-0000-0000-0000-000000000002',
      top: 2,
      queryType: 'tree',
    });
    assert.strictEqual(queryById.mock.callCount(), 2);
    assert.strictEqual(queryById.mock.calls[1]?.arguments.length, 2);

    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      queryId: '00000000-0000-0000-0000-000000000003',
      top: 2,
      queryType: 'oneHop',
    });
    assert.strictEqual(queryById.mock.callCount(), 3);
    assert.strictEqual(queryById.mock.calls[2]?.arguments.length, 2);
  });

  void test('checks abort signal before executing fallback queryById call', async () => {
    const controller = new AbortController();
    const queryById = mock.fn((..._args: unknown[]) => {
      controller.abort(new Error('cancelled before fallback'));
      return Promise.resolve({
        queryResultType: 2,
        workItemRelations: [{ target: { id: 10 } }, { target: { id: 10 } }],
      });
    });
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryById,
          getWorkItems: mock.fn(),
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        listWorkItems(
          mockConnection,
          {
            projectId: 'test-project',
            queryId: '00000000-0000-0000-0000-000000000001',
            top: 2,
          },
          { signal: controller.signal },
        ),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.match(err.message, /cancelled/i);
        return true;
      },
    );
    assert.strictEqual(queryById.mock.callCount(), 1);
  });
});
