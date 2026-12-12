import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  BATCH_ERROR_POLICY_VALUES,
  BATCH_EXPAND_VALUES,
  DEFAULT_BATCH_UPDATE_CONCURRENCY,
  MAX_BATCH_GET_IDS,
  MAX_BATCH_UPDATE_CONCURRENCY,
  MAX_BATCH_UPDATE_ITEMS,
  describeBatchError,
  normalizeBatchIds,
  orderBatchResults,
  parseAsOf,
  planBatchGetRequest,
  planBatchUpdate,
  summarizeBatchUpdate,
} from './batch-work-items-core.ts';
import type {
  BatchUpdateItemInput,
  BatchUpdateItemResult,
} from './batch-work-items-core.ts';

function validationError(pattern: RegExp): (error: unknown) => boolean {
  return (error) =>
    error instanceof AzureDevOpsValidationError && pattern.test(error.message);
}

void describe('batch-work-items-core constants', () => {
  void it('exposes the documented limits', () => {
    assert.equal(MAX_BATCH_GET_IDS, 200);
    assert.equal(MAX_BATCH_UPDATE_ITEMS, 50);
    assert.equal(MAX_BATCH_UPDATE_CONCURRENCY, 5);
    assert.equal(DEFAULT_BATCH_UPDATE_CONCURRENCY, 5);
  });
});

void describe('normalizeBatchIds', () => {
  void it('keeps the first occurrence of duplicate IDs in order', () => {
    assert.deepEqual(normalizeBatchIds([3, 1, 3, 2, 1]), [3, 1, 2]);
  });

  void it('rejects non-integers', () => {
    assert.throws(
      () => normalizeBatchIds([1, 1.5]),
      validationError(/positive integers \(received 1\.5\)/),
    );
    assert.throws(
      () => normalizeBatchIds([Number.NaN]),
      validationError(/received NaN/),
    );
    assert.throws(
      () => normalizeBatchIds([Number.POSITIVE_INFINITY]),
      validationError(/received Infinity/),
    );
  });

  void it('rejects zero and negative IDs', () => {
    assert.throws(() => normalizeBatchIds([0]), validationError(/received 0/));
    assert.throws(
      () => normalizeBatchIds([5, -1]),
      validationError(/received -1/),
    );
  });

  void it('rejects an empty list', () => {
    assert.throws(
      () => normalizeBatchIds([]),
      validationError(/at least one ID/),
    );
  });

  void it('accepts exactly 200 distinct IDs', () => {
    const ids = Array.from({ length: 200 }, (_, i) => i + 1);
    assert.deepEqual(normalizeBatchIds(ids), ids);
  });

  void it('counts only distinct IDs against the limit', () => {
    const ids = Array.from({ length: 200 }, (_, i) => i + 1);
    assert.equal(normalizeBatchIds([...ids, ...ids]).length, 200);
  });

  void it('rejects more than 200 distinct IDs', () => {
    const ids = Array.from({ length: 201 }, (_, i) => i + 1);
    assert.throws(
      () => normalizeBatchIds(ids),
      validationError(/at most 200 distinct IDs \(received 201\)/),
    );
  });
});

