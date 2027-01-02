import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  WorkItemErrorPolicy,
  WorkItemExpand,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  BATCH_ERROR_POLICY_VALUES,
  BATCH_EXPAND_VALUES,
  orderBatchResults,
  parseAsOf,
} from './batch-work-items-core.ts';

/**
 * Independent oracle for `parseAsOf`. Returns the expected epoch milliseconds
 * or `null` when the input must be rejected. Uses a strict named-group regex
 * and a `Date.UTC` round-trip check instead of the implementation's
 * days-in-month table.
 */
function oracleParseAsOf(input: string): number | null {
  const m =
    /^(?<y>\d{4})-(?<mo>\d{2})-(?<d>\d{2})(?:T(?<h>\d{2}):(?<mi>\d{2})(?::(?<s>\d{2})(?:\.(?<f>\d{1,9}))?)?(?<z>Z|[+-]\d{2}:\d{2})?)?$/.exec(
      input.trim(),
    );
  if (!m?.groups) {
    return null;
  }
  const g = m.groups as Record<string, string | undefined>;
  const [y, mo, d] = [Number(g['y']), Number(g['mo']), Number(g['d'])];
  const [h, mi, s] = [
    Number(g['h'] ?? 0),
    Number(g['mi'] ?? 0),
    Number(g['s'] ?? 0),
  ];
  const ms = Number((g['f'] ?? '0').padEnd(3, '0').slice(0, 3));
  if (h > 23 || mi > 59 || s > 59) {
    return null;
  }
  const roundTrip = new Date(0);
  roundTrip.setUTCFullYear(y, mo - 1, d);
  roundTrip.setUTCHours(h, mi, s, ms);
  const utc = roundTrip.getTime();
  if (
    roundTrip.getUTCFullYear() !== y ||
    roundTrip.getUTCMonth() !== mo - 1 ||
    roundTrip.getUTCDate() !== d
  ) {
    return null;
  }
  let offsetMinutes = 0;
  if (g['z'] !== undefined && g['z'] !== 'Z') {
    const sign = g['z'].startsWith('-') ? -1 : 1;
    const oh = Number(g['z'].slice(1, 3));
    const om = Number(g['z'].slice(4, 6));
    if (oh > 23 || om > 59) {
      return null;
    }
    offsetMinutes = sign * (oh * 60 + om);
  }
  return utc - offsetMinutes * 60_000;
}

const two = (n: number): string => String(n).padStart(2, '0');

const dateTimeStringArb = fc
  .record({
    y: fc.integer({ min: 1000, max: 9999 }),
    mo: fc.integer({ min: 0, max: 14 }),
    d: fc.integer({ min: 0, max: 33 }),
    time: fc.option(
      fc.record({
        h: fc.integer({ min: 0, max: 25 }),
        mi: fc.integer({ min: 0, max: 61 }),
        sec: fc.option(
          fc.record({
            s: fc.integer({ min: 0, max: 61 }),
            frac: fc.option(fc.stringMatching(/^[0-9]{1,9}$/), {
              nil: undefined,
            }),
          }),
          { nil: undefined },
        ),
        zone: fc.option(
          fc.oneof(
            fc.constant('Z'),
            fc
              .record({
                sign: fc.constantFrom('+', '-'),
                h: fc.integer({ min: 0, max: 23 }),
                mi: fc.integer({ min: 0, max: 59 }),
              })
              .map((z) => `${z.sign}${two(z.h)}:${two(z.mi)}`),
          ),
          { nil: undefined },
        ),
      }),
      { nil: undefined },
    ),
    pad: fc.constantFrom('', ' ', '\t'),
  })
  .map((p) => {
    let text = `${String(p.y).padStart(4, '0')}-${two(p.mo)}-${two(p.d)}`;
    if (p.time) {
      text += `T${two(p.time.h)}:${two(p.time.mi)}`;
      if (p.time.sec) {
        text += `:${two(p.time.sec.s)}`;
        if (p.time.sec.frac !== undefined) {
          text += `.${p.time.sec.frac}`;
        }
      }
      text += p.time.zone ?? '';
    }
    return `${p.pad}${text}${p.pad}`;
  });

