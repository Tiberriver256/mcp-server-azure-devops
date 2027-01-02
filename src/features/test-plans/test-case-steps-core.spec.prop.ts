import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  appendTestStepsXml,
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
  void it('parseTestStepsXml(formatTestStepsXml(steps)) round-trips losslessly for arbitrary XML chars', async () => {
    await fc.assert(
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

  void it('mergeTestCaseSteps preserves order and exact lengths for replace and append', async () => {
    await fc.assert(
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

  void it('appendTestStepsXml preserves arbitrary <compref> nodes verbatim and produces strictly increasing IDs with matching last', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 50 }),
        fc.integer({ min: 100, max: 9999 }),
        fc.array(stepArb, { minLength: 1, maxLength: 10 }),
        (comprefId, sharedRef, newSteps) => {
          const normalized = newSteps.map((s) =>
            s.expectedResult !== undefined
              ? { action: s.action, expectedResult: s.expectedResult }
              : { action: s.action },
          );
          const comprefTag = `<compref id="${comprefId}" ref="${sharedRef}"></compref>`;
          const existingXml = `<steps id="0" last="${comprefId}">${comprefTag}</steps>`;
          const result = appendTestStepsXml(existingXml, normalized);

          assert.ok(result.includes(comprefTag));
          const expectedLast = comprefId + normalized.length;
          assert.ok(result.startsWith(`<steps id="0" last="${expectedLast}">`));

          const ids = [
            ...result.matchAll(/<(?:step|compref)\b[^>]*\bid="(\d+)"/g),
          ].map((m) => Number.parseInt(m[1] ?? '', 10));
          for (let i = 1; i < ids.length; i += 1) {
            const curr = ids[i];
            const prev = ids[i - 1];
            assert.ok(curr !== undefined && prev !== undefined && curr > prev);
          }
          assert.strictEqual(ids[ids.length - 1], expectedLast);
          assert.deepStrictEqual(parseTestStepsXml(result), normalized);
        },
      ),
    );
  });
});