void describe('parseAsOf', () => {
  void it('reads a date-only value as midnight UTC', () => {
    assert.equal(
      parseAsOf('2026-01-31').toISOString(),
      '2026-01-31T00:00:00.000Z',
    );
  });

  void it('reads a date-time without a zone as UTC', () => {
    assert.equal(
      parseAsOf('2026-01-31T12:34:56').toISOString(),
      '2026-01-31T12:34:56.000Z',
    );
    assert.equal(
      parseAsOf('2026-01-31T12:34').toISOString(),
      '2026-01-31T12:34:00.000Z',
    );
  });

  void it('honours Z and numeric offsets', () => {
    assert.equal(
      parseAsOf('2026-01-31T12:00:00Z').toISOString(),
      '2026-01-31T12:00:00.000Z',
    );
    assert.equal(
      parseAsOf('2026-01-31T12:00:00+02:00').toISOString(),
      '2026-01-31T10:00:00.000Z',
    );
    assert.equal(
      parseAsOf('2026-01-31T12:00-05:30').toISOString(),
      '2026-01-31T17:30:00.000Z',
    );
  });

  void it('accepts fractional seconds', () => {
    assert.equal(
      parseAsOf('2026-01-31T12:00:00.123Z').toISOString(),
      '2026-01-31T12:00:00.123Z',
    );
    assert.equal(
      parseAsOf('2026-01-31T12:00:00.5').toISOString(),
      '2026-01-31T12:00:00.500Z',
    );
  });

  void it('trims surrounding whitespace', () => {
    assert.equal(
      parseAsOf('  2026-01-31  ').toISOString(),
      '2026-01-31T00:00:00.000Z',
    );
  });

  void it('accepts leap days only in leap years', () => {
    assert.equal(
      parseAsOf('2024-02-29').toISOString(),
      '2024-02-29T00:00:00.000Z',
    );
    assert.equal(
      parseAsOf('2000-02-29').toISOString(),
      '2000-02-29T00:00:00.000Z',
    );
    assert.throws(
      () => parseAsOf('2026-02-29'),
      validationError(/asOf must be/),
    );
    assert.throws(
      () => parseAsOf('1900-02-29'),
      validationError(/asOf must be/),
    );
  });

  void it('accepts the last valid day of every month length', () => {
    assert.equal(
      parseAsOf('2026-04-30').toISOString(),
      '2026-04-30T00:00:00.000Z',
    );
    assert.equal(
      parseAsOf('2026-06-30').toISOString(),
      '2026-06-30T00:00:00.000Z',
    );
    assert.equal(
      parseAsOf('2026-09-30').toISOString(),
      '2026-09-30T00:00:00.000Z',
    );
    assert.equal(
      parseAsOf('2026-11-30').toISOString(),
      '2026-11-30T00:00:00.000Z',
    );
    assert.equal(
      parseAsOf('2026-12-31').toISOString(),
      '2026-12-31T00:00:00.000Z',
    );
    assert.equal(
      parseAsOf('2026-02-28').toISOString(),
      '2026-02-28T00:00:00.000Z',
    );
  });

  void it('rejects impossible calendar dates', () => {
    for (const bad of [
      '2026-02-31',
      '2026-04-31',
      '2026-06-31',
      '2026-09-31',
      '2026-11-31',
      '2026-01-32',
      '2026-01-00',
      '2026-00-10',
      '2026-13-01',
    ]) {
      assert.throws(() => parseAsOf(bad), validationError(/asOf must be/), bad);
    }
  });

  void it('rejects impossible times', () => {
    for (const bad of [
      '2026-01-01T24:00:00Z',
      '2026-01-01T24:00',
      '2026-01-01T23:60:00Z',
      '2026-01-01T23:59:60Z',
      '2026-01-01T23:59:60',
    ]) {
      assert.throws(() => parseAsOf(bad), validationError(/asOf must be/), bad);
    }
    assert.equal(
      parseAsOf('2026-01-01T23:59:59Z').toISOString(),
      '2026-01-01T23:59:59.000Z',
    );
  });

  void it('rejects garbage and partial ISO forms', () => {
    for (const bad of [
      '',
      '   ',
      'yesterday',
      '2026-1-1',
      '20260131',
      '2026-01-31T12',
      '2026-01-31 12:00:00',
      '2026-01-31T12:00:00+0200',
      '2026-01-31T12:00:00.Z',
      '2026-01-31Z',
      '2026-01-31T12:00:00.1234567890Z',
    ]) {
      assert.throws(() => parseAsOf(bad), validationError(/asOf must be/), bad);
    }
  });

  void it('rejects offsets that produce an Invalid Date', () => {
    assert.throws(
      () => parseAsOf('2026-01-01T00:00:00+99:99'),
      validationError(/asOf must be/),
    );
    assert.throws(
      () => parseAsOf('2026-01-01T00:00+24:00'),
      validationError(/asOf must be/),
    );
  });

  void it('quotes the original input in the error message', () => {
    assert.throws(
      () => parseAsOf(' nope '),
      validationError(/received ' nope '/),
    );
  });
});

