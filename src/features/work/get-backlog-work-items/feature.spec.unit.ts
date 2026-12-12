import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { makeWorkPlanningCtx } from '../../../shared/test/work-planning-session.ts';
import { getBacklogWorkItems } from './feature.ts';

const links = Array.from({ length: 5 }, (_, i) => ({ target: { id: i + 1 } }));

void describe('getBacklogWorkItems', () => {
  void it('defaults to top 50 and skip 0 and does not hydrate unless requested', async () => {
    const getBacklogLevelWorkItems = mock.fn((..._args: unknown[]) =>
      Promise.resolve({ workItems: links }),
    );
    const getWorkItems = mock.fn();
    const { webApi } = makeWorkPlanningCtx({
      workApi: { getBacklogLevelWorkItems },
      witApi: { getWorkItems },
    });

    const result = await getBacklogWorkItems(webApi, {
      projectId: 'Demo',
      teamId: 'Demo Team',
      backlogId: ' Microsoft.RequirementCategory ',
    });

    assert.deepStrictEqual(getBacklogLevelWorkItems.mock.calls[0]?.arguments, [
      { project: 'Demo', team: 'Demo Team' },
      'Microsoft.RequirementCategory',
    ]);
    assert.strictEqual(result.top, 50);
    assert.strictEqual(result.skip, 0);
    assert.deepStrictEqual(result.workItemIds, [1, 2, 3, 4, 5]);
    assert.strictEqual(result.workItems, undefined);
    assert.strictEqual(getWorkItems.mock.callCount(), 0);
  });

  void it('hydrates only the requested page with the requested fields', async () => {
    const getWorkItems = mock.fn((..._args: unknown[]) =>
      Promise.resolve([{ id: 3 }, { id: 4 }]),
    );
    const { webApi } = makeWorkPlanningCtx({
      workApi: {
        getBacklogLevelWorkItems: () => Promise.resolve({ workItems: links }),
      },
      witApi: { getWorkItems },
    });

    const result = await getBacklogWorkItems(webApi, {
      projectId: 'Demo',
      backlogId: 'b',
      top: 2,
      skip: 2,
      includeWorkItemDetails: true,
      fields: ['System.Title'],
    });

    assert.deepStrictEqual(getWorkItems.mock.calls[0]?.arguments[0], [3, 4]);
    assert.deepStrictEqual(getWorkItems.mock.calls[0]?.arguments[1], [
      'System.Title',
    ]);
    assert.deepStrictEqual(result.workItems, [{ id: 3 }, { id: 4 }]);
    assert.strictEqual(result.hasMore, true);
    assert.strictEqual(result.nextSkip, 4);
  });

  void it('returns an empty hydrated list for an empty page', async () => {
    const { webApi } = makeWorkPlanningCtx({
      workApi: { getBacklogLevelWorkItems: () => Promise.resolve({}) },
    });
    const result = await getBacklogWorkItems(webApi, {
      projectId: 'Demo',
      backlogId: 'b',
      includeWorkItemDetails: true,
    });
    assert.deepStrictEqual(result.workItems, []);
  });

  void it('rejects bad input before any network call', async () => {
    const { webApi, getWebApi } = makeWorkPlanningCtx();
    const getWorkApi = webApi.getWorkApi as unknown as ReturnType<
      typeof mock.fn
    >;
    await assert.rejects(
      () => getBacklogWorkItems(webApi, { projectId: 'Demo', backlogId: ' ' }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () =>
        getBacklogWorkItems(webApi, {
          projectId: 'Demo',
          backlogId: 'b',
          top: 201,
        }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () =>
        getBacklogWorkItems(webApi, {
          projectId: 'Demo',
          backlogId: 'b',
          skip: -1,
        }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(getWorkApi.mock.callCount(), 0);
    assert.strictEqual(getWebApi.mock.callCount(), 0);
  });

  void it('reports a missing backlog and maps 404 responses', async () => {
    const missing = makeWorkPlanningCtx({
      workApi: { getBacklogLevelWorkItems: () => Promise.resolve(undefined) },
    });
    await assert.rejects(
      () =>
        getBacklogWorkItems(missing.webApi, {
          projectId: 'Demo',
          backlogId: 'nope',
        }),
      AzureDevOpsResourceNotFoundError,
    );
    const notFound = makeWorkPlanningCtx({
      workApi: {
        getBacklogLevelWorkItems: () =>
          Promise.reject(Object.assign(new Error('x'), { statusCode: 404 })),
      },
    });
    await assert.rejects(
      () =>
        getBacklogWorkItems(notFound.webApi, {
          projectId: 'Demo',
          backlogId: 'nope',
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });
});
