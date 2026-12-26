import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { listMyWorkItems } from './feature.ts';

void describe('listMyWorkItems handler unit tests', () => {
  void it('queries assigned items via WIQL, hydrates details, and sorts deterministically', async () => {
    const queryByWiql = mock.fn(() =>
      Promise.resolve({ workItems: [{ id: 10 }, { id: 20 }] }),
    );
    const getWorkItems = mock.fn(() =>
      Promise.resolve([
        {
          id: 10,
          fields: {
            'System.Title': 'Older item',
            'System.State': 'Active',
            'System.ChangedDate': '2026-12-10T00:00:00Z',
          },
        },
        {
          id: 20,
          fields: {
            'System.Title': 'Newer item',
            'System.State': 'New',
            'System.ChangedDate': '2026-12-12T00:00:00Z',
          },
        },
      ]),
    );
    const reportProgress = mock.fn(async () => {});

    const connection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ queryByWiql, getWorkItems }),
      ),
    } as unknown as WebApi;

    const result = await listMyWorkItems(
      connection,
      { projectId: 'Demo', mode: 'assigned', top: 50, skip: 0 },
      { reportProgress },
    );

    assert.strictEqual(result.mode, 'assigned');
    assert.strictEqual(result.projectId, 'Demo');
    assert.strictEqual(result.count, 2);
    assert.strictEqual(result.totalCount, 2);
    assert.strictEqual(result.hasMore, false);
    assert.deepStrictEqual(
      result.items.map((item) => item.id),
      [20, 10],
    );
    assert.strictEqual(reportProgress.mock.callCount(), 1);
  });

  void it('returns empty result without calling getWorkItems when WIQL returns no refs', async () => {
    const getWorkItems = mock.fn(() => Promise.resolve([]));
    const connection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: mock.fn(() => Promise.resolve({ workItems: [] })),
          getWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const result = await listMyWorkItems(connection, { mode: 'created' });
    assert.deepStrictEqual(result, {
      mode: 'created',
      count: 0,
      totalCount: 0,
      hasMore: false,
      items: [],
    });
    assert.strictEqual(getWorkItems.mock.callCount(), 0);
  });

  void it('supports recent_activity mode via getRecentActivityData', async () => {
    const getRecentActivityData = mock.fn(() =>
      Promise.resolve([
        {
          id: 55,
          title: 'Recent edit',
          state: 'Active',
          workItemType: 'Task',
          teamProject: 'Demo',
          activityType: 1,
          activityDate: new Date('2026-12-12T08:00:00Z'),
        },
      ]),
    );
    const connection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ getRecentActivityData }),
      ),
    } as unknown as WebApi;

    const result = await listMyWorkItems(connection, {
      mode: 'recent_activity',
      projectId: 'Demo',
      activityTypes: ['edited'],
    });
    assert.strictEqual(result.mode, 'recent_activity');
    assert.strictEqual(result.count, 1);
    assert.strictEqual(result.items[0].id, 55);
    assert.strictEqual(result.items[0].activityType, 'edited');
  });

  void it('maps authentication, not-found, and generic errors to AzureDevOpsError subclasses', async () => {
    const authConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.reject(new Error('Unauthorized token')),
      ),
    } as unknown as WebApi;
    await assert.rejects(
      () => listMyWorkItems(authConn),
      AzureDevOpsAuthenticationError,
    );

    const notFoundConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.reject(new Error('Project does not exist')),
      ),
    } as unknown as WebApi;
    await assert.rejects(
      () => listMyWorkItems(notFoundConn),
      AzureDevOpsResourceNotFoundError,
    );

    const genericConn = {
      getWorkItemTrackingApi: mock.fn(() => Promise.reject(new Error('boom'))),
    } as unknown as WebApi;
    await assert.rejects(() => listMyWorkItems(genericConn), AzureDevOpsError);
  });

  void it('hydrates work items via fetchWorkItemBatches, filtering null/undefined items and honoring AbortSignal', async () => {
    const queryByWiql = mock.fn(() =>
      Promise.resolve({ workItems: [{ id: 1 }, { id: 2 }, { id: 3 }] }),
    );
    const getWorkItems = mock.fn(() =>
      Promise.resolve([
        {
          id: 1,
          fields: {
            'System.Title': 'First',
            'System.State': 'Active',
            'System.ChangedDate': '2026-12-10T00:00:00Z',
          },
        },
        null,
        undefined,
        {
          id: 3,
          fields: {
            'System.Title': 'Third',
            'System.State': 'New',
            'System.ChangedDate': '2026-12-11T00:00:00Z',
          },
        },
      ]),
    );
    const progressCalls: Array<{
      progress: number;
      total?: number;
      message?: string;
    }> = [];

    const connection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ queryByWiql, getWorkItems }),
      ),
    } as unknown as WebApi;

    const result = await listMyWorkItems(
      connection,
      { projectId: 'Demo', mode: 'assigned', top: 200 },
      {
        reportProgress: (progress, total, message) => {
          progressCalls.push({ progress, total, message });
          return Promise.resolve();
        },
      },
    );

    assert.strictEqual(getWorkItems.mock.callCount(), 1);
    assert.deepStrictEqual(
      result.items.map((item) => item.id),
      [3, 1],
    );
    assert.deepStrictEqual(progressCalls, [
      { progress: 1, total: 1, message: 'Fetched work item batch 1 of 1' },
    ]);

    const controller = new AbortController();
    const abortingConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql,
          getWorkItems: mock.fn(() => {
            controller.abort(new Error('cancelled during hydration'));
            return Promise.resolve([]);
          }),
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        listMyWorkItems(
          abortingConn,
          { projectId: 'Demo', mode: 'assigned', top: 50 },
          { signal: controller.signal },
        ),
      (err: unknown) =>
        err instanceof AzureDevOpsError && /cancelled/i.test(err.message),
    );
  });
});