void describe('planBatchGetRequest', () => {
  void it('applies defaults: omit error policy, no fields, no asOf, no expand', () => {
    assert.deepEqual(planBatchGetRequest({ ids: [2, 1, 2] }), {
      ids: [2, 1],
      errorPolicy: BATCH_ERROR_POLICY_VALUES.omit,
      errorPolicyName: 'omit',
    });
  });

  void it('maps an explicit error policy', () => {
    const plan = planBatchGetRequest({ ids: [1], errorPolicy: 'fail' });
    assert.equal(plan.errorPolicy, BATCH_ERROR_POLICY_VALUES.fail);
    assert.equal(plan.errorPolicyName, 'fail');
  });

  void it('trims, drops blanks, and dedupes fields in first-seen order', () => {
    const plan = planBatchGetRequest({
      ids: [1],
      fields: [' System.Title ', 'System.State', '', '   ', 'System.Title'],
    });
    assert.deepEqual(plan.fields, ['System.Title', 'System.State']);
  });

  void it('omits fields when only blank entries are supplied', () => {
    const plan = planBatchGetRequest({ ids: [1], fields: ['', ' '] });
    assert.equal('fields' in plan, false);
  });

  void it('rejects fields combined with a non-none expand', () => {
    for (const expand of ['relations', 'fields', 'links', 'all'] as const) {
      assert.throws(
        () =>
          planBatchGetRequest({ ids: [1], fields: ['System.Title'], expand }),
        validationError(/fields and expand cannot be combined/),
        expand,
      );
    }
  });

  void it("allows fields with expand 'none'", () => {
    const plan = planBatchGetRequest({
      ids: [1],
      fields: ['System.Title'],
      expand: 'none',
    });
    assert.deepEqual(plan.fields, ['System.Title']);
    assert.equal(plan.expand, BATCH_EXPAND_VALUES.none);
  });

  void it('allows expand without fields and maps its numeric value', () => {
    const plan = planBatchGetRequest({ ids: [1], expand: 'relations' });
    assert.equal(plan.expand, BATCH_EXPAND_VALUES.relations);
    assert.equal('fields' in plan, false);
  });

  void it('allows blank-only fields with an expand value', () => {
    const plan = planBatchGetRequest({
      ids: [1],
      fields: [' '],
      expand: 'all',
    });
    assert.equal(plan.expand, BATCH_EXPAND_VALUES.all);
  });

  void it('parses asOf into a Date', () => {
    const plan = planBatchGetRequest({ ids: [1], asOf: '2026-01-31' });
    assert.equal(plan.asOf?.toISOString(), '2026-01-31T00:00:00.000Z');
  });

  void it('propagates asOf and ID validation errors', () => {
    assert.throws(
      () => planBatchGetRequest({ ids: [1], asOf: '2026-02-31' }),
      validationError(/asOf must be/),
    );
    assert.throws(
      () => planBatchGetRequest({ ids: [] }),
      validationError(/at least one ID/),
    );
  });
});

void describe('orderBatchResults', () => {
  void it('returns items in requested order', () => {
    const result = orderBatchResults(
      [3, 1, 2],
      [{ id: 1 }, { id: 2 }, { id: 3 }],
    );
    assert.deepEqual(result.items, [{ id: 3 }, { id: 1 }, { id: 2 }]);
    assert.deepEqual(result.missingIds, []);
  });

  void it('reports IDs for null, undefined, and absent entries as missing', () => {
    const result = orderBatchResults(
      [1, 2, 3, 4],
      [{ id: 1 }, null, undefined, { id: 4 }],
    );
    assert.deepEqual(result.items, [{ id: 1 }, { id: 4 }]);
    assert.deepEqual(result.missingIds, [2, 3]);
  });

  void it('ignores items that were not requested', () => {
    const result = orderBatchResults([1], [{ id: 9 }, { id: 1 }]);
    assert.deepEqual(result.items, [{ id: 1 }]);
    assert.deepEqual(result.missingIds, []);
  });

  void it('ignores items without a numeric id', () => {
    const result = orderBatchResults([1], [{}, { id: undefined }, { id: 1 }]);
    assert.deepEqual(result.items, [{ id: 1 }]);
  });

  void it('keeps the first of duplicate returned items', () => {
    const first = { id: 1, tag: 'first' };
    const second = { id: 1, tag: 'second' };
    const result = orderBatchResults([1], [first, second]);
    assert.equal(result.items[0], first);
  });

  void it('repeats an item when the requested list repeats an ID', () => {
    const result = orderBatchResults([1, 1], [{ id: 1 }]);
    assert.deepEqual(result.items, [{ id: 1 }, { id: 1 }]);
  });

  void it('treats null and undefined input as no results', () => {
    assert.deepEqual(orderBatchResults([1, 2], undefined), {
      items: [],
      missingIds: [1, 2],
    });
    assert.deepEqual(orderBatchResults([1], null), {
      items: [],
      missingIds: [1],
    });
  });

  void it('handles an empty request', () => {
    assert.deepEqual(orderBatchResults([], [{ id: 1 }]), {
      items: [],
      missingIds: [],
    });
  });
});

