import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { AzureDevOpsError } from '../../shared/errors/index.ts';
import { BATCH_ERROR_POLICY_VALUES } from './batch-work-items-core.ts';
import {
  DEFAULT_WORK_ITEM_HYDRATION_CONCURRENCY,
  hydrateWorkItemBatches,
} from './hydrate-work-items.ts';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

void describe('hydrateWorkItemBatches', () => {
  void it('returns empty array without calling fetcher when workItemIds is empty', async () => {
    const getWorkItems = mock.fn(() => Promise.resolve([]));
    const result = await hydrateWorkItemBatches({
      witApi: { getWorkItems },
      mode: 'getWorkItems',
      workItemIds: [],
    });

    assert.deepStrictEqual(result, []);
    assert.strictEqual(getWorkItems.mock.callCount(), 0);
  });

  void it('supports getWorkItems mode with and without projectId and filters undefined/null/non-array replies', async () => {
    const replies: unknown[] = [
      [{ id: 1 }, undefined, null, { id: 2 }],
      'not-an-array',
    ];
    const getWorkItems = mock.fn((..._args: unknown[]) =>
      Promise.resolve(replies.shift() as WorkItem[]),
    );

    const withProject = await hydrateWorkItemBatches({
      witApi: { getWorkItems },
      mode: 'getWorkItems',
      workItemIds: [1, 2, 3],
      batchSize: 2,
      concurrency: 1,
      fields: ['System.Title'],
      projectId: 'Demo',
    });

    assert.deepStrictEqual(withProject, [{ id: 1 }, { id: 2 }]);
    assert.strictEqual(getWorkItems.mock.callCount(), 2);
    assert.strictEqual(getWorkItems.mock.calls[0]?.arguments.length, 6);
    assert.deepStrictEqual(getWorkItems.mock.calls[0]?.arguments[1], [
      'System.Title',
    ]);
    assert.strictEqual(getWorkItems.mock.calls[0]?.arguments[5], 'Demo');

    const getWorkItemsNoProject = mock.fn((..._args: unknown[]) =>
      Promise.resolve([{ id: 10 }] as WorkItem[]),
    );
    await hydrateWorkItemBatches({
      witApi: { getWorkItems: getWorkItemsNoProject },
      mode: 'getWorkItems',
      workItemIds: [10],
      fields: [],
    });
    assert.strictEqual(
      getWorkItemsNoProject.mock.calls[0]?.arguments.length,
      4,
    );
    assert.strictEqual(
      getWorkItemsNoProject.mock.calls[0]?.arguments[1],
      undefined,
    );
  });

  void it('supports getWorkItemsBatch mode with omit errorPolicy by default', async () => {
    const getWorkItemsBatch = mock.fn((..._args: unknown[]) =>
      Promise.resolve([{ id: 7 }, null, undefined] as unknown as WorkItem[]),
    );

    const result = await hydrateWorkItemBatches({
      witApi: { getWorkItemsBatch },
      mode: 'getWorkItemsBatch',
      workItemIds: [7, 8],
      fields: ['System.Id', 'System.Title'],
      projectId: 'DemoProject',
    });

    assert.deepStrictEqual(result, [{ id: 7 }]);
    assert.strictEqual(getWorkItemsBatch.mock.callCount(), 1);
    assert.deepStrictEqual(getWorkItemsBatch.mock.calls[0]?.arguments, [
      {
        ids: [7, 8],
        fields: ['System.Id', 'System.Title'],
        errorPolicy: BATCH_ERROR_POLICY_VALUES.omit,
      },
      'DemoProject',
    ]);
  });

  void it('executes batches concurrently within the configured bound (regression against sequential awaiting)', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const ids = Array.from({ length: 1600 }, (_, i) => i + 1); // 8 batches of 200

    const result = await hydrateWorkItemBatches({
      workItemIds: ids,
      concurrency: 4,
      fetchBatch: async (batchIds) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await delay(20);
        inFlight -= 1;
        return batchIds.map((id) => ({ id }));
      },
    });

    assert.strictEqual(result.length, 1600);
    assert.ok(
      maxInFlight > 1,
      `Expected parallel batch execution (maxInFlight > 1), got ${maxInFlight}`,
    );
    assert.ok(
      maxInFlight <= 4,
      `Expected concurrency bounded at 4, got ${maxInFlight}`,
    );
    assert.strictEqual(DEFAULT_WORK_ITEM_HYDRATION_CONCURRENCY, 5);
  });

  void it('preserves deterministic batch order and emits monotonic progress when batches complete out of order', async () => {
    const ids = [1, 2, 3, 4, 5, 6]; // 3 batches of 2
    const delaysByFirstId: Record<number, number> = {
      1: 45, // batch 0 finishes last
      3: 20, // batch 1 finishes second
      5: 5, // batch 2 finishes first
    };
    const progressEvents: Array<{
      progress: number;
      total: number | undefined;
      message: string | undefined;
    }> = [];

    const result = await hydrateWorkItemBatches({
      workItemIds: ids,
      batchSize: 2,
      concurrency: 3,
      execution: {
        reportProgress: async (progress, total, message) => {
          progressEvents.push({ progress, total, message });
        },
      },
      fetchBatch: async (batchIds) => {
        await delay(delaysByFirstId[batchIds[0]] ?? 0);
        return batchIds.map((id) => ({ id }));
      },
    });

    assert.deepStrictEqual(
      result.map((item) => item.id),
      [1, 2, 3, 4, 5, 6],
    );
    assert.deepStrictEqual(progressEvents, [
      { progress: 1, total: 3, message: 'Fetched work item batch 1 of 3' },
      { progress: 2, total: 3, message: 'Fetched work item batch 2 of 3' },
      { progress: 3, total: 3, message: 'Fetched work item batch 3 of 3' },
    ]);
  });

  void it('honors pre-aborted and mid-execution AbortSignal without launching remaining batches', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const preAbortedFetcher = mock.fn(async () => []);

    await assert.rejects(
      () =>
        hydrateWorkItemBatches({
          workItemIds: [1, 2],
          execution: { signal: preAborted.signal },
          fetchBatch: preAbortedFetcher,
        }),
      AzureDevOpsError,
    );
    assert.strictEqual(preAbortedFetcher.mock.callCount(), 0);

    const midAbort = new AbortController();
    let launched = 0;
    await assert.rejects(
      () =>
        hydrateWorkItemBatches({
          workItemIds: [1, 2, 3, 4, 5, 6, 7, 8],
          batchSize: 2,
          concurrency: 2,
          execution: { signal: midAbort.signal },
          fetchBatch: async (batchIds) => {
            launched += 1;
            await delay(10);
            midAbort.abort();
            return batchIds.map((id) => ({ id }));
          },
        }),
      AzureDevOpsError,
    );
    assert.ok(
      launched <= 2,
      `Expected remaining queued batches not to launch after abort, launched ${launched}`,
    );
  });
});
