import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  MAX_CAPACITY_PER_DAY,
  aggregateCapacityByActivity,
  normalizeTeamCapacity,
  normalizeTeamMemberCapacity,
  validateCapacityPatch,
} from './capacity-core.ts';

const hoursArb = fc.double({ min: 0, max: MAX_CAPACITY_PER_DAY, noNaN: true });
const activityArb = fc.record({
  name: fc.option(fc.constantFrom('Development', 'Design', 'Testing'), {
    nil: undefined,
  }),
  capacityPerDay: hoursArb,
});

void describe('capacity-core properties', () => {
  void it('accepts every finite capacityPerDay within 0..24 and rejects values outside it', async () => {
    await fc.assert(
      fc.property(fc.double({ min: -50, max: 50, noNaN: true }), (value) => {
        const inRange = value >= 0 && value <= MAX_CAPACITY_PER_DAY;
        const run = () =>
          validateCapacityPatch({ activities: [{ capacityPerDay: value }] });
        if (inRange) {
          assert.strictEqual(run().activities?.[0]?.capacityPerDay, value);
        } else {
          assert.throws(run);
        }
      }),
    );
  });

  void it('member totals equal the rounded sum of activity hours and stay non-negative', async () => {
    await fc.assert(
      fc.property(fc.array(activityArb, { maxLength: 10 }), (activities) => {
        const sdkActivities = activities.map((a) => ({
          ...(a.name !== undefined ? { name: a.name } : {}),
          capacityPerDay: a.capacityPerDay,
        }));
        const member = normalizeTeamMemberCapacity({
          activities: sdkActivities,
        });
        const sum = activities.reduce(
          (total, a) => total + a.capacityPerDay,
          0,
        );
        assert.ok(member.totalCapacityPerDay >= 0);
        assert.ok(Math.abs(member.totalCapacityPerDay - sum) <= 0.005 + 1e-9);
      }),
    );
  });

  void it('activity totals add up to the sum of member totals regardless of member order', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.array(activityArb, { maxLength: 5 }), { maxLength: 6 }),
        (groups) => {
          const raw = {
            teamMembers: groups.map((activities) => ({
              activities: activities.map((a) => ({
                ...(a.name !== undefined ? { name: a.name } : {}),
                capacityPerDay: a.capacityPerDay,
              })),
            })),
          };
          const forward = normalizeTeamCapacity(raw, 'i');
          const reversed = normalizeTeamCapacity(
            { teamMembers: [...raw.teamMembers].reverse() },
            'i',
          );
          assert.deepStrictEqual(
            forward.capacityByActivity,
            reversed.capacityByActivity,
          );
          const byActivity = aggregateCapacityByActivity(
            forward.teamMembers,
          ).reduce((total, a) => total + a.capacityPerDay, 0);
          assert.ok(
            Math.abs(byActivity - forward.totalCapacityPerDay) <=
              0.01 * (groups.length + 20),
          );
        },
      ),
    );
  });
});