void describe('planBatchUpdate', () => {
  const titleItem = (workItemId: number): BatchUpdateItemInput => ({
    workItemId,
    title: `t${workItemId}`,
  });

  void it('applies defaults: continueOnError true and concurrency 5', () => {
    const items = [titleItem(1), titleItem(2)];
    const plan = planBatchUpdate({ items });
    assert.deepEqual(plan, { items, continueOnError: true, concurrency: 5 });
    assert.notEqual(plan.items, items);
  });

  void it('keeps explicit continueOnError and concurrency', () => {
    const plan = planBatchUpdate({
      items: [titleItem(1)],
      continueOnError: false,
      concurrency: 1,
    });
    assert.equal(plan.continueOnError, false);
    assert.equal(plan.concurrency, 1);
  });

  void it('rejects an empty batch', () => {
    assert.throws(
      () => planBatchUpdate({ items: [] }),
      validationError(/at least one item/),
    );
  });

  void it('accepts 50 items and rejects 51', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => titleItem(i + 1));
    assert.equal(planBatchUpdate({ items: fifty }).items.length, 50);
    assert.throws(
      () => planBatchUpdate({ items: [...fifty, titleItem(51)] }),
      validationError(/at most 50 entries \(received 51\)/),
    );
  });

  void it('rejects concurrency outside 1..5 and non-integers', () => {
    for (const concurrency of [0, -1, 6, 1.5, Number.NaN]) {
      assert.throws(
        () => planBatchUpdate({ items: [titleItem(1)], concurrency }),
        validationError(/concurrency must be an integer between 1 and 5/),
        String(concurrency),
      );
    }
  });

  void it('accepts the concurrency bounds', () => {
    assert.equal(
      planBatchUpdate({ items: [titleItem(1)], concurrency: 1 }).concurrency,
      1,
    );
    assert.equal(
      planBatchUpdate({ items: [titleItem(1)], concurrency: 5 }).concurrency,
      5,
    );
  });

  void it('rejects invalid work item IDs with the item index', () => {
    for (const workItemId of [0, -3, 1.5, Number.NaN]) {
      assert.throws(
        () =>
          planBatchUpdate({
            items: [titleItem(1), { workItemId, title: 'x' }],
          }),
        validationError(/items\[1\]\.workItemId must be a positive integer/),
        String(workItemId),
      );
    }
  });

  void it('rejects duplicate work item IDs', () => {
    assert.throws(
      () =>
        planBatchUpdate({ items: [titleItem(7), titleItem(8), titleItem(7)] }),
      validationError(/items\[2\]\.workItemId 7 is duplicated/),
    );
  });

  void it('rejects an item with no update fields', () => {
    assert.throws(
      () => planBatchUpdate({ items: [titleItem(1), { workItemId: 2 }] }),
      validationError(
        /items\[1\] \(work item 2\) must include at least one field/,
      ),
    );
  });

  void it('rejects an item whose only options are empty tag lists', () => {
    assert.throws(
      () =>
        planBatchUpdate({
          items: [{ workItemId: 2, tagsToAdd: [], tagsToRemove: [] }],
        }),
      validationError(/must include at least one field/),
    );
  });

  void it('counts tag-only items as updates', () => {
    const items: BatchUpdateItemInput[] = [
      { workItemId: 1, tags: [] },
      { workItemId: 2, tagsToAdd: ['a'] },
      { workItemId: 3, tagsToRemove: ['b'] },
      { workItemId: 4, additionalFields: { 'Custom.X': 1 } },
    ];
    assert.equal(planBatchUpdate({ items }).items.length, 4);
  });
});

void describe('describeBatchError', () => {
  void it('returns the message of Error instances', () => {
    assert.equal(describeBatchError(new Error('boom')), 'boom');
    assert.equal(describeBatchError(new TypeError('bad')), 'bad');
  });

  void it('stringifies other values', () => {
    assert.equal(describeBatchError('text'), 'text');
    assert.equal(describeBatchError(42), '42');
    assert.equal(describeBatchError(null), 'null');
    assert.equal(describeBatchError(undefined), 'undefined');
  });
});

void describe('summarizeBatchUpdate', () => {
  void it('counts every status and keeps result order', () => {
    const results: BatchUpdateItemResult<string>[] = [
      { workItemId: 1, status: 'succeeded', workItem: 'w1' },
      { workItemId: 2, status: 'failed', error: 'nope' },
      { workItemId: 3, status: 'skipped', reason: 'earlier failure' },
      { workItemId: 4, status: 'succeeded', workItem: 'w4' },
      { workItemId: 5, status: 'skipped', reason: 'earlier failure' },
    ];
    const summary = summarizeBatchUpdate(results);
    assert.equal(summary.total, 5);
    assert.equal(summary.succeededCount, 2);
    assert.equal(summary.failedCount, 1);
    assert.equal(summary.skippedCount, 2);
    assert.deepEqual(summary.results, results);
    assert.notEqual(summary.results, results);
  });

  void it('handles an empty result list', () => {
    assert.deepEqual(summarizeBatchUpdate([]), {
      total: 0,
      succeededCount: 0,
      failedCount: 0,
      skippedCount: 0,
      results: [],
    });
  });
});
