import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../errors/azure-devops-errors.ts';
import {
  asNonEmptyString,
  isDate,
  isDateLike,
  normalizeIdentityRef,
  normalizeUniqueStrings,
  parseIsoDate,
  parseIsoDateString,
  summarizeIdentity,
  toIsoDateStringPreservingRaw,
  validateOffsetPagination,
} from './ado-normalization.ts';

void describe('ado-normalization unit tests', () => {
  void describe('asNonEmptyString', () => {
    void it('returns trimmed string for non-empty strings', () => {
      assert.strictEqual(asNonEmptyString('hello'), 'hello');
      assert.strictEqual(asNonEmptyString('  hello world  '), 'hello world');
      assert.strictEqual(asNonEmptyString('\t\nvalue\r\n'), 'value');
    });

    void it('returns undefined for empty, whitespace, and non-string values', () => {
      for (const value of [
        '',
        '   ',
        '\t\n',
        undefined,
        null,
        0,
        42,
        true,
        false,
        {},
        [],
      ]) {
        assert.strictEqual(asNonEmptyString(value), undefined);
      }
    });
  });

  void describe('normalizeUniqueStrings', () => {
    void it('returns a fresh empty array for undefined, empty, or whitespace-only inputs', () => {
      const fromUndefined = normalizeUniqueStrings(undefined);
      const fromEmpty = normalizeUniqueStrings([]);
      assert.deepStrictEqual(fromUndefined, []);
      assert.deepStrictEqual(fromEmpty, []);
      assert.notStrictEqual(fromUndefined, fromEmpty);
      assert.deepStrictEqual(normalizeUniqueStrings(['', '   ', '\t\r\n']), []);
    });

    void it('trims leading and trailing whitespace and skips blank entries', () => {
      assert.deepStrictEqual(
        normalizeUniqueStrings(['  Alpha  ', '', '\tBeta\n', '   ', 'Gamma ']),
        ['Alpha', 'Beta', 'Gamma'],
      );
    });

    void it('deduplicates case-insensitively while preserving first-seen casing and order', () => {
      const input = [
        '  Tag-One ',
        'tag-one',
        'TAG-ONE',
        'Beta',
        '  beta  ',
        'Gamma',
        'gamma',
        'Alpha',
      ];
      const snapshot = [...input];

      assert.deepStrictEqual(normalizeUniqueStrings(input), [
        'Tag-One',
        'Beta',
        'Gamma',
        'Alpha',
      ]);
      assert.deepStrictEqual(input, snapshot);
    });
  });

  void describe('isDate and toIsoDateStringPreservingRaw', () => {
    void it('identifies Date instances and rejects non-Date values', () => {
      assert.strictEqual(isDate(new Date('2026-01-15T12:00:00Z')), true);
      assert.strictEqual(isDate(new Date('invalid')), true);
      assert.strictEqual(isDate('2026-01-15T12:00:00Z'), false);
      assert.strictEqual(isDate(null), false);
      assert.strictEqual(isDate(undefined), false);
      assert.strictEqual(
        isDate({ getTime: () => 0, toISOString: () => '' }),
        false,
      );
    });

    void it('preserves trimmed raw strings without re-parsing and formats valid Date instances', () => {
      assert.strictEqual(
        toIsoDateStringPreservingRaw('  2026-01-15T12:00:00+02:00  '),
        '2026-01-15T12:00:00+02:00',
      );
      assert.strictEqual(
        toIsoDateStringPreservingRaw('  not-a-date-but-raw  '),
        'not-a-date-but-raw',
      );
      assert.strictEqual(
        toIsoDateStringPreservingRaw(new Date('2026-01-15T12:34:56.789Z')),
        '2026-01-15T12:34:56.789Z',
      );
    });

    void it('returns undefined for empty/whitespace strings, invalid Date, and nullish values', () => {
      assert.strictEqual(toIsoDateStringPreservingRaw(''), undefined);
      assert.strictEqual(toIsoDateStringPreservingRaw('   '), undefined);
      assert.strictEqual(
        toIsoDateStringPreservingRaw(new Date('not-a-date')),
        undefined,
      );
      assert.strictEqual(toIsoDateStringPreservingRaw(null), undefined);
      assert.strictEqual(toIsoDateStringPreservingRaw(undefined), undefined);
    });
  });

  void describe('isDateLike, parseIsoDate, and parseIsoDateString', () => {
    void it('identifies Date and custom date-like objects', () => {
      assert.strictEqual(isDateLike(new Date('2026-01-15T00:00:00Z')), true);
      assert.strictEqual(
        isDateLike({
          getTime: () => 0,
          toISOString: () => '1970-01-01T00:00:00.000Z',
        }),
        true,
      );
      assert.strictEqual(isDateLike(null), false);
      assert.strictEqual(isDateLike(undefined), false);
      assert.strictEqual(isDateLike('2026-01-15T00:00:00Z'), false);
      assert.strictEqual(isDateLike({ getTime: () => 0 }), false);
      assert.strictEqual(isDateLike({ toISOString: () => '' }), false);
    });

    void it('normalizes valid Date, date-like, and parseable strings via parseIsoDate', () => {
      assert.strictEqual(
        parseIsoDate(new Date('2026-01-15T12:00:00Z')),
        '2026-01-15T12:00:00.000Z',
      );
      assert.strictEqual(
        parseIsoDate({
          getTime: () => 1_700_000_000_000,
          toISOString: () => '2023-11-14T22:13:20.000Z',
        }),
        '2023-11-14T22:13:20.000Z',
      );
      assert.strictEqual(
        parseIsoDate('  2026-01-15T14:00:00+02:00  '),
        '2026-01-15T12:00:00.000Z',
      );
    });

    void it('returns undefined from parseIsoDate for invalid dates, empty strings, and non-date values', () => {
      for (const value of [
        '',
        '   ',
        'not-a-date',
        new Date('invalid'),
        { getTime: () => Number.NaN, toISOString: () => 'invalid' },
        { getTime: () => Number.POSITIVE_INFINITY, toISOString: () => 'inf' },
        null,
        undefined,
        12345,
        {},
        [],
      ]) {
        assert.strictEqual(parseIsoDate(value), undefined);
      }
    });

    void it('parses only strings in parseIsoDateString and rejects Date instances', () => {
      assert.strictEqual(
        parseIsoDateString('  2026-01-15T14:00:00+02:00  '),
        '2026-01-15T12:00:00.000Z',
      );
      assert.strictEqual(
        parseIsoDateString(new Date('2026-01-15T12:00:00Z')),
        undefined,
      );
      assert.strictEqual(parseIsoDateString(''), undefined);
      assert.strictEqual(parseIsoDateString('   '), undefined);
      assert.strictEqual(parseIsoDateString('not-a-date'), undefined);
      assert.strictEqual(parseIsoDateString(null), undefined);
      assert.strictEqual(parseIsoDateString(undefined), undefined);
    });
  });

  void describe('normalizeIdentityRef and summarizeIdentity', () => {
    void it('preserves untrimmed truthy fields in normalizeIdentityRef', () => {
      assert.deepStrictEqual(
        normalizeIdentityRef({
          id: '  u1  ',
          displayName: '  Alice  ',
          uniqueName: 'alice@example.com',
        }),
        {
          id: '  u1  ',
          displayName: '  Alice  ',
          uniqueName: 'alice@example.com',
        },
      );
      assert.deepStrictEqual(normalizeIdentityRef({ displayName: '   ' }), {
        displayName: '   ',
      });
      assert.strictEqual(normalizeIdentityRef(undefined), undefined);
      assert.strictEqual(normalizeIdentityRef(null), undefined);
      assert.strictEqual(normalizeIdentityRef({}), undefined);
      assert.strictEqual(
        normalizeIdentityRef({ id: '', displayName: '', uniqueName: '' }),
        undefined,
      );
    });

    void it('trims fields and rejects non-records or whitespace-only records in summarizeIdentity', () => {
      assert.deepStrictEqual(
        summarizeIdentity({
          id: '  u1  ',
          displayName: '  Alice  ',
          uniqueName: '  alice@example.com  ',
        }),
        {
          id: 'u1',
          displayName: 'Alice',
          uniqueName: 'alice@example.com',
        },
      );
      assert.deepStrictEqual(
        summarizeIdentity({
          id: '   ',
          displayName: 'Alice',
          uniqueName: 123,
        }),
        { displayName: 'Alice' },
      );

      for (const value of [
        undefined,
        null,
        'alice',
        42,
        true,
        [],
        ['u1'],
        {},
        { id: '', displayName: '   ', uniqueName: '\t' },
        { id: 1, displayName: null, uniqueName: false },
      ]) {
        assert.strictEqual(summarizeIdentity(value), undefined);
      }
    });
  });

  void describe('validateOffsetPagination', () => {
    const bounds = { defaultTop: 25, maxTop: 100 } as const;

    void it('applies defaults and accepts boundary values', () => {
      assert.deepStrictEqual(
        validateOffsetPagination(undefined, undefined, bounds),
        { top: 25, skip: 0 },
      );
      assert.deepStrictEqual(validateOffsetPagination(1, 0, bounds), {
        top: 1,
        skip: 0,
      });
      assert.deepStrictEqual(validateOffsetPagination(100, 50, bounds), {
        top: 100,
        skip: 50,
      });
      assert.deepStrictEqual(
        validateOffsetPagination(undefined, 10, {
          defaultTop: 50,
          maxTop: 200,
        }),
        { top: 50, skip: 10 },
      );
    });

    void it('throws AzureDevOpsValidationError with exact message for invalid top', () => {
      for (const invalidTop of [
        0,
        -1,
        101,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ]) {
        assert.throws(
          () => validateOffsetPagination(invalidTop, 0, bounds),
          (error: unknown) => {
            if (!(error instanceof AzureDevOpsValidationError)) {
              return false;
            }
            assert.strictEqual(
              error.message,
              `Invalid top value '${invalidTop}'. Must be an integer between 1 and 100.`,
            );
            return true;
          },
        );
      }
    });

    void it('throws AzureDevOpsValidationError with exact message for invalid skip', () => {
      for (const invalidSkip of [
        -1,
        -100,
        2.5,
        Number.NaN,
        Number.NEGATIVE_INFINITY,
      ]) {
        assert.throws(
          () => validateOffsetPagination(10, invalidSkip, bounds),
          (error: unknown) => {
            if (!(error instanceof AzureDevOpsValidationError)) {
              return false;
            }
            assert.strictEqual(
              error.message,
              `Invalid skip value '${invalidSkip}'. Must be a non-negative integer.`,
            );
            return true;
          },
        );
      }
    });
  });
});
