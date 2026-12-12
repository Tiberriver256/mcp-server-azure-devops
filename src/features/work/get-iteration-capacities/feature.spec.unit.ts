import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import {
  ITERATION_ID,
  makeWorkPlanningCtx,
} from '../../../shared/test/work-planning-session.ts';
import { getIterationCapacities } from './feature.ts';

void describe('getIterationCapacities', () => {
  void it('passes projectId and iterationId and returns sorted team totals', async () => {
    const getTotalIterationCapacities = mock.fn((..._args: unknown[]) =>
      Promise.resolve({
        teams: [
          { teamId: 'b', teamCapacityPerDay: 4, teamTotalDaysOff: 1 },
          { teamId: 'a', teamCapacityPerDay: 6, teamTotalDaysOff: 0 },
        ],
        totalIterationCapacityPerDay: 10,
        totalIterationDaysOff: 1,
      }),
    );
    const { webApi } = makeWorkPlanningCtx({
      workApi: { getTotalIterationCapacities },
    });

    const result = await getIterationCapacities(webApi, {
      projectId: 'Demo',
      iterationId: ITERATION_ID,
    });

    assert.deepStrictEqual(
      getTotalIterationCapacities.mock.calls[0]?.arguments,
      ['Demo', ITERATION_ID],
    );
    assert.deepStrictEqual(
      result.teams.map((t) => t.teamId),
      ['a', 'b'],
    );
    assert.strictEqual(result.totalIterationCapacityPerDay, 10);
  });

  void it('validates the iteration UUID, reports missing data, and maps failures', async () => {
    const { webApi } = makeWorkPlanningCtx();
    await assert.rejects(
      () =>
        getIterationCapacities(webApi, { projectId: 'Demo', iterationId: '7' }),
      AzureDevOpsValidationError,
    );

    const empty = makeWorkPlanningCtx({
      workApi: {
        getTotalIterationCapacities: () => Promise.resolve(undefined),
      },
    });
    await assert.rejects(
      () =>
        getIterationCapacities(empty.webApi, {
          projectId: 'Demo',
          iterationId: ITERATION_ID,
        }),
      AzureDevOpsResourceNotFoundError,
    );

    const boom = makeWorkPlanningCtx({
      workApi: {
        getTotalIterationCapacities: () => Promise.reject(new Error('boom')),
      },
    });
    await assert.rejects(
      () =>
        getIterationCapacities(boom.webApi, {
          projectId: 'Demo',
          iterationId: ITERATION_ID,
        }),
      AzureDevOpsError,
    );
  });
});
