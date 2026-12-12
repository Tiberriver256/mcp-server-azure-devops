import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { AzureDevOpsValidationError } from '../../../shared/errors/index.ts';
import {
  ITERATION_ID,
  makeWorkPlanningCtx,
} from '../../../shared/test/work-planning-session.ts';
import { reorderBacklogWorkItems } from './feature.ts';

void describe('reorderBacklogWorkItems', () => {
  void it('reorders the team backlog when iterationId is omitted', async () => {
    const reorderBacklogWorkItemsApi = mock.fn((..._args: unknown[]) =>
      Promise.resolve([
        { id: 3, order: 10 },
        { id: 4, order: 11 },
      ]),
    );
    const reorderIterationWorkItems = mock.fn();
    const { webApi } = makeWorkPlanningCtx({
      workApi: {
        reorderBacklogWorkItems: reorderBacklogWorkItemsApi,
        reorderIterationWorkItems,
      },
    });

    const result = await reorderBacklogWorkItems(webApi, {
      projectId: 'Demo',
      teamId: 'T',
      ids: [3, 4],
      previousId: 9,
    });

    assert.deepStrictEqual(
      reorderBacklogWorkItemsApi.mock.calls[0]?.arguments,
      [
        {
          ids: [3, 4],
          previousId: 9,
          nextId: undefined,
          iterationPath: undefined,
        },
        { project: 'Demo', team: 'T' },
      ],
    );
    assert.strictEqual(reorderIterationWorkItems.mock.callCount(), 0);
    assert.strictEqual(result.scope, 'backlog');
    assert.strictEqual(result.iterationId, undefined);
    assert.strictEqual(result.count, 2);
  });

  void it('reorders the sprint backlog when iterationId is supplied', async () => {
    const reorderIterationWorkItems = mock.fn((..._args: unknown[]) =>
      Promise.resolve([{ id: 3, order: 1 }]),
    );
    const reorderBacklogApi = mock.fn();
    const { webApi } = makeWorkPlanningCtx({
      workApi: {
        reorderBacklogWorkItems: reorderBacklogApi,
        reorderIterationWorkItems,
      },
    });

    const result = await reorderBacklogWorkItems(webApi, {
      projectId: 'Demo',
      ids: [3],
      iterationPath: 'Demo\\Sprint 2',
      iterationId: ITERATION_ID,
    });

    assert.deepStrictEqual(reorderIterationWorkItems.mock.calls[0]?.arguments, [
      {
        ids: [3],
        previousId: undefined,
        nextId: undefined,
        iterationPath: 'Demo\\Sprint 2',
      },
      { project: 'Demo', team: undefined },
      ITERATION_ID,
    ]);
    assert.strictEqual(reorderBacklogApi.mock.callCount(), 0);
    assert.strictEqual(result.scope, 'iteration');
    assert.strictEqual(result.iterationId, ITERATION_ID);
  });

  void it('rejects invalid requests before any network call', async () => {
    const { webApi } = makeWorkPlanningCtx();
    const getWorkApi = webApi.getWorkApi as unknown as ReturnType<
      typeof mock.fn
    >;
    await assert.rejects(
      () =>
        reorderBacklogWorkItems(webApi, {
          projectId: 'Demo',
          ids: [1, 1],
          previousId: 0,
        }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () => reorderBacklogWorkItems(webApi, { projectId: 'Demo', ids: [1] }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () =>
        reorderBacklogWorkItems(webApi, {
          projectId: 'Demo',
          ids: [1],
          previousId: 0,
          iterationId: '5',
        }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(getWorkApi.mock.callCount(), 0);
  });

  void it('maps service failures', async () => {
    const { webApi } = makeWorkPlanningCtx({
      workApi: {
        reorderBacklogWorkItems: () =>
          Promise.reject(
            Object.assign(new Error('bad ids'), { statusCode: 400 }),
          ),
      },
    });
    await assert.rejects(
      () =>
        reorderBacklogWorkItems(webApi, {
          projectId: 'Demo',
          ids: [1],
          previousId: 0,
        }),
      AzureDevOpsValidationError,
    );
  });
});