const mutatedStringArb = fc
  .tuple(dateTimeStringArb, fc.nat(30), fc.string({ maxLength: 2 }))
  .map(([text, at, junk]) => text.slice(0, at) + junk + text.slice(at + 1));

void describe('batch-work-items-core differential tests', () => {
  void it('BATCH_EXPAND_VALUES matches the SDK WorkItemExpand enum', () => {
    assert.deepEqual(BATCH_EXPAND_VALUES, {
      none: WorkItemExpand.None,
      relations: WorkItemExpand.Relations,
      fields: WorkItemExpand.Fields,
      links: WorkItemExpand.Links,
      all: WorkItemExpand.All,
    });
  });

  void it('BATCH_ERROR_POLICY_VALUES matches the SDK WorkItemErrorPolicy enum', () => {
    assert.deepEqual(BATCH_ERROR_POLICY_VALUES, {
      fail: WorkItemErrorPolicy.Fail,
      omit: WorkItemErrorPolicy.Omit,
    });
  });

  void it('parseAsOf matches the strict-regex and Date.UTC oracle on generated strings', async () => {
    await fc.assert(
      fc.property(dateTimeStringArb, (input) => {
        const expected = oracleParseAsOf(input);
        if (expected === null) {
          assert.throws(
            () => parseAsOf(input),
            AzureDevOpsValidationError,
            input,
          );
        } else {
          assert.equal(parseAsOf(input).getTime(), expected, input);
        }
      }),
      { numRuns: 150 },
    );
  });

  void it('parseAsOf matches the oracle on mutated strings', async () => {
    await fc.assert(
      fc.property(mutatedStringArb, (input) => {
        const expected = oracleParseAsOf(input);
        if (expected === null) {
          assert.throws(
            () => parseAsOf(input),
            AzureDevOpsValidationError,
            input,
          );
        } else {
          assert.equal(parseAsOf(input).getTime(), expected, input);
        }
      }),
      { numRuns: 150 },
    );
  });

  void it('parseAsOf matches the oracle on fixed edge cases', () => {
    const cases = [
      '2026-02-31',
      '2024-02-29',
      '1900-02-29',
      '2000-02-29',
      '2026-01-01T24:00:00Z',
      '2026-01-01T23:60',
      '2026-01-01T00:00:00+99:99',
      '2026-01-01T00:00:00.123456789-23:59',
      '2026-12-31T23:59:59+23:59',
    ];
    for (const input of cases) {
      const expected = oracleParseAsOf(input);
      if (expected === null) {
        assert.throws(
          () => parseAsOf(input),
          AzureDevOpsValidationError,
          input,
        );
      } else {
        assert.equal(parseAsOf(input).getTime(), expected, input);
      }
    }
  });

  void it('orderBatchResults matches a naive find-based oracle', async () => {
    type Row = { id?: number; tag: number };
    const rowArb = fc.option(
      fc.record(
        { id: fc.integer({ min: 1, max: 8 }), tag: fc.nat() },
        { requiredKeys: ['tag'] },
      ),
      { nil: undefined },
    );
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 8 }), { maxLength: 12 }),
        fc.oneof(
          fc.constant(null),
          fc.constant(undefined),
          fc.array(fc.oneof(rowArb, fc.constant(null)), { maxLength: 12 }),
        ),
        (requested, returned) => {
          const rows: ReadonlyArray<Row | null | undefined> = returned ?? [];
          const expectedItems: Row[] = [];
          const expectedMissing: number[] = [];
          for (const id of requested) {
            const found = rows.find(
              (r) => r !== null && r !== undefined && r.id === id,
            );
            if (found) {
              expectedItems.push(found);
            } else {
              expectedMissing.push(id);
            }
          }
          const actual = orderBatchResults<Row>(requested, returned);
          assert.deepEqual(actual.items, expectedItems);
          for (const [i, item] of actual.items.entries()) {
            assert.equal(item, expectedItems[i]);
          }
          assert.deepEqual(actual.missingIds, expectedMissing);
        },
      ),
      { numRuns: 150 },
    );
  });
});
