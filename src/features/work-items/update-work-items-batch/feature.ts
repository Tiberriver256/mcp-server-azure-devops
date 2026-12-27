import type { WebApi } from 'azure-devops-node-api';
import { WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import {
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
        const updated = await updateWorkItem(connection, workItemId, options, {
          expand: WorkItemExpand.None,
        });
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
