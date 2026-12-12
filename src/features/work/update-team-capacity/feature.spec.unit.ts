import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import {
  CALLER_ID,
  ITERATION_ID,
  MEMBER_ID,
  makeWorkPlanningCtx,
} from '../../../shared/test/work-planning-session.ts';
import { updateTeamCapacity } from './feature.ts';

const UPDATED = {
  teamMember: { id: MEMBER_ID, displayName: 'Bob' },
  activities: [{ name: 'Development', capacityPerDay: 5 }],
  daysOff: [
    {
      start: new Date('2026-12-24T00:00:00Z'),
      end: new Date('2026-12-25T00:00:00Z'),
    },
  ],
};

void describe('updateTeamCapacity', () => {
  void it('defaults to the authenticated caller and sends a validated patch', async () => {
    const updateCapacityWithIdentityRef = mock.fn((..._args: unknown[]) =>
      Promise.resolve(UPDATED),
    );
    const { ctx } = makeWorkPlanningCtx({
      workApi: { updateCapacityWithIdentityRef },
    });

    const result = await updateTeamCapacity(ctx, {
      projectId: 'Demo',
      teamId: 'T',
      iterationId: ITERATION_ID,
      activities: [{ name: 'Development', capacityPerDay: 5 }],
      daysOff: [{ start: '2026-12-24', end: '2026-12-25' }],
    });

    const args = updateCapacityWithIdentityRef.mock.calls[0]?.arguments ?? [];
    assert.deepStrictEqual(args[0], {
      activities: [{ name: 'Development', capacityPerDay: 5 }],
      daysOff: [
        {
          start: new Date('2026-12-24T00:00:00Z'),
          end: new Date('2026-12-25T00:00:00Z'),
        },
      ],
    });
    assert.deepStrictEqual(args.slice(1), [
      { project: 'Demo', team: 'T' },
      ITERATION_ID,
      CALLER_ID,
    ]);
    assert.strictEqual(result.teamMemberId, CALLER_ID);
    assert.strictEqual(result.capacity.totalCapacityPerDay, 5);
  });

  void it('uses a UUID teamMemberId directly without an identity lookup', async () => {
    const updateCapacityWithIdentityRef = mock.fn((..._args: unknown[]) =>
      Promise.resolve(UPDATED),
    );
    const { ctx, requestMock, webApi } = makeWorkPlanningCtx({
      workApi: { updateCapacityWithIdentityRef },
    });

    const result = await updateTeamCapacity(ctx, {
      projectId: 'Demo',
      iterationId: ITERATION_ID,
      teamMemberId: MEMBER_ID,
      daysOff: [],
    });

    assert.strictEqual(requestMock.mock.callCount(), 0);
    assert.strictEqual(
      (
        webApi.connect as unknown as ReturnType<typeof mock.fn>
      ).mock.callCount(),
      0,
    );
    assert.strictEqual(
      updateCapacityWithIdentityRef.mock.calls[0]?.arguments[3],
      MEMBER_ID,
    );
    assert.strictEqual(result.teamMemberId, MEMBER_ID);
  });

  void it('resolves an email teamMemberId through the identity service', async () => {
    const updateCapacityWithIdentityRef = mock.fn((..._args: unknown[]) =>
      Promise.resolve(UPDATED),
    );
    const { ctx, requestMock } = makeWorkPlanningCtx({
      workApi: { updateCapacityWithIdentityRef },
      identities: [
        {
          id: MEMBER_ID,
          providerDisplayName: 'Bob',
          properties: { Mail: { $value: 'bob@contoso.com' } },
        },
      ],
    });

    await updateTeamCapacity(ctx, {
      projectId: 'Demo',
      iterationId: ITERATION_ID,
      teamMemberId: 'bob@contoso.com',
      activities: [{ capacityPerDay: 4 }],
    });

    assert.strictEqual(requestMock.mock.callCount() > 0, true);
    assert.strictEqual(
      updateCapacityWithIdentityRef.mock.calls[0]?.arguments[3],
      MEMBER_ID,
    );
  });

  void it('rejects invalid input before any network call', async () => {
    const { ctx, getWebApi, requestMock } = makeWorkPlanningCtx();
    const base = { projectId: 'Demo', iterationId: ITERATION_ID };
    await assert.rejects(
      () =>
        updateTeamCapacity(ctx, {
          projectId: 'Demo',
          iterationId: '9',
          activities: [{ capacityPerDay: 1 }],
        }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () => updateTeamCapacity(ctx, base),
      /activities, daysOff, or both/,
    );
    await assert.rejects(
      () =>
        updateTeamCapacity(ctx, {
          ...base,
          activities: [{ capacityPerDay: 25 }],
        }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () =>
        updateTeamCapacity(ctx, {
          ...base,
          daysOff: [{ start: '2026-12-26', end: '2026-12-24' }],
        }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(getWebApi.mock.callCount(), 0);
    assert.strictEqual(requestMock.mock.callCount(), 0);
  });

  void it('reports an empty update result', async () => {
    const { ctx } = makeWorkPlanningCtx({
      workApi: {
        updateCapacityWithIdentityRef: () => Promise.resolve(undefined),
      },
    });
    await assert.rejects(
      () =>
        updateTeamCapacity(ctx, {
          projectId: 'Demo',
          iterationId: ITERATION_ID,
          daysOff: [],
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });
});
