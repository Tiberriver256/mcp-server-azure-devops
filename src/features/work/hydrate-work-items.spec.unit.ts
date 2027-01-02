import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  MAX_WORK_ITEM_HYDRATION_BATCH_SIZE,
  hydrateWorkItems,
} from './hydrate-work-items.ts';

void describe('hydrateWorkItems', () => {
  void it('does not touch the work item API for an empty id list', async () => {
    const getWorkItemTrackingApi = mock.fn();
    const result = await hydrateWorkItems(
      { getWorkItemTrackingApi } as unknown as WebApi,
      [],
      'Demo',
    );
    assert.deepStrictEqual(result, []);
    assert.strictEqual(getWorkItemTrackingApi.mock.callCount(), 0);
  });

  void it('batches ids in groups of 200 and skips missing items and non-array replies', async () => {
    const ids = Array.from(
      { length: MAX_WORK_ITEM_HYDRATION_BATCH_SIZE + 5 },
      (_, i) => i + 1,
    );
    const replies: unknown[] = [
      [{ id: 1 }, undefined, { id: 3 }],
      'not-an-array',
    ];
    const getWorkItems = mock.fn((..._args: unknown[]) =>
      Promise.resolve(replies.shift()),
    );
    const connection = {
      getWorkItemTrackingApi: mock.fn(() => Promise.resolve({ getWorkItems })),
    } as unknown as WebApi;

    const result = await hydrateWorkItems(connection, ids, 'Demo', [
      'System.Title',
    ]);

    assert.deepStrictEqual(result, [{ id: 1 }, { id: 3 }]);
    assert.strictEqual(getWorkItems.mock.callCount(), 2);
    const firstBatch = getWorkItems.mock.calls[0]?.arguments[0];
    const secondBatch = getWorkItems.mock.calls[1]?.arguments[0];
    assert.ok(Array.isArray(firstBatch) && Array.isArray(secondBatch));
    assert.strictEqual(firstBatch.length, 200);
    assert.strictEqual(secondBatch.length, 5);
    assert.deepStrictEqual(getWorkItems.mock.calls[0]?.arguments[1], [
      'System.Title',
    ]);
    assert.strictEqual(getWorkItems.mock.calls[0]?.arguments[5], 'Demo');
  });

  void it('omits the field filter when fields is empty', async () => {
    const getWorkItems = mock.fn((..._args: unknown[]) => Promise.resolve([]));
    const connection = {
      getWorkItemTrackingApi: mock.fn(() => Promise.resolve({ getWorkItems })),
    } as unknown as WebApi;
    await hydrateWorkItems(connection, [9], 'Demo', []);
    assert.strictEqual(getWorkItems.mock.calls[0]?.arguments[1], undefined);
  });

  void it('fetches batches concurrently capped at 5 and preserves input batch order', async () => {
    const totalBatches = 7;
    const ids = Array.from(
      { length: totalBatches * MAX_WORK_ITEM_HYDRATION_BATCH_SIZE },
      (_, i) => i + 1,
    );
    let inFlight = 0;
    let maxInFlight = 0;

    const getWorkItems = mock.fn(async (batchIds: number[]) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const firstId = batchIds[0];
      assert.ok(firstId !== undefined);
      const batchIndex = Math.floor(
        (firstId - 1) / MAX_WORK_ITEM_HYDRATION_BATCH_SIZE,
      );
      await new Promise<void>((resolve) => {
        setTimeout(resolve, (totalBatches - batchIndex) * 5);
      });
      inFlight -= 1;
      return batchIds.map((id) => ({ id }));
    });
    const connection = {
      getWorkItemTrackingApi: mock.fn(() => Promise.resolve({ getWorkItems })),
    } as unknown as WebApi;

    const result = await hydrateWorkItems(connection, ids, 'Demo');

    assert.strictEqual(getWorkItems.mock.callCount(), totalBatches);
    assert.ok(
      maxInFlight > 1,
      `Expected concurrent batch fetches, but maxInFlight was ${maxInFlight}`,
    );
    assert.strictEqual(maxInFlight, 5);
    assert.deepStrictEqual(
      result.map((wi) => wi.id),
      ids,
    );
  });
});
