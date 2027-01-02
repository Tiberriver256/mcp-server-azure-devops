import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  MAX_BATCH_GET_IDS,
  MAX_BATCH_UPDATE_ITEMS,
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

const idArb = fc.integer({ min: 1, max: 1000 });

void describe('batch-work-items-core property tests', () => {
  void it('normalizeBatchIds returns the distinct input IDs in first-seen order', async () => {
    await fc.assert(
      fc.property(fc.array(idArb, { minLength: 1, maxLength: 60 }), (ids) => {
        const result = normalizeBatchIds(ids);
        assert.deepEqual(result, [...new Set(ids)]);
      }),
      { numRuns: 150 },
    );
  });

  void it('normalizeBatchIds rejects any list containing a non-positive or non-integer ID', async () => {
    await fc.assert(
      fc.property(
        fc.array(idArb, { maxLength: 5 }),
        fc.oneof(
          fc.integer({ max: 0 }),
          fc.double({ noInteger: true, noNaN: true }),
          fc.constant(Number.NaN),
        ),
        fc.array(idArb, { maxLength: 5 }),
        (before, bad, after) => {
          assert.throws(
            () => normalizeBatchIds([...before, bad, ...after]),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('normalizeBatchIds enforces the distinct-ID cap', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 260 }), (count) => {
        const ids = Array.from({ length: count }, (_, i) => i + 1);
        if (count <= MAX_BATCH_GET_IDS) {
          assert.equal(normalizeBatchIds(ids).length, count);
        } else {
          assert.throws(
            () => normalizeBatchIds(ids),
            AzureDevOpsValidationError,
          );
        }
      }),
      { numRuns: 60 },
    );
  });

  void it('parseAsOf agrees with the Date.UTC reading of canonical timestamps', async () => {
    await fc.assert(
      fc.property(
        fc.date({
          min: new Date('1000-01-01T00:00:00.000Z'),
          max: new Date('9999-12-31T23:59:59.999Z'),
          noInvalidDate: true,
        }),
        (date) => {
          assert.equal(parseAsOf(date.toISOString()).getTime(), date.getTime());
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('parseAsOf treats a missing zone as UTC', async () => {
    await fc.assert(
      fc.property(
        fc.date({
          min: new Date('1000-01-01T00:00:00.000Z'),
          max: new Date('9999-12-31T23:59:59.000Z'),
          noInvalidDate: true,
        }),
        (date) => {
          const withoutZone = date.toISOString().slice(0, 19);
          assert.equal(
            parseAsOf(withoutZone).getTime(),
            Math.floor(date.getTime() / 1000) * 1000,
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('parseAsOf never returns an Invalid Date; it throws a validation error instead', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (input) => {
        try {
          assert.ok(!Number.isNaN(parseAsOf(input).getTime()));
        } catch (error) {
          assert.ok(error instanceof AzureDevOpsValidationError);
        }
      }),
      { numRuns: 150 },
    );
  });

  void it('planBatchGetRequest returns trimmed, unique, non-empty fields', async () => {
    await fc.assert(
      fc.property(
        fc.array(idArb, { minLength: 1, maxLength: 10 }),
        fc.array(fc.string({ maxLength: 6 }), { maxLength: 8 }),
        (ids, fields) => {
          const plan = planBatchGetRequest({ ids, fields, expand: 'none' });
          const planned = plan.fields ?? [];
          assert.equal(new Set(planned).size, planned.length);
          for (const f of planned) {
            assert.ok(f.length > 0);
            assert.equal(f, f.trim());
          }
          assert.equal(
            planned.length > 0,
            fields.some((f) => f.trim().length > 0),
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('orderBatchResults partitions requested IDs into items and missing IDs', async () => {
    await fc.assert(
      fc.property(
        fc.array(idArb, { maxLength: 15 }),
        fc.array(fc.option(fc.record({ id: idArb }), { nil: undefined }), {
          maxLength: 15,
        }),
        (requested, returned) => {
          const { items, missingIds } = orderBatchResults(requested, returned);
          assert.equal(items.length + missingIds.length, requested.length);
          assert.deepEqual(
            items.map((i) => i.id),
            requested.filter((id) => !missingIds.includes(id)),
          );
          const returnedIds = new Set(returned.map((r) => r?.id));
          for (const id of missingIds) {
            assert.ok(!returnedIds.has(id));
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('planBatchUpdate accepts any unique-ID batch of title updates up to the cap', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(idArb, {
          minLength: 1,
          maxLength: MAX_BATCH_UPDATE_ITEMS,
        }),
        fc.integer({ min: 1, max: 5 }),
        fc.boolean(),
        (ids, concurrency, continueOnError) => {
          const items = ids.map((workItemId) => ({ workItemId, title: 't' }));
          const plan = planBatchUpdate({ items, concurrency, continueOnError });
          assert.deepEqual(plan, { items, concurrency, continueOnError });
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('planBatchUpdate rejects any batch with a repeated work item ID', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(idArb, { minLength: 1, maxLength: 10 }),
        fc.nat(),
        (ids, pick) => {
          const dup = ids[pick % ids.length];
          assert.ok(dup !== undefined);
          const items: BatchUpdateItemInput[] = [...ids, dup].map(
            (workItemId) => ({
              workItemId,
              title: 't',
            }),
          );
          assert.throws(
            () => planBatchUpdate({ items }),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('summarizeBatchUpdate counts partition the results', async () => {
    const resultArb: fc.Arbitrary<BatchUpdateItemResult<number>> = fc.oneof(
      fc.record({
        workItemId: idArb,
        status: fc.constant('succeeded' as const),
        workItem: fc.integer(),
      }),
      fc.record({
        workItemId: idArb,
        status: fc.constant('failed' as const),
        error: fc.string({ maxLength: 5 }),
      }),
      fc.record({
        workItemId: idArb,
        status: fc.constant('skipped' as const),
        reason: fc.string({ maxLength: 5 }),
      }),
    );
    await fc.assert(
      fc.property(fc.array(resultArb, { maxLength: 20 }), (results) => {
        const s = summarizeBatchUpdate(results);
        assert.equal(s.total, results.length);
        assert.equal(
          s.succeededCount + s.failedCount + s.skippedCount,
          s.total,
        );
        assert.deepEqual(s.results, results);
      }),
      { numRuns: 100 },
    );
  });
});
