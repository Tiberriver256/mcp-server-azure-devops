import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  aggregateMyBranches,
  selectRepositoriesForBranchScan,
} from './my-branches.ts';
import type { RepositoryBranchBatch } from './my-branches.ts';

void describe('my-branches property tests', () => {
  void it('preserves scannedRepositories + truncatedRepositories == total eligible repositories', async () => {
    const repoArb = fc.record({
      id: fc.stringMatching(/^[a-z0-9-]{1,12}$/),
      name: fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/),
      isDisabled: fc.boolean(),
    });

    await fc.assert(
      fc.property(
        fc.array(repoArb, { maxLength: 60 }),
        fc.integer({ min: 1, max: 50 }),
        (repos, maxRepositories) => {
          const eligibleCount = repos.filter((r) => !r.isDisabled).length;
          const plan = selectRepositoriesForBranchScan(repos, maxRepositories);
          assert.strictEqual(plan.selected.length, plan.scannedRepositories);
          assert.strictEqual(
            plan.scannedRepositories + plan.truncatedRepositories,
            eligibleCount,
          );
          assert.ok(plan.scannedRepositories <= maxRepositories);
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('sorts aggregated branches deterministically regardless of batch or branch permutation', async () => {
    const batchArb: fc.Arbitrary<RepositoryBranchBatch> = fc.record({
      repositoryId: fc.stringMatching(/^repo-[0-9]{1,2}$/),
      repositoryName: fc.stringMatching(/^[a-z]{3,8}$/),
      branches: fc.array(
        fc.record({
          name: fc.stringMatching(/^[a-z]{2,6}\/[a-z0-9-]{2,8}$/),
          refName: fc.constant('refs/heads/x'),
          isLocked: fc.boolean(),
        }),
        { maxLength: 6 },
      ),
    });

    await fc.assert(
      fc.property(
        fc.array(batchArb, { maxLength: 8 }),
        fc.integer({ min: 1, max: 30 }),
        (batches, top) => {
          const forward = aggregateMyBranches({
            projectId: 'Demo',
            batches,
            top,
            scannedRepositories: batches.length,
            truncatedRepositories: 0,
          });
          const reversed = aggregateMyBranches({
            projectId: 'Demo',
            batches: [...batches].reverse().map((b) => ({
              ...b,
              branches: [...b.branches].reverse(),
            })),
            top,
            scannedRepositories: batches.length,
            truncatedRepositories: 0,
          });
          assert.deepStrictEqual(
            forward.branches.map((b) => `${b.repositoryName}:${b.name}`),
            reversed.branches.map((b) => `${b.repositoryName}:${b.name}`),
          );
          assert.strictEqual(forward.count, forward.branches.length);
          assert.ok(forward.branches.length <= top);
        },
      ),
      { numRuns: 100 },
    );
  });
});
