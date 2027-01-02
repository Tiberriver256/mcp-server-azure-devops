import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  buildCreateIterationRequest,
  normalizeParentPath,
  resolveCurrentIteration,
  validateIterationName,
} from './iteration-core.ts';

const FORBIDDEN = new Set([
  '\\',
  '/',
  ':',
  '*',
  '?',
  '"',
  '<',
  '>',
  '|',
  '#',
  '$',
  '&',
  '+',
]);
const safeSegmentArb = fc
  .string({
    unit: fc.constantFrom(...'abcXYZ019 _-.()[]'.split('')),
    minLength: 1,
    maxLength: 12,
  })
  .map((s) => s.trim())
  .filter((s) => s.length > 0 && s !== '.' && s !== '..');

const isoDateArb = fc
  .date({
    min: new Date('2000-01-01T00:00:00Z'),
    max: new Date('2100-01-01T00:00:00Z'),
    noInvalidDate: true,
  })
  .map((d) => d.toISOString().slice(0, 10));

void describe('iteration-core properties', () => {
  void it('a name containing any forbidden character is always rejected', async () => {
    await fc.assert(
      fc.property(
        safeSegmentArb,
        fc.constantFrom(...FORBIDDEN),
        safeSegmentArb,
        (left, bad, right) => {
          assert.throws(() => validateIterationName(`${left}${bad}${right}`));
        },
      ),
    );
  });

  void it('safe names are accepted and returned trimmed', async () => {
    await fc.assert(
      fc.property(safeSegmentArb, (name) => {
        fc.pre(!/^(PRN|AUX|NUL|CON|COM(10|[1-9])|LPT[1-9])$/i.test(name));
        assert.strictEqual(validateIterationName(`  ${name}  `), name);
      }),
    );
  });

  void it('relative parent paths round-trip through either separator', async () => {
    await fc.assert(
      fc.property(
        fc.array(safeSegmentArb, { minLength: 1, maxLength: 5 }),
        (segments) => {
          fc.pre(
            segments.every(
              (s) => !/^(PRN|AUX|NUL|CON|COM(10|[1-9])|LPT[1-9])$/i.test(s),
            ),
          );
          const expected = segments.join('/');
          assert.strictEqual(
            normalizeParentPath(segments.join('\\')),
            expected,
          );
          assert.strictEqual(normalizeParentPath(segments.join('/')), expected);
        },
      ),
    );
  });

  void it('accepts date pairs exactly when start <= finish', async () => {
    await fc.assert(
      fc.property(isoDateArb, isoDateArb, (startDate, finishDate) => {
        const run = () =>
          buildCreateIterationRequest({ name: 'S', startDate, finishDate });
        if (startDate <= finishDate) {
          assert.ok(run().postedNode.attributes?.startDate !== undefined);
        } else {
          assert.throws(run);
        }
      }),
    );
  });

  void it('current iteration choice does not depend on input order', async () => {
    const iterationArb = fc.record({
      id: fc
        .string({ minLength: 1, maxLength: 4 })
        .filter((s) => s.trim() === s),
      attributes: fc.record({
        startDate: fc.option(
          fc.date({
            noInvalidDate: true,
            min: new Date('2020-01-01'),
            max: new Date('2030-01-01'),
          }),
          { nil: undefined },
        ),
      }),
    });
    await fc.assert(
      fc.property(fc.array(iterationArb, { maxLength: 8 }), (iterations) => {
        const sdkIterations = iterations.map((iter) => ({
          id: iter.id,
          attributes:
            iter.attributes.startDate !== undefined
              ? { startDate: iter.attributes.startDate }
              : {},
        }));
        assert.deepStrictEqual(
          resolveCurrentIteration(sdkIterations),
          resolveCurrentIteration([...sdkIterations].reverse()),
        );
      }),
    );
  });
});
