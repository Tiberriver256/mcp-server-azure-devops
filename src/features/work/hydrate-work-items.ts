import type { WebApi } from 'azure-devops-node-api';
import type { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';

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
  const hydrated: WorkItem[] = [];
  if (workItemIds.length === 0) {
    return hydrated;
  }
  const witApi = await connection.getWorkItemTrackingApi();
  const requestedFields = fields && fields.length > 0 ? [...fields] : undefined;

  for (
    let offset = 0;
    offset < workItemIds.length;
    offset += MAX_WORK_ITEM_HYDRATION_BATCH_SIZE
  ) {
    const batchIds = workItemIds.slice(
      offset,
      offset + MAX_WORK_ITEM_HYDRATION_BATCH_SIZE,
    );
    const batchItems = await witApi.getWorkItems(
      batchIds,
      requestedFields,
      undefined,
      undefined,
      undefined,
      projectId,
    );
    if (Array.isArray(batchItems)) {
      for (const item of batchItems) {
        if (item !== undefined) {
          hydrated.push(item);
        }
      }
    }
  }
  return hydrated;
}
