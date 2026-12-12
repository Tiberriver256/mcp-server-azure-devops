import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  formatTestStepsXml,
  mergeTestCaseSteps,
  parseTestStepsXml,
} from './test-case-steps-core.ts';

const nonBlankTextArb = fc
  .string({ minLength: 1, maxLength: 60 })
  .filter((s) => s.trim().length > 0)
  .map((s) => s.trim());

const stepArb = fc.record(
  {
    action: nonBlankTextArb,
    expectedResult: fc.option(nonBlankTextArb, { nil: undefined }),
  },
  { requiredKeys: ['action'] },
);

void describe('test-case-steps-core property tests', () => {
  void it('parseTestStepsXml(formatTestStepsXml(steps)) round-trips losslessly for arbitrary XML chars', () => {
    fc.assert(
      fc.property(
        fc.array(stepArb, { minLength: 0, maxLength: 25 }),
        (steps) => {
          const normalized = steps.map((s) =>
            s.expectedResult !== undefined
              ? { action: s.action, expectedResult: s.expectedResult }
              : { action: s.action },
          );
          const xml = formatTestStepsXml(normalized);
          const reparsed = parseTestStepsXml(xml);
          assert.deepStrictEqual(reparsed, normalized);
        },
      ),
    );
  });

  void it('mergeTestCaseSteps preserves order and exact lengths for replace and append', () => {
    fc.assert(
      fc.property(
        fc.array(stepArb, { minLength: 0, maxLength: 20 }),
        fc.array(stepArb, { minLength: 1, maxLength: 20 }),
        (existing, incoming) => {
          const replaced = mergeTestCaseSteps(existing, incoming, 'replace');
          assert.deepStrictEqual(replaced, incoming);

          const appended = mergeTestCaseSteps(existing, incoming, 'append');
          assert.strictEqual(
            appended.length,
            existing.length + incoming.length,
          );
          assert.deepStrictEqual(appended.slice(0, existing.length), existing);
          assert.deepStrictEqual(appended.slice(existing.length), incoming);
        },
      ),
    );
  });
});
