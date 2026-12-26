import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import { AzureDevOpsError } from '../errors/index.ts';
import {
  DEFAULT_WORK_ITEM_BATCH_CONCURRENCY,
  DEFAULT_WORK_ITEM_BATCH_SIZE,
  fetchWorkItemBatches,
} from './work-item-batches.ts';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

void describe('fetchWorkItemBatches', () => {
  void test('returns an empty array without invoking fetchBatch when workItemIds is empty', async () => {
    const fetchBatch = mock.fn(() => Promise.resolve([]));
    const onBatchComplete = mock.fn();

    const result = await fetchWorkItemBatches([], fetchBatch, {
      onBatchComplete,
    });

    assert.deepStrictEqual(result, []);
    assert.strictEqual(fetchBatch.mock.callCount(), 0);
    assert.strictEqual(onBatchComplete.mock.callCount(), 0);
  });

  void test('chunks at 200 by default, overlaps up to concurrency 5, and preserves exact batch and item order', async () => {
    const totalBatches = 12;
    const ids = Array.from(
      { length: totalBatches * DEFAULT_WORK_ITEM_BATCH_SIZE },
      (_, i) => i + 1,
    );

    let inFlight = 0;
    let maxInFlight = 0;
    const batchSizes: number[] = [];

    const result = await fetchWorkItemBatches(ids, async (batch, index) => {
      batchSizes.push(batch.length);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Reverse delay so later batches in each wave finish earlier.
      await delay((totalBatches - index) * 2);
      inFlight -= 1;
      return batch.map((id) => ({ id }));
    });

    assert.strictEqual(batchSizes.length, totalBatches);
    assert.ok(
      batchSizes.every((size) => size === DEFAULT_WORK_ITEM_BATCH_SIZE),
    );
    assert.strictEqual(maxInFlight, DEFAULT_WORK_ITEM_BATCH_CONCURRENCY);
    assert.strictEqual(result.length, ids.length);
    assert.deepStrictEqual(
      result.map((item) => item.id),
      ids,
    );
  });

  void test('filters out null, undefined, and non-array batch responses', async () => {
    const ids = [1, 2, 3, 4, 5, 6];
    const replies: unknown[] = [
      [{ id: 1 }, null, undefined, { id: 2 }],
      null,
      'not-an-array',
    ];

    const result = await fetchWorkItemBatches<{ id: number }>(
      ids,
      (_batch, index) =>
        Promise.resolve(
          replies[index] as ({ id: number } | null | undefined)[] | null,
        ),
      { batchSize: 2 },
    );

    assert.deepStrictEqual(result, [{ id: 1 }, { id: 2 }]);
  });

  void test('reports monotonic onBatchComplete counts even when batches resolve out of order', async () => {
    const ids = [1, 2, 3, 4, 5, 6, 7, 8];
    const reported: Array<[number, number]> = [];
    const delays = [30, 5, 20, 1];

    await fetchWorkItemBatches(
      ids,
      async (batch, index) => {
        await delay(delays[index] ?? 0);
        return batch.map((id) => ({ id }));
      },
      {
        batchSize: 2,
        onBatchComplete: (completed, total) => {
          reported.push([completed, total]);
        },
      },
    );

    assert.deepStrictEqual(reported, [
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
  });

  void test('rejects before calling fetchBatch when AbortSignal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const fetchBatch = mock.fn(() => Promise.resolve([]));

    await assert.rejects(
      () => fetchWorkItemBatches([1, 2, 3], fetchBatch, { signal: ac.signal }),
      AzureDevOpsError,
    );
    assert.strictEqual(fetchBatch.mock.callCount(), 0);
  });

  void test('stops batch 2 from starting when AbortSignal aborts synchronously during batch 1', async () => {
    const ac = new AbortController();
    let batchCount = 0;

    await assert.rejects(
      () =>
        fetchWorkItemBatches(
          Array.from({ length: 205 }, (_, i) => i + 1),
          (batch) => {
            batchCount += 1;
            ac.abort();
            return Promise.resolve(batch.map((id) => ({ id })));
          },
          { signal: ac.signal },
        ),
      AzureDevOpsError,
    );
    assert.strictEqual(batchCount, 1);
  });

  void test('does not start queued batches after AbortSignal fires mid-flight', async () => {
    const ac = new AbortController();
    const startedBatches: number[] = [];

    await assert.rejects(
      () =>
        fetchWorkItemBatches(
          Array.from({ length: 20 }, (_, i) => i + 1),
          async (batch, index) => {
            startedBatches.push(index);
            await delay(10);
            if (index === 0) {
              ac.abort();
            }
            return batch.map((id) => ({ id }));
          },
          { batchSize: 2, concurrency: 3, signal: ac.signal },
        ),
      AzureDevOpsError,
    );

    // Only the initial concurrency window of 3 batches may have started.
    assert.ok(startedBatches.length <= 3);
    assert.ok(startedBatches.every((idx) => idx < 3));
  });

  void test('completes 5 batches of 200 items with 50ms latency in roughly 1 round-trip', async () => {
    const ids = Array.from({ length: 1000 }, (_, i) => i + 1);
    const start = performance.now();

    const result = await fetchWorkItemBatches(ids, async (batch) => {
      await delay(50);
      return batch.map((id) => ({ id }));
    });

    const elapsedMs = performance.now() - start;
    assert.strictEqual(result.length, 1000);
    assert.strictEqual(result[0]?.id, 1);
    assert.strictEqual(result[999]?.id, 1000);
    // Sequential execution would take >= 250ms; 5-way parallel completes near ~50ms.
    assert.ok(
      elapsedMs < 180,
      `Expected concurrent 5x50ms batches to complete well under 180ms, took ${Math.round(elapsedMs)}ms`,
    );
  });
});
