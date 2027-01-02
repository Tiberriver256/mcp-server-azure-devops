import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { normalizeBacklogWorkItems } from './backlog-core.ts';

function oracleIds(
  targets: readonly (number | undefined)[],
  skip: number,
  top: number,
): number[] {
  const out: number[] = [];
  for (const id of targets) {
    if (id !== undefined && Number.isInteger(id) && !out.includes(id)) {
      out.push(id);
    }
  }
  return out.slice(skip, skip + top);
}

void describe('backlog-core differential tests', () => {
  void it('matches an independent dedupe-and-slice oracle', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.option(fc.integer({ min: 1, max: 30 }), { nil: undefined }),
          { maxLength: 60 },
        ),
        fc.integer({ min: 0, max: 70 }),
        fc.integer({ min: 1, max: 200 }),
        (targets, skip, top) => {
          const page = normalizeBacklogWorkItems(
            {
              workItems: targets.map((id) => ({
                target: id !== undefined ? { id } : {},
              })),
            },
            'b',
            { top, skip },
          );
          assert.deepStrictEqual(
            page.workItemIds,
            oracleIds(targets, skip, top),
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});
