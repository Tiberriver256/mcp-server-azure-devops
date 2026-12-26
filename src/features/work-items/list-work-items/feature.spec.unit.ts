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

  void test('passes server-side top = skip + top to queryByWiql for flat queries and omits it for link queries or oversized limits', async () => {
    const queryByWiql = mock.fn((..._args: unknown[]) =>
      Promise.resolve({ workItems: [] }),
    );
    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql,
          getWorkItems: mock.fn(() => Promise.resolve([])),
        }),
      ),
    } as unknown as WebApi;

    // Default flat WIQL with skip + top -> passes 75
    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      skip: 25,
      top: 50,
    });
    assert.strictEqual(queryByWiql.mock.calls[0]?.arguments[3], 75);

    // Default flat WIQL with omitted top -> defaults to 200
    await listWorkItems(mockConnection, {
      projectId: 'test-project',
    });
    assert.strictEqual(queryByWiql.mock.calls[1]?.arguments[3], 200);

    // Custom flat WIQL with top: 600 -> passes 600
    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      wiql: 'SELECT [System.Id] FROM WorkItems ORDER BY [System.Id]',
      top: 600,
    });
    assert.strictEqual(queryByWiql.mock.calls[2]?.arguments[3], 600);

    // Link query (FROM WorkItemLinks) -> omits server-side top
    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      wiql: 'SELECT [System.Id] FROM WorkItemLinks MODE (MustContain)',
      skip: 10,
      top: 50,
    });
    assert.strictEqual(queryByWiql.mock.calls[3]?.arguments.length, 2);
    assert.strictEqual(queryByWiql.mock.calls[3]?.arguments[3], undefined);

    // Exceeds Azure DevOps 20,000 WIQL top cap -> omits server-side top
    await listWorkItems(mockConnection, {
      projectId: 'test-project',
      skip: 15000,
      top: 6000,
    });
    assert.strictEqual(queryByWiql.mock.calls[4]?.arguments.length, 2);
    assert.strictEqual(queryByWiql.mock.calls[4]?.arguments[3], undefined);
  });

  void test('hydrates multi-batch listWorkItems concurrently while preserving query order and monotonic progress', async () => {
    const refs = Array.from({ length: 600 }, (_, i) => ({ id: i + 1 }));
    let inFlight = 0;
    let maxInFlight = 0;
    const progressSteps: number[] = [];

    const getWorkItems = mock.fn(async (ids: number[]) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Resolve later batches faster to prove ordering is preserved
      const delayMs = ids[0] === 1 ? 35 : ids[0] === 201 ? 20 : 5;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
      });
      inFlight -= 1;
      return ids.map((id) => ({
        id,
        fields: { 'System.Title': `Item ${id}` },
      }));
    });

    const mockConnection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: mock.fn(() => Promise.resolve({ workItems: refs })),
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const result = await listWorkItems(
      mockConnection,
      { projectId: 'test-project', top: 600 },
      {
        reportProgress: async (progress) => {
          progressSteps.push(progress);
        },
      },
    );

    assert.ok(
      maxInFlight > 1,
      `Expected concurrent batch fetches, got maxInFlight=${maxInFlight}`,
    );
    assert.strictEqual(result.length, 600);
    assert.strictEqual(result[0].id, 1);
    assert.strictEqual(result[200].id, 201);
    assert.strictEqual(result[599].id, 600);
    assert.deepStrictEqual(progressSteps, [1, 2, 3]);
  });
});
