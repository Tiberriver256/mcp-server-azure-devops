import type { WebApi } from 'azure-devops-node-api';
import { WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsError,
} from '../../../shared/errors/index.ts';
import type { UpdateWorkItemOptions, WorkItem } from '../types.ts';
import {
  buildUpdatePatchDocument,
  requiresCurrentTags,
} from '../work-item-patch-core.ts';

export type PrefetchedTagStatus =
  | { readonly found: true; readonly rawTags: unknown }
  | { readonly found: false };

export interface UpdateWorkItemExecutionContext {
  readonly witApi?: Awaited<ReturnType<WebApi['getWorkItemTrackingApi']>>;
  readonly prefetchedTags?: PrefetchedTagStatus;
  readonly expand?: WorkItemExpand;
}

/**
 * Update a work item
 *
 * @param connection The Azure DevOps WebApi connection
 * @param workItemId The ID of the work item to update
 * @param options Options for updating the work item
 * @param context Optional preloaded client, prefetched tag status, and expand level for batch callers
 * @returns The updated work item
 * @throws {AzureDevOpsResourceNotFoundError} If the work item is not found
 */
export async function updateWorkItem(
  connection: WebApi,
  workItemId: number,
  options: UpdateWorkItemOptions,
  context?: UpdateWorkItemExecutionContext,
): Promise<WorkItem> {
  try {
    const witApi =
      context?.witApi ?? (await connection.getWorkItemTrackingApi());

    let currentTags: unknown;
    if (requiresCurrentTags(options)) {
      if (context?.prefetchedTags !== undefined) {
        if (!context.prefetchedTags.found) {
          throw new AzureDevOpsResourceNotFoundError(
            `Work item '${workItemId}' not found`,
          );
        }
        currentTags = context.prefetchedTags.rawTags;
      } else {
        const currentWorkItem = await witApi.getWorkItem(workItemId, [
          'System.Tags',
        ]);
        if (!currentWorkItem) {
          throw new AzureDevOpsResourceNotFoundError(
            `Work item '${workItemId}' not found`,
          );
        }
        currentTags = currentWorkItem.fields?.['System.Tags'];
      }
    }

    const document = buildUpdatePatchDocument(options, currentTags);

    // If no fields to update, throw an error
    if (document.length === 0) {
      throw new Error('At least one field must be provided for update');
    }

    const expand = context?.expand ?? WorkItemExpand.All;

    // Update the work item
    const updatedWorkItem = await witApi.updateWorkItem(
      {}, // customHeaders
      document,
      workItemId,
      undefined, // project
      false, // validateOnly
      false, // bypassRules
      false, // suppressNotifications
      expand, // expand
    );

    if (!updatedWorkItem) {
      throw new AzureDevOpsResourceNotFoundError(
        `Work item '${workItemId}' not found`,
      );
    }

    return updatedWorkItem;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to update work item: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
