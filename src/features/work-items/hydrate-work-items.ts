import type { IWorkItemTrackingApi } from 'azure-devops-node-api/WorkItemTrackingApi.js';
import type { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { throwIfAborted } from '../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../shared/utils/concurrency.ts';
import {
  BATCH_ERROR_POLICY_VALUES,
  DEFAULT_BATCH_UPDATE_CONCURRENCY,
} from './batch-work-items-core.ts';
import {
  MAX_WORK_ITEM_BATCH_SIZE,
  chunkWorkItemIds,
} from './list-work-items/query-result.ts';

/**
 * Conservative concurrency bound for 200-item work item hydration batches,
 * aligned with `DEFAULT_BATCH_UPDATE_CONCURRENCY` to respect Azure DevOps
 * API throttling limits.
 */
export const DEFAULT_WORK_ITEM_HYDRATION_CONCURRENCY =
  DEFAULT_BATCH_UPDATE_CONCURRENCY;

export type WorkItemBatchFetcher = (
  batchIds: number[],
) => Promise<ReadonlyArray<WorkItem | null | undefined> | null | undefined>;

export interface HydrateWorkItemBatchesBaseOptions {
  readonly workItemIds: readonly number[];
  readonly batchSize?: number;
  readonly concurrency?: number;
  readonly execution?: ToolExecutionOptions;
  readonly progressMessage?: (completed: number, total: number) => string;
}

export interface HydrateWorkItemsGetModeOptions extends HydrateWorkItemBatchesBaseOptions {
  readonly mode?: 'getWorkItems';
  readonly witApi: Pick<IWorkItemTrackingApi, 'getWorkItems'>;
  readonly fields?: readonly string[];
  readonly projectId?: string;
}

export interface HydrateWorkItemsBatchModeOptions extends HydrateWorkItemBatchesBaseOptions {
  readonly mode: 'getWorkItemsBatch';
  readonly witApi: Pick<IWorkItemTrackingApi, 'getWorkItemsBatch'>;
  readonly fields?: readonly string[];
  readonly projectId?: string;
  readonly errorPolicy?: number;
}

export interface HydrateWorkItemsCustomFetcherOptions extends HydrateWorkItemBatchesBaseOptions {
  readonly fetchBatch: WorkItemBatchFetcher;
}

export type HydrateWorkItemBatchesOptions =
  | HydrateWorkItemsGetModeOptions
  | HydrateWorkItemsBatchModeOptions
  | HydrateWorkItemsCustomFetcherOptions;

function defaultProgressMessage(completed: number, total: number): string {
  return `Fetched work item batch ${completed} of ${total}`;
}

function resolveBatchFetcher(
  options: HydrateWorkItemBatchesOptions,
): WorkItemBatchFetcher {
  if ('fetchBatch' in options) {
    return options.fetchBatch;
  }

  const requestedFields =
    options.fields && options.fields.length > 0
      ? [...options.fields]
      : undefined;

  if (options.mode === 'getWorkItemsBatch') {
    const errorPolicy = options.errorPolicy ?? BATCH_ERROR_POLICY_VALUES.omit;
    return (batchIds) =>
      options.witApi.getWorkItemsBatch(
        {
          ids: batchIds,
          ...(requestedFields !== undefined ? { fields: requestedFields } : {}),
          errorPolicy,
        },
        options.projectId,
      );
  }

  return (batchIds) =>
    options.projectId !== undefined
      ? options.witApi.getWorkItems(
          batchIds,
          requestedFields,
          undefined,
          undefined,
          undefined,
          options.projectId,
        )
      : options.witApi.getWorkItems(
          batchIds,
          requestedFields,
          undefined,
          undefined,
        );
}

function isWorkItemArray(
  value: ReadonlyArray<WorkItem | null | undefined> | null | undefined,
): value is ReadonlyArray<WorkItem | null | undefined> {
  return Array.isArray(value);
}

/**
 * Hydrate work item details in 200-item chunks using bounded concurrency.
 * Preserves batch order regardless of completion order, filters out missing
 * (`undefined` / `null`) entries, honors `AbortSignal` cancellation before
 * each batch, and emits monotonic progress updates as batches complete.
 */
export async function hydrateWorkItemBatches(
  options: HydrateWorkItemBatchesOptions,
): Promise<WorkItem[]> {
  throwIfAborted(options.execution?.signal);
  if (options.workItemIds.length === 0) {
    return [];
  }

  const batches = chunkWorkItemIds(
    options.workItemIds,
    options.batchSize ?? MAX_WORK_ITEM_BATCH_SIZE,
  );
  const concurrency =
    options.concurrency ?? DEFAULT_WORK_ITEM_HYDRATION_CONCURRENCY;
  const fetchBatch = resolveBatchFetcher(options);
  const progressMessage = options.progressMessage ?? defaultProgressMessage;

  let completedBatches = 0;

  const batchResults = await mapWithConcurrency(
    batches,
    concurrency,
    async (batch) => {
      throwIfAborted(options.execution?.signal);
      const rawItems = await fetchBatch(batch);
      throwIfAborted(options.execution?.signal);

      const filtered: WorkItem[] = [];
      if (isWorkItemArray(rawItems)) {
        for (const item of rawItems) {
          if (item !== undefined && item !== null) {
            filtered.push(item);
          }
        }
      }

      completedBatches += 1;
      const completed = completedBatches;
      await options.execution?.reportProgress?.(
        completed,
        batches.length,
        progressMessage(completed, batches.length),
      );
      return filtered;
    },
  );

  const hydrated: WorkItem[] = [];
  for (const batch of batchResults) {
    for (const item of batch) {
      hydrated.push(item);
    }
  }
  return hydrated;
}
