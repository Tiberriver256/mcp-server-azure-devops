import type { WebApi } from 'azure-devops-node-api';
import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type {
  WorkItem,
  WorkItemReference,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  AzureDevOpsError,
  AzureDevOpsAuthenticationError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import type {
  ListWorkItemsOptions,
  WorkItem as WorkItemType,
} from '../types.ts';
import {
  chunkWorkItemIds,
  computeServerQueryTop,
  constructDefaultWiql,
  getQueryWorkItemRefs,
  isLinkWiqlQuery,
  mergeWorkItemFields,
  paginateWorkItemIds,
  shouldFallbackLinkQueryById,
} from './query-result.ts';

/**
 * List work items in a project
 *
 * @param connection The Azure DevOps WebApi connection
 * @param options Options for listing work items
 * @returns List of work items
 */
export async function listWorkItems(
  connection: WebApi,
  options: ListWorkItemsOptions,
  execution?: ToolExecutionOptions,
): Promise<WorkItemType[]> {
  try {
    throwIfAborted(execution?.signal);
    if (options.top !== undefined && options.top <= 0) {
      return [];
    }

    const witApi = await connection.getWorkItemTrackingApi();
    const { projectId, teamId, queryId, wiql, queryType } = options;
    const serverTop = computeServerQueryTop({
      skip: options.skip,
      top: options.top,
    });
    const isKnownLinkQuery = queryType === 'tree' || queryType === 'oneHop';
    const teamContext: TeamContext = {
      project: projectId,
      team: teamId,
    };

    let workItemRefs: WorkItemReference[] = [];

    if (queryId) {
      const initialTop = isKnownLinkQuery ? undefined : serverTop;
      const queryResult =
        initialTop !== undefined
          ? await witApi.queryById(queryId, teamContext, undefined, initialTop)
          : await witApi.queryById(queryId, teamContext);
      workItemRefs = getQueryWorkItemRefs(queryResult);

      if (
        initialTop !== undefined &&
        queryType === undefined &&
        shouldFallbackLinkQueryById(queryResult, workItemRefs, initialTop)
      ) {
        throwIfAborted(execution?.signal);
        const fallbackResult = await witApi.queryById(queryId, teamContext);
        workItemRefs = getQueryWorkItemRefs(fallbackResult);
      }
    } else {
      const query = wiql || constructDefaultWiql(projectId);
      const wiqlTop =
        isKnownLinkQuery || isLinkWiqlQuery(query) ? undefined : serverTop;
      const queryResult =
        wiqlTop !== undefined
          ? await witApi.queryByWiql({ query }, teamContext, undefined, wiqlTop)
          : await witApi.queryByWiql({ query }, teamContext);
      workItemRefs = getQueryWorkItemRefs(queryResult);
    }

    throwIfAborted(execution?.signal);

    const workItemIds = paginateWorkItemIds(workItemRefs, {
      skip: options.skip,
      top: options.top,
    });

    if (workItemIds.length === 0) {
      return [];
    }

    const fields = mergeWorkItemFields(options.fields);
    const batches = chunkWorkItemIds(workItemIds);
    const allWorkItems: WorkItem[] = [];
    for (let i = 0; i < batches.length; i += 1) {
      throwIfAborted(execution?.signal);
      const batch = batches[i];
      const workItems = await witApi.getWorkItems(
        batch,
        fields,
        undefined,
        undefined,
      );
      if (workItems) {
        for (const wi of workItems) {
          if (wi !== undefined) {
            allWorkItems.push(wi);
          }
        }
      }
      await execution?.reportProgress?.(
        i + 1,
        batches.length,
        `Fetched work item batch ${i + 1} of ${batches.length}`,
      );
    }

    return allWorkItems;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

    // Check for specific error types and convert to appropriate Azure DevOps errors
    if (error instanceof Error) {
      if (
        error.message.includes('Authentication') ||
        error.message.includes('Unauthorized')
      ) {
        throw new AzureDevOpsAuthenticationError(
          `Failed to authenticate: ${error.message}`,
        );
      }

      if (
        error.message.includes('not found') ||
        error.message.includes('does not exist')
      ) {
        throw new AzureDevOpsResourceNotFoundError(
          `Resource not found: ${error.message}`,
        );
      }
    }

    throw new AzureDevOpsError(
      `Failed to list work items: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
