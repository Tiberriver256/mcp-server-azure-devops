import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  normalizeUpdatedPrComment,
  validatePrCommentEditInput,
} from './pr-comment-core.ts';

void describe('pr-comment-core property tests', () => {
  void it('validatePrCommentEditInput accepts all positive integer IDs and non-blank content', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc
          .string({ minLength: 1, maxLength: 200 })
          .filter((s) => s.trim().length > 0),
        (pullRequestId, threadId, commentId, content) => {
          const out = validatePrCommentEditInput({
            pullRequestId,
            threadId,
            commentId,
            content,
          });
          assert.strictEqual(out.pullRequestId, pullRequestId);
          assert.strictEqual(out.threadId, threadId);
          assert.strictEqual(out.commentId, commentId);
          assert.strictEqual(out.content, content);
        },
      ),
    );
  });

  void it('normalizeUpdatedPrComment always preserves positive commentId and fallback content', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: 1, max: 5000 }),
        fc.string({ minLength: 1, maxLength: 100 }),
        (pullRequestId, threadId, commentId, fallbackContent) => {
          const res = normalizeUpdatedPrComment(
            {},
            {
              projectId: 'proj',
              repositoryId: 'repo',
              pullRequestId,
              threadId,
              commentId,
              fallbackContent,
            },
          );
          assert.strictEqual(res.commentId, commentId);
          assert.strictEqual(res.content, fallbackContent);
          assert.strictEqual(res.isDeleted, false);
        },
      ),
    );
  });
});
