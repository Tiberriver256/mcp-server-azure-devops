import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { validateIterationName } from './iteration-core.ts';

const DOCUMENTED_FORBIDDEN = '\\/:*?"<>|#$&+';

function oracleAccepts(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 255) {
    return false;
  }
  if (trimmed === '.' || trimmed === '..') {
    return false;
  }
  for (const character of trimmed) {
    const code = character.codePointAt(0) ?? 0;
    if (
      DOCUMENTED_FORBIDDEN.includes(character) ||
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f)
    ) {
      return false;
    }
  }
  return !/^(prn|aux|nul|con|com([1-9]|10)|lpt[1-9])$/i.test(trimmed);
}

void describe('iteration-core differential tests', () => {
  void it('agrees with a character-by-character reference of the documented naming rules', async () => {
    await fc.assert(
      fc.property(
        fc.string({
          unit: fc.oneof(
            fc.constantFrom(
              ...DOCUMENTED_FORBIDDEN.split(''),
              '\u0001',
              '\u0085',
              ' ',
              '.',
            ),
            fc.string({ minLength: 1, maxLength: 1 }),
          ),
          maxLength: 12,
        }),
        (name) => {
          let accepted = true;
          try {
            validateIterationName(name);
          } catch {
            accepted = false;
          }
          assert.strictEqual(
            accepted,
            oracleAccepts(name),
            JSON.stringify(name),
          );
        },
      ),
      { numRuns: 500 },
    );
  });
});
