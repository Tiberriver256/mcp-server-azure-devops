import type { WebApi } from 'azure-devops-node-api';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import { fetchWorkItemBatches } from '../../../shared/utils/work-item-batches.ts';
import {
  BATCH_ERROR_POLICY_VALUES,
  describeBatchError,
  planBatchUpdate,
  summarizeBatchUpdate,
} from '../batch-work-items-core.ts';
import type {
  BatchUpdateInput,
  BatchUpdateItemResult,
  BatchUpdateSummary,
} from '../batch-work-items-core.ts';
import type { WorkItem } from '../types.ts';
import { updateWorkItem } from '../update-work-item/feature.ts';
import { requiresCurrentTags } from '../work-item-patch-core.ts';

/**
 * Update up to 50 work items with bounded concurrency, reusing the
 * single-item update logic (patch building and tag merging) per item.
 */
export async function updateWorkItemsBatch(
  connection: WebApi,
  input: BatchUpdateInput,
  execution?: ToolExecutionOptions,
): Promise<BatchUpdateSummary<WorkItem>> {
  const plan = planBatchUpdate(input);
  throwIfAborted(execution?.signal);

  const prefetchedTagsById = new Map<number, unknown>();
  const tagWorkItemIds = plan.items
    .filter((item) => requiresCurrentTags(item))
    .map((item) => item.workItemId);

  if (tagWorkItemIds.length >= 2) {
    try {
      const witApi = await connection.getWorkItemTrackingApi();
      if (typeof witApi.getWorkItemsBatch === 'function') {
        const prefetchedItems = await fetchWorkItemBatches(
          tagWorkItemIds,
          (batchIds) =>
            witApi.getWorkItemsBatch({
              ids: batchIds,
              fields: ['System.Tags'],
              errorPolicy: BATCH_ERROR_POLICY_VALUES.omit,
            }),
          { signal: execution?.signal },
        );
        for (const item of prefetchedItems) {
          if (typeof item.id === 'number') {
            prefetchedTagsById.set(item.id, item.fields?.['System.Tags']);
          }
        }
      }
    } catch (error) {
      if (execution?.signal?.aborted) {
        throw error;
      }
      // Fall back to per-item getWorkItem reads so continueOnError isolation stays intact.
    }
  }

  let stopped = false;

  const results = await mapWithConcurrency(
    plan.items,
    plan.concurrency,
    async ({
      workItemId,
      ...options
    }): Promise<BatchUpdateItemResult<WorkItem>> => {
      throwIfAborted(execution?.signal);
      if (stopped) {
        return {
          workItemId,
          status: 'skipped',
          reason: 'Skipped after an earlier failure (continueOnError is false)',
        };
      }
      try {
        const prefetched = prefetchedTagsById.has(workItemId)
          ? {
              hasCurrentTags: true,
              currentTags: prefetchedTagsById.get(workItemId),
            }
          : undefined;
        const updated = await updateWorkItem(
          connection,
          workItemId,
          options,
          prefetched,
        );
        return {
          workItemId,
          status: 'succeeded',
          workItem: {
            id: updated.id,
            rev: updated.rev,
            url: updated.url,
            fields: updated.fields,
          },
        };
      } catch (error) {
        stopped = !plan.continueOnError;
        return {
          workItemId,
          status: 'failed',
          error: describeBatchError(error),
        };
      }
    },
  );

  return summarizeBatchUpdate(results);
}
