import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  normalizeCommitShas,
  normalizePullRequestsByCommitsResult,
} from './pr-commits-core.ts';

const hexShaArb = fc
  .array(fc.constantFrom(...'0123456789abcdefABCDEF'.split('')), {
    minLength: 4,
    maxLength: 40,
  })
  .map((chars) => chars.join(''));

void describe('pr-commits-core property tests', () => {
  void it('normalizeCommitShas is idempotent, lowercase, and duplicate-free', async () => {
    await fc.assert(
      fc.property(
        fc.array(hexShaArb, { minLength: 1, maxLength: 30 }),
        (shas) => {
          const once = normalizeCommitShas(shas);
          const twice = normalizeCommitShas(once);
          assert.deepStrictEqual(twice, once);
          assert.strictEqual(new Set(once).size, once.length);
          for (const sha of once) {
            assert.strictEqual(sha, sha.toLowerCase());
            assert.ok(/^[0-9a-f]{4,40}$/.test(sha));
          }
        },
      ),
    );
  });

  void it('normalizePullRequestsByCommitsResult returns strictly ascending unique PR IDs and every requested commit key', async () => {
    await fc.assert(
      fc.property(
        fc.array(hexShaArb, { minLength: 1, maxLength: 10 }),
        fc.array(fc.integer({ min: 1, max: 500 }), {
          minLength: 0,
          maxLength: 20,
        }),
        fc.constantFrom<'lastMergeCommit' | 'commit'>(
          'lastMergeCommit',
          'commit',
        ),
        (shas, prIds, queryType) => {
          const normalizedShas = normalizeCommitShas(shas);
          const bucket: Record<string, Array<{ pullRequestId: number }>> = {};
          for (const sha of normalizedShas) {
            bucket[sha.toUpperCase()] = prIds.map((id) => ({
              pullRequestId: id,
            }));
          }

          const res = normalizePullRequestsByCommitsResult(
            { results: [bucket] },
            {
              projectId: 'proj',
              repositoryId: 'repo',
              queryType,
              commits: shas,
            },
          );

          assert.strictEqual(res.commitCount, normalizedShas.length);
          assert.strictEqual(res.pullRequestCount, res.pullRequests.length);
          for (const sha of normalizedShas) {
            assert.ok(Object.hasOwn(res.resultsByCommit, sha));
          }
          for (let i = 1; i < res.pullRequests.length; i++) {
            const prev = res.pullRequests[i - 1];
            const curr = res.pullRequests[i];
            assert.ok(prev && curr);
            assert.ok(prev.pullRequestId < curr.pullRequestId);
          }
        },
      ),
    );
  });
});
