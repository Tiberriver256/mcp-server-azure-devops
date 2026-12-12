import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  compareText,
  parseIsoDateInput,
  parseIsoDateRange,
  roundCapacity,
  toIsoString,
  trimmedOrUndefined,
} from './planning-primitives.ts';

void describe('parseIsoDateInput', () => {
  void it('reads a calendar date as UTC midnight', () => {
    assert.strictEqual(
      parseIsoDateInput('2026-12-14', 'startDate').toISOString(),
      '2026-12-14T00:00:00.000Z',
    );
  });

  void it('accepts date-times with Z and numeric offsets and trims whitespace', () => {
    assert.strictEqual(
      parseIsoDateInput(' 2026-12-14T10:30:00Z ', 'f').toISOString(),
      '2026-12-14T10:30:00.000Z',
    );
    assert.strictEqual(
      parseIsoDateInput('2026-12-14T10:30:15.250+02:00', 'f').toISOString(),
      '2026-12-14T08:30:15.250Z',
    );
    assert.strictEqual(
      parseIsoDateInput('2026-12-14T10:30-05:00', 'f').toISOString(),
      '2026-12-14T15:30:00.000Z',
    );
  });

  void it('accepts a leap day only in leap years', () => {
    assert.strictEqual(
      parseIsoDateInput('2028-02-29', 'f').toISOString(),
      '2028-02-29T00:00:00.000Z',
    );
    assert.throws(
      () => parseIsoDateInput('2026-02-29', 'f'),
      AzureDevOpsValidationError,
    );
  });

  void it('rejects non-strings, free text, and local times without an offset', () => {
    for (const bad of [
      undefined,
      null,
      20261214,
      '',
      'tomorrow',
      '2026-12-14T10:30:00',
      '12/14/2026',
    ]) {
      assert.throws(
        () => parseIsoDateInput(bad, 'startDate'),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message.startsWith('Invalid startDate'),
        String(bad),
      );
    }
  });

  void it('rejects impossible calendar dates and clock times', () => {
    for (const bad of [
      '2026-13-01',
      '2026-00-10',
      '2026-04-31',
      '2026-12-00',
      '2026-12-14T25:00:00Z',
      '2026-12-14T10:61:00Z',
    ]) {
      assert.throws(
        () => parseIsoDateInput(bad, 'f'),
        /not a real calendar date or time/,
        bad,
      );
    }
  });
});

void describe('parseIsoDateRange', () => {
  void it('allows equal and ordered bounds', () => {
    const same = parseIsoDateRange('2026-12-14', '2026-12-14', 's', 'e');
    assert.strictEqual(same.start.getTime(), same.end.getTime());
    const ordered = parseIsoDateRange('2026-12-14', '2026-12-28', 's', 'e');
    assert.ok(ordered.start.getTime() < ordered.end.getTime());
  });

  void it('rejects a start after the end and names both fields', () => {
    assert.throws(
      () =>
        parseIsoDateRange(
          '2026-12-28',
          '2026-12-14',
          'startDate',
          'finishDate',
        ),
      /startDate \(2026-12-28T00:00:00.000Z\) must be on or before finishDate/,
    );
  });

  void it('reports the failing bound when one side is invalid', () => {
    assert.throws(
      () => parseIsoDateRange('nope', '2026-12-14', 's', 'e'),
      /Invalid s/,
    );
    assert.throws(
      () => parseIsoDateRange('2026-12-14', 'nope', 's', 'e'),
      /Invalid e/,
    );
  });
});

void describe('toIsoString', () => {
  void it('formats valid Dates and date strings', () => {
    assert.strictEqual(
      toIsoString(new Date('2026-12-14T00:00:00Z')),
      '2026-12-14T00:00:00.000Z',
    );
    assert.strictEqual(toIsoString('2026-12-14'), '2026-12-14T00:00:00.000Z');
  });

  void it('returns undefined for invalid or missing values', () => {
    for (const bad of [
      new Date('nope'),
      'nope',
      '   ',
      '',
      undefined,
      null,
      42,
    ]) {
      assert.strictEqual(toIsoString(bad), undefined, String(bad));
    }
  });
});

void describe('compareText, roundCapacity, trimmedOrUndefined', () => {
  void it('orders by code point and returns 0 for equal text', () => {
    assert.strictEqual(compareText('a', 'b'), -1);
    assert.strictEqual(compareText('b', 'a'), 1);
    assert.strictEqual(compareText('a', 'a'), 0);
    assert.strictEqual(compareText('Z', 'a'), -1);
  });

  void it('removes floating point noise from capacity sums', () => {
    assert.strictEqual(roundCapacity(0.1 + 0.2), 0.3);
    assert.strictEqual(roundCapacity(6), 6);
    assert.strictEqual(roundCapacity(1.1 * 3), 3.3);
  });

  void it('trims strings and drops blanks and non-strings', () => {
    assert.strictEqual(trimmedOrUndefined('  Sprint 1 '), 'Sprint 1');
    assert.strictEqual(trimmedOrUndefined('   '), undefined);
    assert.strictEqual(trimmedOrUndefined(7), undefined);
    assert.strictEqual(trimmedOrUndefined(undefined), undefined);
  });
});
