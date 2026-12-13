import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  IterationCapacity,
  TeamCapacity,
  TeamMemberCapacityIdentityRef,
} from 'azure-devops-node-api/interfaces/WorkInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  MAX_CAPACITY_ACTIVITIES,
  MAX_CAPACITY_DAYS_OFF,
  aggregateCapacityByActivity,
  normalizeIterationCapacity,
  normalizeTeamCapacity,
  normalizeTeamMemberCapacity,
  validateCapacityPatch,
} from './capacity-core.ts';

const ADA: TeamMemberCapacityIdentityRef = {
  teamMember: {
    id: 'u-ada',
    displayName: 'Ada Lovelace',
    uniqueName: 'ada@contoso.com',
  },
  activities: [
    { name: 'Development', capacityPerDay: 4.1 },
    { name: ' Design ', capacityPerDay: 2.2 },
    { capacityPerDay: 1 },
    { name: 'Testing' },
  ],
  daysOff: [
    {
      start: new Date('2026-12-28T00:00:00Z'),
      end: new Date('2026-12-29T00:00:00Z'),
    },
    {
      start: new Date('2026-12-24T00:00:00Z'),
      end: new Date('2026-12-25T00:00:00Z'),
    },
    {
      start: new Date('2026-12-24T00:00:00Z'),
      end: new Date('2026-12-24T00:00:00Z'),
    },
    {},
    {},
  ],
};

