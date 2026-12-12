import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AzureDevOpsError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import {
  ITERATION_ID,
  makeWorkPlanningCtx,
} from '../../../shared/test/work-planning-session.ts';
import { assignIteration } from './feature.ts';

void describe('assignIteration', () => {
  void it('posts the iteration id for the team and normalizes the result', async () => {
    const postTeamIteration = mock.fn((..._args: unknown[]) =>
      Promise.resolve({
        id: ITERATION_ID,
        name: 'Sprint 2',
        path: 'Demo\\Sprint 2',
        attributes: { timeFrame: 2 },
      }),
    );
    const { webApi } = makeWorkPlanningCtx({ workApi: { postTeamIteration } });

    const result = await assignIteration(webApi, {
      projectId: 'Demo',
      teamId: 'T',
      iterationId: ITERATION_ID,
    });

    assert.deepStrictEqual(postTeamIteration.mock.calls[0]?.arguments, [
      { id: ITERATION_ID },
      { project: 'Demo', team: 'T' },
    ]);
    assert.strictEqual(result.iteration?.name, 'Sprint 2');
    assert.strictEqual(result.iteration?.timeFrame, 'future');
    assert.strictEqual(result.iterationId, ITERATION_ID);
  });

  void it('tolerates an empty service reply', async () => {
    const { webApi } = makeWorkPlanningCtx({
      workApi: { postTeamIteration: () => Promise.resolve(undefined) },
    });
    const result = await assignIteration(webApi, {
      projectId: 'Demo',
      iterationId: ITERATION_ID,
    });
    assert.strictEqual(result.iteration, undefined);
  });

  void it('rejects non-UUID iterationIds and maps failures', async () => {
    const { webApi } = makeWorkPlanningCtx();
    await assert.rejects(
      () =>
        assignIteration(webApi, { projectId: 'Demo', iterationId: 'Sprint 2' }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(
      (
        webApi.getWorkApi as unknown as ReturnType<typeof mock.fn>
      ).mock.callCount(),
      0,
    );

    const boom = makeWorkPlanningCtx({
      workApi: { postTeamIteration: () => Promise.reject(new Error('boom')) },
    });
    await assert.rejects(
      () =>
        assignIteration(boom.webApi, {
          projectId: 'Demo',
          iterationId: ITERATION_ID,
        }),
      AzureDevOpsError,
    );
  });
});
