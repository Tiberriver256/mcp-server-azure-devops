import type { WebApi } from 'azure-devops-node-api';
import type { WorkItemBatchGetRequest } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import {
  orderBatchResults,
  planBatchGetRequest,
} from '../batch-work-items-core.ts';
import type { BatchGetInput } from '../batch-work-items-core.ts';
import { isNotFoundError } from '../resolve-work-item-project.ts';
import type { WorkItem } from '../types.ts';

export interface GetWorkItemsBatchOptions extends BatchGetInput {
  readonly projectId?: string;
}

export interface GetWorkItemsBatchResult {
  items: WorkItem[];
  count: number;
  requestedCount: number;
  missingIds: number[];
}

/**
 * Fetch up to 200 work items in one request with deterministic ordering and
 * missing-ID reporting.
 */
export async function getWorkItemsBatch(
  connection: WebApi,
  options: GetWorkItemsBatchOptions,
): Promise<GetWorkItemsBatchResult> {
  const plan = planBatchGetRequest(options);
  try {
    const witApi = await connection.getWorkItemTrackingApi();
    const request: WorkItemBatchGetRequest = {
      ids: plan.ids,
      errorPolicy: plan.errorPolicy,
      ...(plan.fields ? { fields: plan.fields } : {}),
      ...(plan.asOf ? { asOf: plan.asOf } : {}),
      ...(plan.expand === undefined ? {} : { $expand: plan.expand }),
    };
    const returned = await witApi.getWorkItemsBatch(request, options.projectId);
    const { items, missingIds } = orderBatchResults(plan.ids, returned);
    return {
      items,
      count: items.length,
      requestedCount: plan.ids.length,
      missingIds,
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    if (isNotFoundError(error)) {
      throw new AzureDevOpsResourceNotFoundError(
        'One or more work items were not found (errorPolicy "fail")',
      );
    }
    throw new AzureDevOpsError(
      `Failed to get work items batch: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
