import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  aggregateCapacityByActivity,
  normalizeTeamMemberCapacity,
} from './capacity-core.ts';

void describe('capacity-core differential tests', () => {
  void it('matches an independent integer-cent aggregation oracle', async () => {
    const entryArb = fc.record({
      name: fc.constantFrom('A', 'B', 'C', undefined),
      cents: fc.integer({ min: 0, max: 2400 }),
    });
    await fc.assert(
      fc.property(
        fc.array(fc.array(entryArb, { maxLength: 4 }), { maxLength: 5 }),
        (groups) => {
          const members = groups.map((entries) =>
            normalizeTeamMemberCapacity({
              activities: entries.map((entry) => ({
                ...(entry.name !== undefined ? { name: entry.name } : {}),
                capacityPerDay: entry.cents / 100,
              })),
            }),
          );
          const oracle = new Map<string, number>();
          for (const entries of groups) {
            for (const entry of entries) {
              const key = entry.name ?? '';
              oracle.set(key, (oracle.get(key) ?? 0) + entry.cents);
            }
          }
          const expected = [...oracle.entries()]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([name, cents]) => ({
              name: name === '' ? undefined : name,
              capacityPerDay: cents / 100,
            }));
          assert.deepStrictEqual(
            aggregateCapacityByActivity(members),
            expected,
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});
