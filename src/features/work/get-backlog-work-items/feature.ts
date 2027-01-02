import type { WebApi } from 'azure-devops-node-api';
import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import {
  normalizeBacklogId,
  normalizeBacklogWorkItems,
  validateBacklogPaging,
} from '../backlog-core.ts';
import type { BacklogWorkItemsPage } from '../backlog-core.ts';
import { mapWorkApiError } from '../errors.ts';
import { hydrateWorkItems } from '../hydrate-work-items.ts';

export interface GetBacklogWorkItemsOptions {
  readonly projectId: string;
  readonly teamId?: string | undefined;
  readonly backlogId: string;
  readonly includeWorkItemDetails?: boolean | undefined;
  readonly fields?: readonly string[] | undefined;
  readonly top?: number | undefined;
  readonly skip?: number | undefined;
}

export interface GetBacklogWorkItemsResult extends BacklogWorkItemsPage {
  projectId: string;
  teamId?: string | undefined;
  workItems?: WorkItem[] | undefined;
}

/**
 * Read one page of a team backlog level in backlog order, optionally
 * hydrating work item details for that page in a single batch.
 */
export async function getBacklogWorkItems(
  connection: WebApi,
  options: GetBacklogWorkItemsOptions,
): Promise<GetBacklogWorkItemsResult> {
  const { projectId, teamId, includeWorkItemDetails = false, fields } = options;
  const backlogId = normalizeBacklogId(options.backlogId);
  const paging = validateBacklogPaging(options);
  const teamContext: TeamContext = {
    project: projectId,
    ...(teamId !== undefined ? { team: teamId } : {}),
  };

  try {
    const workApi = await connection.getWorkApi();
    const backlog = await workApi.getBacklogLevelWorkItems(
      teamContext,
      backlogId,
    );
    if (!backlog) {
      throw new AzureDevOpsResourceNotFoundError(
        `Backlog '${backlogId}' not found in project '${projectId}'`,
      );
    }

    const page = normalizeBacklogWorkItems(backlog, backlogId, paging);
    const workItems = includeWorkItemDetails
      ? await hydrateWorkItems(connection, page.workItemIds, projectId, fields)
      : undefined;
    return { projectId, teamId, ...page, workItems };
  } catch (error) {
    mapWorkApiError(
      error,
      `getting work items for backlog '${backlogId}' in project '${projectId}'`,
    );
  }
}
