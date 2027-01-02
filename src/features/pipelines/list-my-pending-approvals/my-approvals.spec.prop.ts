import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  MY_APPROVAL_STATES,
  buildMyApprovalsRequestUrl,
  normalizeMyApprovals,
} from './my-approvals.ts';

void describe('my-approvals property tests', () => {
  void it('orders approvals oldest-first deterministically regardless of input permutation', async () => {
    const approvalArb = fc.record({
      id: fc.stringMatching(/^appr-[a-z0-9]{1,8}$/),
      status: fc.constantFrom('pending', 'approved', 'rejected'),
      createdOn: fc.option(
        fc
          .integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })
          .map((ms) => new Date(ms).toISOString()),
        { nil: undefined },
      ),
    });

    await fc.assert(
      fc.property(
        fc.uniqueArray(approvalArb, { selector: (a) => a.id, maxLength: 25 }),
        fc.constantFrom(...MY_APPROVAL_STATES),
        fc.integer({ min: 1, max: 25 }),
        (items, state, top) => {
          const forward = normalizeMyApprovals(
            { value: items },
            { currentUserId: 'u1', projectId: 'Demo', state, top },
          );
          const reversed = normalizeMyApprovals(
            { value: [...items].reverse() },
            { currentUserId: 'u1', projectId: 'Demo', state, top },
          );
          assert.deepStrictEqual(
            forward.approvals.map((a) => a.id),
            reversed.approvals.map((a) => a.id),
          );
          assert.strictEqual(forward.count, forward.approvals.length);
          assert.ok(forward.approvals.length <= top);

          for (let i = 1; i < forward.approvals.length; i += 1) {
            const prev = forward.approvals[i - 1];
            const curr = forward.approvals[i];
            assert.ok(prev && curr);
            const prevMs = prev.createdOn
              ? Date.parse(prev.createdOn)
              : Number.POSITIVE_INFINITY;
            const currMs = curr.createdOn
              ? Date.parse(curr.createdOn)
              : Number.POSITIVE_INFINITY;
            assert.ok(prevMs <= currMs);
            if (prevMs === currMs) {
              assert.ok(prev.id <= curr.id);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('always embeds required query parameters in buildMyApprovalsRequestUrl', async () => {
    await fc.assert(
      fc.property(
        fc
          .stringMatching(/^[A-Za-z0-9 _-]{1,20}$/)
          .filter((s) => s.trim().length > 0),
        fc.stringMatching(/^[a-f0-9-]{4,36}$/),
        fc.constantFrom(...MY_APPROVAL_STATES),
        fc.integer({ min: 1, max: 100 }),
        (projectId, userId, state, top) => {
          const url = buildMyApprovalsRequestUrl({
            coreBaseUrl: 'https://dev.azure.com/org',
            projectId,
            userId,
            state,
            top,
            apiVersion: '7.1',
          });
          const parsed = new URL(url);
          assert.strictEqual(parsed.searchParams.get('userIds'), userId);
          assert.strictEqual(parsed.searchParams.get('state'), state);
          assert.strictEqual(parsed.searchParams.get('$expand'), 'steps');
          assert.strictEqual(parsed.searchParams.get('top'), String(top));
          assert.strictEqual(parsed.searchParams.get('api-version'), '7.1');
        },
      ),
      { numRuns: 100 },
    );
  });
});
