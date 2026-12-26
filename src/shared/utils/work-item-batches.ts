import { throwIfAborted } from '../session/azure-devops-session.ts';
import { mapWithConcurrency } from './concurrency.ts';

/**
 * Azure DevOps work item batch APIs (`getWorkItems` and `getWorkItemsBatch`)
 * accept at most 200 IDs per request.
 */
export const DEFAULT_WORK_ITEM_BATCH_SIZE = 200;

/**
 * Default maximum number of concurrent work item batch requests in flight.
 */
export const DEFAULT_WORK_ITEM_BATCH_CONCURRENCY = 5;

export interface FetchWorkItemBatchesOptions {
  readonly batchSize?: number;
  readonly concurrency?: number;
  readonly signal?: AbortSignal;
  readonly onBatchComplete?: (
    completedBatches: number,
    totalBatches: number,
  ) => Promise<void> | void;
}

function isBatchArray<T>(
  value: readonly (T | null | undefined)[] | null | undefined,
): value is readonly (T | null | undefined)[] {
  return Array.isArray(value);
}

/**
 * Splits `workItemIds` into chunks of at most `batchSize` (default 200) and
 * executes `fetchBatch` with bounded concurrency (default 5).
 *
 * Preserves exact batch and item ordering in the returned array, filters out
 * `null`, `undefined`, and non-array batch responses, enforces `AbortSignal`
 * cancellation before and after each batch call, and invokes `onBatchComplete`
 * with a monotonic completed-batch count from `1` to `totalBatches`.
 */
export async function fetchWorkItemBatches<T>(
  workItemIds: readonly number[],
  fetchBatch: (
    batchIds: number[],
    batchIndex: number,
    totalBatches: number,
  ) => Promise<readonly (T | null | undefined)[] | null | undefined>,
  options: FetchWorkItemBatchesOptions = {},
): Promise<T[]> {
  throwIfAborted(options.signal);

  if (workItemIds.length === 0) {
    return [];
  }

  const rawBatchSize = options.batchSize ?? DEFAULT_WORK_ITEM_BATCH_SIZE;
  const batchSize =
    Number.isFinite(rawBatchSize) && rawBatchSize >= 1
      ? Math.floor(rawBatchSize)
      : DEFAULT_WORK_ITEM_BATCH_SIZE;

  const batches: number[][] = [];
  for (let offset = 0; offset < workItemIds.length; offset += batchSize) {
    batches.push(workItemIds.slice(offset, offset + batchSize));
  }

  const concurrency =
    options.concurrency ?? DEFAULT_WORK_ITEM_BATCH_CONCURRENCY;
  const totalBatches = batches.length;
  let completedBatches = 0;

  const batchResults = await mapWithConcurrency(
    batches,
    concurrency,
    async (batchIds, batchIndex) => {
      throwIfAborted(options.signal);
      const batchItems = await fetchBatch(batchIds, batchIndex, totalBatches);
      throwIfAborted(options.signal);
      completedBatches += 1;
      await options.onBatchComplete?.(completedBatches, totalBatches);
      return batchItems;
    },
  );

  const items: T[] = [];
  for (const batchItems of batchResults) {
    if (!isBatchArray(batchItems)) {
      continue;
    }
    for (const item of batchItems) {
      if (item !== null && item !== undefined) {
        items.push(item);
      }
    }
  }

  return items;
}