void describe('validateCapacityPatch', () => {
  void it('rejects a patch with neither activities nor daysOff', () => {
    assert.throws(
      () => validateCapacityPatch({}),
      /activities, daysOff, or both/,
    );
  });

  void it('accepts activities at the 0 and 24 hour bounds and trims names', () => {
    const patch = validateCapacityPatch({
      activities: [
        { name: ' Development ', capacityPerDay: 24 },
        { capacityPerDay: 0 },
        { name: '  ', capacityPerDay: 0.5 },
      ],
    });
    assert.strictEqual(patch.daysOff, undefined);
    assert.deepStrictEqual(patch, {
      activities: [
        { name: 'Development', capacityPerDay: 24 },
        { name: undefined, capacityPerDay: 0 },
        { name: undefined, capacityPerDay: 0.5 },
      ],
    });
  });

  void it('rejects negative, above-24, and non-finite capacityPerDay values and names the index', () => {
    for (const bad of [
      -0.1,
      24.01,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      assert.throws(
        () =>
          validateCapacityPatch({
            activities: [{ capacityPerDay: 1 }, { capacityPerDay: bad }],
          }),
        /Invalid activities\[1\]\.capacityPerDay/,
        String(bad),
      );
    }
    assert.throws(
      () =>
        validateCapacityPatch({
          activities: [{ capacityPerDay: '3' as unknown as number }],
        }),
      /Invalid activities\[0\]/,
    );
  });

  void it('bounds the number of activities and days off', () => {
    const activities = Array.from(
      { length: MAX_CAPACITY_ACTIVITIES + 1 },
      () => ({ capacityPerDay: 1 }),
    );
    assert.throws(() => validateCapacityPatch({ activities }), /at most 50/);
    const daysOff = Array.from({ length: MAX_CAPACITY_DAYS_OFF + 1 }, () => ({
      start: '2026-12-24',
      end: '2026-12-24',
    }));
    assert.throws(() => validateCapacityPatch({ daysOff }), /at most 200/);
  });

  void it('parses days off into Date ranges and allows an empty list to clear them', () => {
    const patch = validateCapacityPatch({
      daysOff: [{ start: '2026-12-24', end: '2026-12-26T00:00:00Z' }],
    });
    assert.strictEqual(
      patch.daysOff?.[0].start?.toISOString(),
      '2026-12-24T00:00:00.000Z',
    );
    assert.strictEqual(
      patch.daysOff?.[0].end?.toISOString(),
      '2026-12-26T00:00:00.000Z',
    );
    assert.deepStrictEqual(validateCapacityPatch({ daysOff: [] }), {
      daysOff: [],
    });
  });

  void it('rejects a day-off range that ends before it starts and names the index', () => {
    assert.throws(
      () =>
        validateCapacityPatch({
          daysOff: [
            { start: '2026-12-24', end: '2026-12-24' },
            { start: '2026-12-26', end: '2026-12-24' },
          ],
        }),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message.includes('daysOff[1].start') &&
        error.message.includes('daysOff[1].end'),
    );
    assert.throws(
      () =>
        validateCapacityPatch({
          daysOff: [{ start: 'soon', end: '2026-12-24' }],
        }),
      /Invalid daysOff\[0\]\.start/,
    );
  });
});

void describe('normalizeTeamMemberCapacity', () => {
  void it('totals activity hours without float noise and sorts days off', () => {
    const member = normalizeTeamMemberCapacity(ADA);
    assert.strictEqual(member.teamMemberId, 'u-ada');
    assert.strictEqual(member.displayName, 'Ada Lovelace');
    assert.strictEqual(member.uniqueName, 'ada@contoso.com');
    assert.strictEqual(member.totalCapacityPerDay, 7.3);
    assert.deepStrictEqual(member.activities, [
      { name: 'Development', capacityPerDay: 4.1 },
      { name: 'Design', capacityPerDay: 2.2 },
      { name: undefined, capacityPerDay: 1 },
      { name: 'Testing', capacityPerDay: 0 },
    ]);
    assert.deepStrictEqual(member.daysOff, [
      { start: undefined, end: undefined },
      { start: undefined, end: undefined },
      { start: '2026-12-24T00:00:00.000Z', end: '2026-12-24T00:00:00.000Z' },
      { start: '2026-12-24T00:00:00.000Z', end: '2026-12-25T00:00:00.000Z' },
      { start: '2026-12-28T00:00:00.000Z', end: '2026-12-29T00:00:00.000Z' },
    ]);
  });

  void it('handles a member with no identity, activities, or days off', () => {
    assert.deepStrictEqual(normalizeTeamMemberCapacity({}), {
      teamMemberId: undefined,
      displayName: undefined,
      uniqueName: undefined,
      activities: [],
      daysOff: [],
      totalCapacityPerDay: 0,
    });
  });
});

void describe('aggregateCapacityByActivity', () => {
  void it('sums per activity name, buckets unnamed activities, and sorts by name', () => {
    const members = [
      normalizeTeamMemberCapacity(ADA),
      normalizeTeamMemberCapacity({
        teamMember: { id: 'u-bob' },
        activities: [
          { name: 'Development', capacityPerDay: 3.3 },
          { capacityPerDay: 2 },
        ],
      }),
    ];
    assert.deepStrictEqual(aggregateCapacityByActivity(members), [
      { name: undefined, capacityPerDay: 3 },
      { name: 'Design', capacityPerDay: 2.2 },
      { name: 'Development', capacityPerDay: 7.4 },
      { name: 'Testing', capacityPerDay: 0 },
    ]);
    assert.deepStrictEqual(aggregateCapacityByActivity([]), []);
  });
});

void describe('normalizeTeamCapacity', () => {
  void it('orders members by display name then id and keeps service totals', () => {
    const raw: TeamCapacity = {
      teamMembers: [
        {
          teamMember: { id: 'u-2', displayName: 'Bob' },
          activities: [{ name: 'Dev', capacityPerDay: 5 }],
        },
        {
          teamMember: { id: 'u-1', displayName: 'Bob' },
          activities: [{ name: 'Dev', capacityPerDay: 1 }],
        },
        ADA,
        { activities: [] },
        { activities: [] },
      ],
      totalCapacityPerDay: 99,
      totalDaysOff: 3,
    };
    const summary = normalizeTeamCapacity(raw, 'iter-1');
    assert.deepStrictEqual(
      summary.teamMembers.map((m) => m.teamMemberId),
      [undefined, undefined, 'u-ada', 'u-1', 'u-2'],
    );
    assert.strictEqual(summary.iterationId, 'iter-1');
    assert.strictEqual(summary.memberCount, 5);
    assert.strictEqual(summary.totalCapacityPerDay, 99);
    assert.strictEqual(summary.totalDaysOff, 3);
    assert.deepStrictEqual(
      summary.capacityByActivity.find((a) => a.name === 'Dev'),
      { name: 'Dev', capacityPerDay: 6 },
    );
  });

  void it('computes totals from members when the service omits them and tolerates an empty response', () => {
    const summary = normalizeTeamCapacity(
      { teamMembers: [ADA, ADA] },
      'iter-1',
    );
    assert.strictEqual(summary.totalCapacityPerDay, 14.6);
    assert.strictEqual(summary.totalDaysOff, 0);
    const empty = normalizeTeamCapacity(undefined, 'iter-2');
    assert.deepStrictEqual(empty, {
      iterationId: 'iter-2',
      memberCount: 0,
      totalCapacityPerDay: 0,
      totalDaysOff: 0,
      capacityByActivity: [],
      teamMembers: [],
    });
    assert.strictEqual(normalizeTeamCapacity(null, 'x').memberCount, 0);
  });

  void it('normalizes Server 2019/2020 { count, value } and raw array payloads identically to Cloud { teamMembers }', () => {
    const bob = {
      teamMember: { id: 'u-bob', displayName: 'Bob' },
      activities: [{ name: 'Development', capacityPerDay: 5 }],
    };
    const cloud = normalizeTeamCapacity(
      { teamMembers: [bob, ADA] },
      'iter-server',
    );
    const server2019 = normalizeTeamCapacity(
      { count: 2, value: [bob, ADA] },
      'iter-server',
    );
    const rawArray = normalizeTeamCapacity([bob, ADA], 'iter-server');

    assert.deepStrictEqual(server2019, cloud);
    assert.deepStrictEqual(rawArray, cloud);
    assert.strictEqual(server2019.memberCount, 2);
    assert.strictEqual(server2019.totalCapacityPerDay, 12.3);
  });
});

void describe('normalizeIterationCapacity', () => {
  void it('sorts teams by id and keeps service totals', () => {
    const raw: IterationCapacity = {
      teams: [
        { teamId: 'team-b', teamCapacityPerDay: 8, teamTotalDaysOff: 1 },
        { teamId: 'team-a', teamCapacityPerDay: 4.5, teamTotalDaysOff: 2 },
        {},
        {},
      ],
      totalIterationCapacityPerDay: 20,
      totalIterationDaysOff: 9,
    };
    const summary = normalizeIterationCapacity(raw, 'iter-1');
    assert.deepStrictEqual(
      summary.teams.map((t) => t.teamId),
      [undefined, undefined, 'team-a', 'team-b'],
    );
    assert.deepStrictEqual(summary.teams[0], {
      teamId: undefined,
      teamCapacityPerDay: 0,
      teamTotalDaysOff: 0,
    });
    assert.strictEqual(summary.teamCount, 4);
    assert.strictEqual(summary.totalIterationCapacityPerDay, 20);
    assert.strictEqual(summary.totalIterationDaysOff, 9);
  });

  void it('sums team totals when the service omits the iteration totals', () => {
    const summary = normalizeIterationCapacity(
      {
        teams: [
          { teamId: 'a', teamCapacityPerDay: 0.1, teamTotalDaysOff: 1 },
          { teamId: 'b', teamCapacityPerDay: 0.2, teamTotalDaysOff: 2 },
        ],
      },
      'iter-1',
    );
    assert.strictEqual(summary.totalIterationCapacityPerDay, 0.3);
    assert.strictEqual(summary.totalIterationDaysOff, 3);
    assert.deepStrictEqual(normalizeIterationCapacity(undefined, 'i'), {
      iterationId: 'i',
      teamCount: 0,
      totalIterationCapacityPerDay: 0,
      totalIterationDaysOff: 0,
      teams: [],
    });
  });
});
