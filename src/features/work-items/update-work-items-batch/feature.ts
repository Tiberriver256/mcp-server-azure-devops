import type { WebApi } from 'azure-devops-node-api';
import { WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import type { WorkItemBatchGetRequest } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import {
  BATCH_ERROR_POLICY_VALUES,
  describeBatchError,
  orderBatchResults,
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
import type { PrefetchedTagStatus } from '../update-work-item/feature.ts';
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

  const witApi = await connection.getWorkItemTrackingApi();
  let prefetchedTagsById: Map<number, PrefetchedTagStatus> | undefined;

  const tagItemIds = [
    ...new Set(
      plan.items
        .filter((item) => requiresCurrentTags(item))
        .map((item) => item.workItemId),
    ),
  ];

  if (
    tagItemIds.length >= 2 &&
    typeof witApi.getWorkItemsBatch === 'function'
  ) {
    try {
      const request: WorkItemBatchGetRequest = {
        ids: tagItemIds,
        fields: ['System.Tags'],
        errorPolicy: BATCH_ERROR_POLICY_VALUES.omit,
      };
      const returned = await witApi.getWorkItemsBatch(request);
      const { items, missingIds } = orderBatchResults(tagItemIds, returned);
      prefetchedTagsById = new Map<number, PrefetchedTagStatus>();
      for (const item of items) {
        if (typeof item.id === 'number') {
          prefetchedTagsById.set(item.id, {
            found: true,
            rawTags: item.fields?.['System.Tags'],
          });
        }
      }
      for (const missingId of missingIds) {
        prefetchedTagsById.set(missingId, { found: false });
      }
    } catch (error) {
      if (execution?.signal?.aborted) {
        throw error;
      }
      // Fall back to per-item getWorkItem reads when batch prefetch fails.
      prefetchedTagsById = undefined;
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
        const prefetchedTags = prefetchedTagsById?.get(workItemId);
        const updated = await updateWorkItem(connection, workItemId, options, {
          expand: WorkItemExpand.None,
          witApi,
          ...(prefetchedTags !== undefined ? { prefetchedTags } : {}),
        });
        return {
          workItemId,
          status: 'succeeded',
          workItem: {
            ...(updated.id !== undefined ? { id: updated.id } : {}),
            ...(updated.rev !== undefined ? { rev: updated.rev } : {}),
            ...(updated.url !== undefined ? { url: updated.url } : {}),
            ...(updated.fields !== undefined ? { fields: updated.fields } : {}),
          },
        };
      } catch (error) {
        if (execution?.signal?.aborted) {
          throw error;
        }
        stopped = !plan.continueOnError;
        return {
          workItemId,
          status: 'failed',
          error: describeBatchError(error),
        };
      }
    },
  );

  throwIfAborted(execution?.signal);
  return summarizeBatchUpdate(results);
}
