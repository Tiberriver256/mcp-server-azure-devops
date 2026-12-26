import type { WebApi } from 'azure-devops-node-api';
import type { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { fetchWorkItemBatches } from '../../shared/utils/work-item-batches.ts';

export const MAX_WORK_ITEM_HYDRATION_BATCH_SIZE = 200;

/**
 * Fetch full work items for the given IDs in batches of up to 200, skipping
 * IDs the service did not return.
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
  const requestedFields = fields && fields.length > 0 ? [...fields] : undefined;

  return await fetchWorkItemBatches<WorkItem>(
    workItemIds,
    (batchIds) =>
      witApi.getWorkItems(
        batchIds,
        requestedFields,
        undefined,
        undefined,
        undefined,
        projectId,
      ),
    { batchSize: MAX_WORK_ITEM_HYDRATION_BATCH_SIZE },
  );
}
