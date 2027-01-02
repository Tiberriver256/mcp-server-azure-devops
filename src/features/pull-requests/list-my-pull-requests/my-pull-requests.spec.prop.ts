import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import type { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { mergeMyPullRequests } from './my-pull-requests.ts';

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

void describe('my-pull-requests property tests', () => {
  void it('deduplicates PR IDs and tags overlap as both regardless of input ordering', async () => {
    const prArb: fc.Arbitrary<GitPullRequest> = fc.record({
      pullRequestId: fc.integer({ min: 1, max: 50 }),
      title: fc.string({ minLength: 1, maxLength: 30 }),
      status: fc.constantFrom(1, 2, 3),
      isDraft: fc.boolean(),
      creationDate: fc
        .integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })
        .map((ms) => new Date(ms)),
    });

    await fc.assert(
      fc.property(
        fc.uniqueArray(prArb, {
          selector: (pr) => pr.pullRequestId ?? 0,
          maxLength: 15,
        }),
        fc.uniqueArray(prArb, {
          selector: (pr) => pr.pullRequestId ?? 0,
          maxLength: 15,
        }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 0, max: 10 }),
        (authored, reviewing, top, skip) => {
          const result = mergeMyPullRequests({
            currentUserId: USER_ID,
            projectId: 'Demo',
            role: 'all',
            status: 'active',
            authored,
            reviewing,
            top,
            skip,
            fetchedLimitPerQuery: 100,
          });

          const ids = result.pullRequests.map((pr) => pr.pullRequestId);
          assert.strictEqual(new Set(ids).size, ids.length);
          assert.strictEqual(result.count, ids.length);
          assert.ok(ids.length <= top);

          const authoredIds = new Set(authored.map((pr) => pr.pullRequestId));
          const reviewingIds = new Set(reviewing.map((pr) => pr.pullRequestId));
          for (const pr of result.pullRequests) {
            const inA = authoredIds.has(pr.pullRequestId);
            const inR = reviewingIds.has(pr.pullRequestId);
            const expectedRole =
              inA && inR ? 'both' : inA ? 'author' : 'reviewer';
            assert.strictEqual(pr.myRole, expectedRole);
          }

          // Ordering must be deterministic when inputs are reversed
          const reversedResult = mergeMyPullRequests({
            currentUserId: USER_ID,
            projectId: 'Demo',
            role: 'all',
            status: 'active',
            authored: [...authored].reverse(),
            reviewing: [...reviewing].reverse(),
            top,
            skip,
            fetchedLimitPerQuery: 100,
          });
          assert.deepStrictEqual(
            result.pullRequests.map((pr) => pr.pullRequestId),
            reversedResult.pullRequests.map((pr) => pr.pullRequestId),
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
