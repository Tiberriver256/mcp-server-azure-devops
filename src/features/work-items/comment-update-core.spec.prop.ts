import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  COMMENTS_API_VERSION_V3,
  COMMENTS_API_VERSION_V4,
  planCommentUpdate,
  validateCommentUpdateInput,
} from './comment-update-core.ts';
import type { CommentTextFormat } from './types.ts';

const NUM_RUNS = 100;

const formatArb = fc.option(
  fc.constantFrom<CommentTextFormat>('html', 'markdown'),
  { nil: undefined },
);
const paddingArb = fc.constantFrom('', ' ', '\t', '\n ');
const nonBlankArb = fc
  .string({ minLength: 1, maxLength: 30 })
  .filter((s) => s.trim().length > 0);

void describe('comment-update-core property tests', () => {
  void it('validateCommentUpdateInput trims text and preserves ids and format', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2_000_000_000 }),
        fc.integer({ min: 1, max: 2_000_000_000 }),
        nonBlankArb,
        paddingArb,
        paddingArb,
        formatArb,
        (workItemId, commentId, body, left, right, format) => {
          const result = validateCommentUpdateInput({
            workItemId,
            commentId,
            text: left + body + right,
            format,
          });
          assert.equal(result.workItemId, workItemId);
          assert.equal(result.commentId, commentId);
          assert.equal(result.text, body.trim());
          assert.equal(result.format, format);
          assert.equal('format' in result, format !== undefined);
          assert.deepEqual(validateCommentUpdateInput(result), result);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  void it('validateCommentUpdateInput rejects any non-positive or fractional id', async () => {
    const badIdArb = fc.oneof(
      fc.integer({ min: -100000, max: 0 }),
      fc
        .double({ noNaN: true, min: 0.01, max: 1000 })
        .filter((n) => !Number.isInteger(n)),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
    );
    await fc.assert(
      fc.property(badIdArb, (bad) => {
        assert.throws(
          () =>
            validateCommentUpdateInput({
              workItemId: bad,
              commentId: 1,
              text: 't',
            }),
          /workItemId must be a positive integer/,
        );
        assert.throws(
          () =>
            validateCommentUpdateInput({
              workItemId: 1,
              commentId: bad,
              text: 't',
            }),
          /commentId must be a positive integer/,
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });

  void it('validateCommentUpdateInput rejects any whitespace-only text', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.constantFrom(' ', '\t', '\n', '\r', '\u00a0'), {
          maxLength: 10,
        }),
        (chars) => {
          assert.throws(
            () =>
              validateCommentUpdateInput({
                workItemId: 1,
                commentId: 1,
                text: chars.join(''),
              }),
            /Comment text must not be empty/,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  void it('planCommentUpdate with versions >= 4 forwards format verbatim', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 4, max: 1000 }),
        formatArb,
        (resourceVersion, format) => {
          const plan = planCommentUpdate({ resourceVersion }, format);
          assert.equal(plan.apiVersion, COMMENTS_API_VERSION_V4);
          assert.equal(plan.queryParams?.format, format);
          assert.equal('queryParams' in plan, format !== undefined);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  void it('planCommentUpdate for versions below 3 always rejects', async () => {
    await fc.assert(
      fc.property(
        fc.double({ noNaN: true, min: -1000, max: 2.999 }),
        formatArb,
        (resourceVersion, format) => {
          assert.throws(
            () => planCommentUpdate({ resourceVersion }, format),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  void it('planCommentUpdate treats numeric strings like numbers', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 8 }),
        formatArb,
        (resourceVersion, format) => {
          const run = (v: number | string) => {
            try {
              return planCommentUpdate({ resourceVersion: v }, format);
            } catch (error) {
              return error instanceof Error ? error.message : 'unknown';
            }
          };
          assert.deepEqual(run(String(resourceVersion)), run(resourceVersion));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  void it('planCommentUpdate for version 3 never returns queryParams', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom<CommentTextFormat | undefined>('html', undefined),
        (format) => {
          assert.deepEqual(planCommentUpdate({ resourceVersion: 3 }, format), {
            apiVersion: COMMENTS_API_VERSION_V3,
          });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
