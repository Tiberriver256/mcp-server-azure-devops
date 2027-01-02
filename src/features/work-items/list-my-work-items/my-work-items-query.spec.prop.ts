import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  buildMyWorkItemsWiql,
  buildRecentActivityResponse,
  sortMyWorkItems,
} from './my-work-items-query.ts';
import type { MyWorkItemSummary } from './my-work-items-query.ts';

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

const safeWiqlTextArb = fc
  .string({ minLength: 1, maxLength: 32 })
  .filter((s) => s.trim().length > 0 && !hasControlChars(s));

void describe('my-work-items-query property tests', () => {
  void it('never leaves unescaped single quotes in generated WIQL string literals', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom<'assigned' | 'created'>('assigned', 'created'),
        fc.option(safeWiqlTextArb, { nil: undefined }),
        fc.array(safeWiqlTextArb, { maxLength: 4 }),
        fc.array(safeWiqlTextArb, { maxLength: 4 }),
        fc.boolean(),
        (mode, projectId, states, workItemTypes, excludeClosed) => {
          const wiql = buildMyWorkItemsWiql({
            mode,
            projectId,
            states,
            workItemTypes,
            excludeClosed,
          });

          // Every literal in WIQL is delimited by single quotes with doubled internal quotes,
          // so the total number of single quotes in the entire statement must always be even.
          const quoteCount = wiql.split("'").length - 1;
          assert.strictEqual(quoteCount % 2, 0);
          assert.ok(
            wiql.startsWith('SELECT [System.Id] FROM WorkItems WHERE '),
          );
          assert.ok(
            wiql.endsWith(
              ' ORDER BY [System.ChangedDate] DESC, [System.Id] ASC',
            ),
          );
          if (mode === 'assigned') {
            assert.ok(wiql.includes('[System.AssignedTo] = @Me'));
          } else {
            assert.ok(wiql.includes('[System.CreatedBy] = @Me'));
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('sorts work items deterministically regardless of input permutation', async () => {
    const itemArb: fc.Arbitrary<MyWorkItemSummary> = fc.record({
      id: fc.integer({ min: 1, max: 100_000 }),
      changedDate: fc.option(
        fc
          .integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })
          .map((ms) => new Date(ms).toISOString()),
        { nil: undefined },
      ),
    });

    await fc.assert(
      fc.property(
        fc.uniqueArray(itemArb, { selector: (x) => x.id, maxLength: 30 }),
        (items) => {
          const forward = sortMyWorkItems(items);
          const reversed = sortMyWorkItems([...items].reverse());
          assert.deepStrictEqual(forward, reversed);
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('preserves pagination invariants for recent activity responses', async () => {
    const activityArb = fc.record({
      id: fc.integer({ min: 1, max: 10_000 }),
      teamProject: fc.constantFrom('Alpha', 'Beta'),
      state: fc.constantFrom('Active', 'New', 'Closed'),
      workItemType: fc.constantFrom('Bug', 'Task'),
      activityType: fc.integer({ min: 0, max: 3 }),
      activityDate: fc
        .integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })
        .map((ms) => new Date(ms)),
    });

    await fc.assert(
      fc.property(
        fc.array(activityArb, { maxLength: 30 }),
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 0, max: 35 }),
        (items, top, skip) => {
          const result = buildRecentActivityResponse(items, { top, skip });
          assert.strictEqual(result.count, result.items.length);
          assert.ok(result.items.length <= top);
          assert.strictEqual(
            result.hasMore,
            skip + result.items.length < result.totalCount,
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
