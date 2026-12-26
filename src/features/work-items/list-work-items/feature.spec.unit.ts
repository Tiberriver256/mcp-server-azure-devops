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
    assert.strictEqual(result[0].id, 1);
    assert.strictEqual(result[449].id, 450);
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
      total?: number;
      message?: string;
    }> = [];

    const getWorkItems = mock.fn(async (ids: number[]) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const batchIndex = Math.floor((ids[0] - 1) / 200);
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
});
