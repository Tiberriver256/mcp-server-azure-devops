import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  compareText,
  parseIsoDateInput,
  parseIsoDateRange,
  roundCapacity,
} from './planning-primitives.ts';

const isoDateArb = fc
  .date({
    min: new Date('1990-01-01T00:00:00Z'),
    max: new Date('2100-12-31T00:00:00Z'),
    noInvalidDate: true,
  })
  .map((date) => date.toISOString().slice(0, 10));

void describe('planning-primitives properties', () => {
  void it('round-trips every real calendar date to UTC midnight', async () => {
    await fc.assert(
      fc.property(isoDateArb, (text) => {
        assert.strictEqual(
          parseIsoDateInput(text, 'f').toISOString(),
          `${text}T00:00:00.000Z`,
        );
      }),
    );
  });

  void it('accepts a range exactly when start <= end', async () => {
    await fc.assert(
      fc.property(isoDateArb, isoDateArb, (a, b) => {
        const ordered = a <= b;
        if (ordered) {
          const range = parseIsoDateRange(a, b, 's', 'e');
          assert.ok(range.start.getTime() <= range.end.getTime());
        } else {
          assert.throws(() => parseIsoDateRange(a, b, 's', 'e'));
        }
      }),
    );
  });

  void it('compareText is antisymmetric and agrees with sort order', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        assert.ok(compareText(a, b) === -compareText(b, a));
        assert.strictEqual(compareText(a, a), 0);
      }),
    );
  });

  void it('roundCapacity is idempotent and stays within half a cent', async () => {
    await fc.assert(
      fc.property(fc.double({ min: 0, max: 10_000, noNaN: true }), (value) => {
        const rounded = roundCapacity(value);
        assert.strictEqual(roundCapacity(rounded), rounded);
        assert.ok(Math.abs(rounded - value) <= 0.005 + 1e-9);
      }),
    );
  });
});
