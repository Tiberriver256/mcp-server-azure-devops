import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import {
  CALLER_ID,
  ITERATION_ID,
  makeWorkPlanningCtx,
} from '../../../shared/test/work-planning-session.ts';
import { getMyCapacity } from './feature.ts';

const CAPACITY = {
  teamMember: { id: CALLER_ID, displayName: 'Ada Lovelace' },
  activities: [{ name: 'Development', capacityPerDay: 6 }],
  daysOff: [],
};

void describe('getMyCapacity', () => {
  void it('uses the supplied iterationId and the caller identity', async () => {
    const getCapacityWithIdentityRef = mock.fn((..._args: unknown[]) =>
      Promise.resolve(CAPACITY),
    );
    const getTeamIterations = mock.fn();
    const { ctx } = makeWorkPlanningCtx({
      workApi: { getCapacityWithIdentityRef, getTeamIterations },
    });

    const result = await getMyCapacity(ctx, {
      projectId: 'Demo',
      teamId: 'T',
      iterationId: ITERATION_ID,
    });

    assert.deepStrictEqual(
      getCapacityWithIdentityRef.mock.calls[0]?.arguments,
      [{ project: 'Demo', team: 'T' }, ITERATION_ID, CALLER_ID],
    );
    assert.strictEqual(getTeamIterations.mock.callCount(), 0);
    assert.strictEqual(result.iterationSource, 'argument');
    assert.strictEqual(result.iteration, undefined);
    assert.strictEqual(result.userId, CALLER_ID);
    assert.strictEqual(result.capacity.totalCapacityPerDay, 6);
  });

  void it('auto-resolves the current iteration when iterationId is omitted', async () => {
    const getTeamIterations = mock.fn((..._args: unknown[]) =>
      Promise.resolve([
        { id: ITERATION_ID, name: 'Sprint 2', attributes: { timeFrame: 1 } },
      ]),
    );
    const getCapacityWithIdentityRef = mock.fn((..._args: unknown[]) =>
      Promise.resolve(CAPACITY),
    );
    const { ctx } = makeWorkPlanningCtx({
      workApi: { getTeamIterations, getCapacityWithIdentityRef },
    });

    const result = await getMyCapacity(ctx, { projectId: 'Demo' });

    assert.deepStrictEqual(getTeamIterations.mock.calls[0]?.arguments, [
      { project: 'Demo', team: undefined },
      'current',
    ]);
    assert.strictEqual(
      getCapacityWithIdentityRef.mock.calls[0]?.arguments[1],
      ITERATION_ID,
    );
    assert.strictEqual(result.iterationSource, 'current');
    assert.strictEqual(result.iteration?.name, 'Sprint 2');
  });

  void it('fails clearly when no current iteration is configured', async () => {
    const { ctx } = makeWorkPlanningCtx({
      workApi: { getTeamIterations: () => Promise.resolve([]) },
    });
    await assert.rejects(
      () => getMyCapacity(ctx, { projectId: 'Demo', teamId: 'Alpha' }),
      (error: unknown) =>
        error instanceof AzureDevOpsResourceNotFoundError &&
        error.message.includes(
          "No current iteration is configured for team 'Alpha'",
        ),
    );
    await assert.rejects(
      () => getMyCapacity(ctx, { projectId: 'Demo' }),
      /for the default team in project 'Demo'/,
    );
  });

  void it('rejects non-UUID iterationIds before any network call', async () => {
    const { ctx, getWebApi, webApi } = makeWorkPlanningCtx();
    await assert.rejects(
      () => getMyCapacity(ctx, { projectId: 'Demo', iterationId: '102' }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(getWebApi.mock.callCount(), 0);
    assert.strictEqual(
      (
        webApi.connect as unknown as ReturnType<typeof mock.fn>
      ).mock.callCount(),
      0,
    );
  });

  void it('reports a missing capacity record', async () => {
    const { ctx } = makeWorkPlanningCtx({
      workApi: { getCapacityWithIdentityRef: () => Promise.resolve(undefined) },
    });
    await assert.rejects(
      () =>
        getMyCapacity(ctx, { projectId: 'Demo', iterationId: ITERATION_ID }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('passes the organization override to identity and connection lookups', async () => {
    const { ctx, getWebApi } = makeWorkPlanningCtx({
      workApi: { getCapacityWithIdentityRef: () => Promise.resolve(CAPACITY) },
    });
    await getMyCapacity(ctx, {
      projectId: 'Demo',
      organizationId: 'other-org',
      iterationId: ITERATION_ID,
    });
    assert.ok(
      getWebApi.mock.calls.every((call) => call.arguments[0] === 'other-org'),
    );
  });

  void it('resolves caller identity and current team iteration concurrently', async () => {
    let connectStarted = false;
    let iterationsStarted = false;
    let releaseConnect!: () => void;
    let releaseIterations!: () => void;
    const connectGate = new Promise<void>((resolve) => {
      releaseConnect = resolve;
    });
    const iterationsGate = new Promise<void>((resolve) => {
      releaseIterations = resolve;
    });

    const getTeamIterations = mock.fn(async () => {
      iterationsStarted = true;
      await iterationsGate;
      return [
        { id: ITERATION_ID, name: 'Sprint 2', attributes: { timeFrame: 1 } },
      ];
    });
    const getCapacityWithIdentityRef = mock.fn((..._args: unknown[]) =>
      Promise.resolve(CAPACITY),
    );
    const { ctx, webApi } = makeWorkPlanningCtx({
      workApi: { getTeamIterations, getCapacityWithIdentityRef },
    });
    const originalConnect = webApi.connect;
    webApi.connect = mock.fn(async () => {
      connectStarted = true;
      await connectGate;
      return await originalConnect();
    }) as typeof webApi.connect;

    const pending = getMyCapacity(ctx, { projectId: 'Demo' });
    for (let i = 0; i < 20 && (!connectStarted || !iterationsStarted); i += 1) {
      await Promise.resolve();
    }

    assert.strictEqual(
      connectStarted,
      true,
      'expected identity connect() to start concurrently',
    );
    assert.strictEqual(
      iterationsStarted,
      true,
      'expected getTeamIterations() to start before connect() finishes',
    );

    releaseConnect();
    releaseIterations();
    const result = await pending;
    assert.strictEqual(result.iterationSource, 'current');
    assert.strictEqual(result.userId, CALLER_ID);
  });
});
