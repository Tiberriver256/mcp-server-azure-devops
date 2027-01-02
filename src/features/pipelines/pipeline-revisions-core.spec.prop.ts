import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { normalizePipelineRevisions } from './pipeline-revisions-core.ts';

void describe('pipeline-revisions-core property tests', () => {
  void it('sorts revisions monotonically and respects top cap', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 500 }), { maxLength: 60 }),
        fc.integer({ min: 1, max: 50 }),
        fc.constantFrom<'asc' | 'desc'>('asc', 'desc'),
        (revNums, top, order) => {
          const raw = revNums.map((revision) => ({
            revision,
            name: `Rev ${revision}`,
          }));

          const res = normalizePipelineRevisions(raw, {
            projectId: 'Proj',
            pipelineId: 10,
            top,
            order,
          });

          assert.strictEqual(res.totalCount, revNums.length);
          assert.strictEqual(res.count, Math.min(revNums.length, top));
          assert.strictEqual(res.revisions.length, res.count);

          for (let i = 1; i < res.revisions.length; i++) {
            if (order === 'asc') {
              assert.ok(
                res.revisions[i - 1].revision <= res.revisions[i].revision,
              );
            } else {
              assert.ok(
                res.revisions[i - 1].revision >= res.revisions[i].revision,
              );
            }
          }
        },
      ),
    );
  });
});
