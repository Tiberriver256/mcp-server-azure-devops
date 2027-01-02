import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { MAX_WIQL_TOP } from '../list-work-items/query-result.ts';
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
    assert.strictEqual(result.items[0]?.id, 55);
    assert.strictEqual(result.items[0]?.activityType, 'edited');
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
      total?: number | undefined;
      message?: string | undefined;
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

  void it('passes bounded wiqlTop = Math.min(20000, skip + top + 1) as the 4th argument to queryByWiql for assigned and created modes', async () => {
    for (const mode of ['assigned', 'created'] as const) {
      const queryByWiql = mock.fn(
        (
          _wiql: unknown,
          _teamContext?: unknown,
          _timePrecision?: boolean,
          _top?: number,
        ) => Promise.resolve({ workItems: [] }),
      );
      const getWorkItems = mock.fn(() => Promise.resolve([]));
      const connection = {
        getWorkItemTrackingApi: mock.fn(() =>
          Promise.resolve({ queryByWiql, getWorkItems }),
        ),
      } as unknown as WebApi;

      // Default pagination: skip=0, top=50 -> wiqlTop=51
      await listMyWorkItems(connection, { mode, projectId: 'Demo' });
      const defaultCall = queryByWiql.mock.calls[0];
      assert.ok(defaultCall);
      assert.strictEqual(defaultCall.arguments.length, 4);
      assert.strictEqual(defaultCall.arguments[2], undefined);
      assert.strictEqual(defaultCall.arguments[3], 51);

      // Custom pagination: skip=10, top=25 -> wiqlTop=36
      await listMyWorkItems(connection, {
        mode,
        projectId: 'Demo',
        skip: 10,
        top: 25,
      });
      const customCall = queryByWiql.mock.calls[1];
      assert.ok(customCall);
      assert.strictEqual(customCall.arguments.length, 4);
      assert.strictEqual(customCall.arguments[3], 36);
    }
  });

  void it('handles exact-fit pages with hasMore=false and exact totalCount, and lookahead-truncated pages with hasMore=true and omitted totalCount', async () => {
    const makeWorkItems = (ids: number[]) =>
      ids.map((id) => ({
        id,
        fields: {
          'System.Title': `Item ${id}`,
          'System.State': 'Active',
          'System.ChangedDate': '2026-12-12T00:00:00Z',
        },
      }));

    // Exact-fit: skip=2, top=3 -> wiqlTop=6, server returns 5 refs (exact fit)
    const exactRefs = [1, 2, 3, 4, 5].map((id) => ({ id }));
    const exactQueryByWiql = mock.fn(
      (
        _wiql: unknown,
        _teamContext?: unknown,
        _timePrecision?: boolean,
        _top?: number,
      ) => Promise.resolve({ workItems: exactRefs }),
    );
    const exactGetWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(makeWorkItems(ids)),
    );
    const exactConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: exactQueryByWiql,
          getWorkItems: exactGetWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const exactResult = await listMyWorkItems(exactConn, {
      mode: 'assigned',
      skip: 2,
      top: 3,
    });
    assert.strictEqual(exactQueryByWiql.mock.calls[0]?.arguments[3], 6);
    assert.strictEqual(exactResult.count, 3);
    assert.strictEqual(exactResult.totalCount, 5);
    assert.strictEqual(exactResult.hasMore, false);
    assert.deepStrictEqual(
      exactResult.items.map((item) => item.id),
      [3, 4, 5],
    );

    // Lookahead-truncated: skip=2, top=3 -> wiqlTop=6, server returns 6 refs (5 + 1 lookahead)
    const truncatedRefs = [1, 2, 3, 4, 5, 6].map((id) => ({ id }));
    const truncatedQueryByWiql = mock.fn(
      (
        _wiql: unknown,
        _teamContext?: unknown,
        _timePrecision?: boolean,
        _top?: number,
      ) => Promise.resolve({ workItems: truncatedRefs }),
    );
    const truncatedGetWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(makeWorkItems(ids)),
    );
    const truncatedConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: truncatedQueryByWiql,
          getWorkItems: truncatedGetWorkItems,
        }),
      ),
    } as unknown as WebApi;

    const truncatedResult = await listMyWorkItems(truncatedConn, {
      mode: 'created',
      skip: 2,
      top: 3,
    });
    assert.strictEqual(truncatedQueryByWiql.mock.calls[0]?.arguments[3], 6);
    assert.strictEqual(truncatedResult.count, 3);
    assert.strictEqual(truncatedResult.totalCount, undefined);
    assert.strictEqual('totalCount' in truncatedResult, false);
    assert.strictEqual(truncatedResult.hasMore, true);
    assert.deepStrictEqual(
      truncatedResult.items.map((item) => item.id),
      [3, 4, 5],
    );
  });

  void it('returns empty page with exact totalCount when skip exceeds returned refs', async () => {
    const queryByWiql = mock.fn(
      (
        _wiql: unknown,
        _teamContext?: unknown,
        _timePrecision?: boolean,
        _top?: number,
      ) => Promise.resolve({ workItems: [{ id: 1 }, { id: 2 }, { id: 3 }] }),
    );
    const getWorkItems = mock.fn(() => Promise.resolve([]));
    const connection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ queryByWiql, getWorkItems }),
      ),
    } as unknown as WebApi;

    const result = await listMyWorkItems(connection, {
      mode: 'assigned',
      skip: 10,
      top: 5,
    });
    assert.strictEqual(queryByWiql.mock.calls[0]?.arguments[3], 16);
    assert.deepStrictEqual(result, {
      mode: 'assigned',
      count: 0,
      totalCount: 3,
      hasMore: false,
      items: [],
    });
    assert.strictEqual(getWorkItems.mock.callCount(), 0);
  });

  void it('clamps wiqlTop to MAX_WIQL_TOP and sets hasMore=false with omitted totalCount when skip + page reaches MAX_WIQL_TOP', async () => {
    const allRefs = Array.from({ length: MAX_WIQL_TOP }, (_, idx) => ({
      id: idx + 1,
    }));
    const queryByWiqlCeiling = mock.fn(
      (
        _wiql: unknown,
        _teamContext?: unknown,
        _timePrecision?: boolean,
        _top?: number,
      ) => Promise.resolve({ workItems: allRefs }),
    );
    const getWorkItems = mock.fn((ids: number[]) =>
      Promise.resolve(
        ids.map((id) => ({
          id,
          fields: {
            'System.Title': `Item ${id}`,
            'System.State': 'Active',
            'System.ChangedDate': '2026-12-12T00:00:00Z',
          },
        })),
      ),
    );
    const ceilingConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ queryByWiql: queryByWiqlCeiling, getWorkItems }),
      ),
    } as unknown as WebApi;

    const ceilingResult = await listMyWorkItems(ceilingConn, {
      mode: 'assigned',
      skip: 19950,
      top: 50,
    });
    assert.strictEqual(
      queryByWiqlCeiling.mock.calls[0]?.arguments[3],
      MAX_WIQL_TOP,
    );
    assert.strictEqual(ceilingResult.count, 50);
    assert.strictEqual(ceilingResult.hasMore, false);
    assert.strictEqual(ceilingResult.totalCount, undefined);
    assert.strictEqual('totalCount' in ceilingResult, false);

    // Below ceiling: fewer than MAX_WIQL_TOP refs returned -> complete result
    const partialRefs = allRefs.slice(0, 19980);
    const queryByWiqlPartial = mock.fn(
      (
        _wiql: unknown,
        _teamContext?: unknown,
        _timePrecision?: boolean,
        _top?: number,
      ) => Promise.resolve({ workItems: partialRefs }),
    );
    const partialConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ queryByWiql: queryByWiqlPartial, getWorkItems }),
      ),
    } as unknown as WebApi;

    const partialResult = await listMyWorkItems(partialConn, {
      mode: 'created',
      skip: 19950,
      top: 50,
    });
    assert.strictEqual(
      queryByWiqlPartial.mock.calls[0]?.arguments[3],
      MAX_WIQL_TOP,
    );
    assert.strictEqual(partialResult.count, 30);
    assert.strictEqual(partialResult.hasMore, false);
    assert.strictEqual(partialResult.totalCount, 19980);
  });

  void it('rejects skip >= MAX_WIQL_TOP in assigned and created modes with AzureDevOpsValidationError without calling WIQL', async () => {
    const getWorkItemTrackingApi = mock.fn(() =>
      Promise.resolve({
        queryByWiql: mock.fn(() => Promise.resolve({ workItems: [] })),
        getRecentActivityData: mock.fn(() => Promise.resolve([])),
      }),
    );
    const connection = { getWorkItemTrackingApi } as unknown as WebApi;

    for (const mode of ['assigned', 'created'] as const) {
      for (const skip of [MAX_WIQL_TOP, MAX_WIQL_TOP + 5000]) {
        await assert.rejects(
          () => listMyWorkItems(connection, { mode, skip, top: 50 }),
          (err: unknown) =>
            err instanceof AzureDevOpsValidationError &&
            err.message.includes(String(MAX_WIQL_TOP)),
        );
      }
    }
    assert.strictEqual(getWorkItemTrackingApi.mock.callCount(), 0);

    // recent_activity mode is not subject to the WIQL offset ceiling
    const recentResult = await listMyWorkItems(connection, {
      mode: 'recent_activity',
      skip: MAX_WIQL_TOP,
      top: 50,
    });
    assert.strictEqual(recentResult.mode, 'recent_activity');
    assert.strictEqual(recentResult.totalCount, 0);
    assert.strictEqual(recentResult.hasMore, false);
    assert.strictEqual(getWorkItemTrackingApi.mock.callCount(), 1);
  });
});
