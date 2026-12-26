import type { WebApi } from 'azure-devops-node-api';
import type { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { hydrateWorkItemBatches } from '../work-items/hydrate-work-items.ts';

export const MAX_WORK_ITEM_HYDRATION_BATCH_SIZE = 200;

/**
 * Fetch full work items for the given IDs in batches of up to 200 using
 * bounded concurrency, skipping IDs the service did not return.
 */
export async function hydrateWorkItems(
  connection: WebApi,
  workItemIds: readonly number[],
  projectId: string,
  fields?: readonly string[],
): Promise<WorkItem[]> {
  if (workItemIds.length === 0) {
    return [];
  }
  const witApi = await connection.getWorkItemTrackingApi();
  return hydrateWorkItemBatches({
    witApi,
    mode: 'getWorkItems',
    workItemIds,
    fields,
    projectId,
    batchSize: MAX_WORK_ITEM_HYDRATION_BATCH_SIZE,
  });
}
