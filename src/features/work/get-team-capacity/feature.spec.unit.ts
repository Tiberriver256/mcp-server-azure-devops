import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import {
  ITERATION_ID,
  MEMBER_ID,
  makeWorkPlanningCtx,
} from '../../../shared/test/work-planning-session.ts';
import { getTeamCapacity } from './feature.ts';

void describe('getTeamCapacity', () => {
  void it('returns normalized members, activity totals, and days off', async () => {
    const getCapacitiesWithIdentityRefAndTotals = mock.fn(
      (..._args: unknown[]) =>
        Promise.resolve({
          teamMembers: [
            {
              teamMember: { id: MEMBER_ID, displayName: 'Bob' },
              activities: [{ name: 'Dev', capacityPerDay: 5 }],
            },
            {
              teamMember: { id: 'a', displayName: 'Ada' },
              activities: [{ name: 'Dev', capacityPerDay: 3 }],
            },
          ],
          totalCapacityPerDay: 8,
          totalDaysOff: 2,
        }),
    );
    const { webApi } = makeWorkPlanningCtx({
      workApi: { getCapacitiesWithIdentityRefAndTotals },
    });

    const result = await getTeamCapacity(webApi, {
      projectId: 'Demo',
      teamId: 'T',
      iterationId: ` ${ITERATION_ID} `,
    });

    assert.deepStrictEqual(
      getCapacitiesWithIdentityRefAndTotals.mock.calls[0]?.arguments,
      [{ project: 'Demo', team: 'T' }, ITERATION_ID],
    );
    assert.deepStrictEqual(
      result.teamMembers.map((m) => m.displayName),
      ['Ada', 'Bob'],
    );
    assert.deepStrictEqual(result.capacityByActivity, [
      { name: 'Dev', capacityPerDay: 8 },
    ]);
    assert.strictEqual(result.totalDaysOff, 2);
    assert.strictEqual(result.iterationId, ITERATION_ID);
  });

  void it('rejects non-UUID iterationIds before any network call', async () => {
    const { webApi } = makeWorkPlanningCtx();
    await assert.rejects(
      () =>
        getTeamCapacity(webApi, { projectId: 'Demo', iterationId: 'Sprint 1' }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(
      (
        webApi.getWorkApi as unknown as ReturnType<typeof mock.fn>
      ).mock.callCount(),
      0,
    );
  });

  void it('reports a missing iteration capacity', async () => {
    const { webApi } = makeWorkPlanningCtx({
      workApi: {
        getCapacitiesWithIdentityRefAndTotals: () => Promise.resolve(undefined),
      },
    });
    await assert.rejects(
      () =>
        getTeamCapacity(webApi, {
          projectId: 'Demo',
          iterationId: ITERATION_ID,
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });
});
