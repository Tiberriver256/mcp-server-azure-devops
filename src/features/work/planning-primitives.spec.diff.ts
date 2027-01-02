import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { parseIsoDateInput, roundCapacity } from './planning-primitives.ts';

function oracleIsRealDate(year: number, month: number, day: number): boolean {
  const monthLengths = [
    31,
    year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  const maxDay = monthLengths[month - 1];
  return (
    month >= 1 &&
    month <= 12 &&
    maxDay !== undefined &&
    day >= 1 &&
    day <= maxDay
  );
}

void describe('planning-primitives differential tests', () => {
  void it('agrees with an independent Gregorian calendar oracle on date-only input', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1900, max: 2200 }),
        fc.integer({ min: 0, max: 14 }),
        fc.integer({ min: 0, max: 33 }),
        (year, month, day) => {
          const text = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const expected = oracleIsRealDate(year, month, day);
          let accepted = true;
          try {
            parseIsoDateInput(text, 'f');
          } catch {
            accepted = false;
          }
          assert.strictEqual(accepted, expected, text);
        },
      ),
      { numRuns: 500 },
    );
  });

  void it('roundCapacity matches integer-cent rounding of the same value', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 2_400_000 }), (cents) => {
        assert.strictEqual(roundCapacity(cents / 100), cents / 100);
      }),
    );
  });
});
