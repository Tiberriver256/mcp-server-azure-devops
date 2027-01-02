import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { parseNumeric } from './get-pull-request-checks/feature.ts';
import {
  AddPullRequestCommentSchema,
  MergePullRequestSchema,
} from './schemas.ts';

void describe('pull-requests properties', () => {
  void it('parseNumeric accepts finite numbers and decimal strings, and strictly rejects empty/whitespace/booleans/non-finite', async () => {
    await fc.assert(
      fc.property(
        fc.double({
          noNaN: true,
          noDefaultInfinity: true,
          min: -1e9,
          max: 1e9,
        }),
        (n) => {
          assert.strictEqual(parseNumeric(n), n);
          assert.strictEqual(parseNumeric(`  ${n}  `), Number(String(n)));
        },
      ),
      { numRuns: 150 },
    );

    await fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom(
            '',
            '   ',
            '\t\n',
            true,
            false,
            null,
            undefined,
            Number.NaN,
            Infinity,
            -Infinity,
            {},
            [],
          ),
          fc.stringMatching(/^[a-zA-Z]{1,12}$/),
        ),
        (bad) => {
          assert.strictEqual(parseNumeric(bad), undefined);
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('AddPullRequestCommentSchema enforces line range ordering: endLineNumber >= lineNumber iff filePath & lineNumber present', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 1, max: 500 }),
        fc.boolean(),
        (lineA, lineB, hasFilePath) => {
          const result = AddPullRequestCommentSchema.safeParse({
            pullRequestId: 1,
            content: 'review note',
            status: 'active',
            ...(hasFilePath ? { filePath: '/src/app.ts' } : {}),
            lineNumber: lineA,
            endLineNumber: lineB,
          });

          const shouldBeValid = hasFilePath && lineB >= lineA;
          assert.strictEqual(result.success, shouldBeValid);
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('MergePullRequestSchema enforces cross-field policy invariants across arbitrary boolean combinations', async () => {
    await fc.assert(
      fc.property(
        fc.option(fc.boolean(), { nil: undefined }),
        fc.option(fc.boolean(), { nil: undefined }),
        fc.boolean(),
        fc.boolean(),
        (autoComplete, bypassPolicy, hasBypassReason, hasIgnoreIds) => {
          const input: Record<string, unknown> = { pullRequestId: 42 };
          if (autoComplete !== undefined) {
            input['autoComplete'] = autoComplete;
          }
          if (bypassPolicy !== undefined) {
            input['bypassPolicy'] = bypassPolicy;
          }
          if (hasBypassReason) {
            input['bypassReason'] = 'Hotfix approval';
          }
          if (hasIgnoreIds) {
            input['autoCompleteIgnoreConfigIds'] = [1, 2];
          }

          const result = MergePullRequestSchema.safeParse(input);

          const bypassReasonViolation =
            hasBypassReason && bypassPolicy !== true;
          const cancelAutoCompleteWithBypass =
            autoComplete === false && bypassPolicy === true;
          const ignoreIdsViolation = hasIgnoreIds && autoComplete !== true;
          const expectedValid =
            !bypassReasonViolation &&
            !cancelAutoCompleteWithBypass &&
            !ignoreIdsViolation;

          assert.strictEqual(result.success, expectedValid);
        },
      ),
      { numRuns: 100 },
    );
  });
});
