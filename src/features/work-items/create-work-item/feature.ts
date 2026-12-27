import type { WebApi } from 'azure-devops-node-api';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import type { CreateWorkItemOptions, WorkItem } from '../types.ts';
import { buildCreatePatchDocument } from '../work-item-patch-core.ts';

/**
 * Create a work item
 *
 * @param connection The Azure DevOps WebApi connection
 * @param projectId The ID or name of the project
 * @param workItemType The type of work item to create (e.g., "Task", "Bug", "User Story")
 * @param options Options for creating the work item
 * @returns The created work item
 */
export async function createWorkItem(
  connection: WebApi,
  projectId: string,
  workItemType: string,
  options: CreateWorkItemOptions,
): Promise<WorkItem> {
  try {
    const document = buildCreatePatchDocument(options, connection.serverUrl);

    const witApi = await connection.getWorkItemTrackingApi();

    // Create the work item
    const workItem = await witApi.createWorkItem(
      null,
      document,
      projectId,
      workItemType,
    );

    if (!workItem) {
      throw new Error('Failed to create work item');
    }

    return workItem;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to create work item: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
