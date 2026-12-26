import type { WebApi } from 'azure-devops-node-api';
import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { fetchWorkItemBatches } from '../../../shared/utils/work-item-batches.ts';
import {
  MAX_WORK_ITEM_BATCH_SIZE,
  getQueryWorkItemRefs,
  paginateWorkItemIds,
} from '../list-work-items/query-result.ts';
import {
  DEFAULT_MY_WORK_ITEM_FIELDS,
  buildMyWorkItemsWiql,
  buildRecentActivityResponse,
  normalizeWorkItemSummary,
  sortMyWorkItems,
  validateMyWorkItemsPagination,
} from './my-work-items-query.ts';
import type {
  ListMyWorkItemsResult,
  MyWorkItemMode,
  MyWorkItemSummary,
  WorkItemActivityType,
} from './my-work-items-query.ts';

export interface ListMyWorkItemsOptions {
  readonly mode?: MyWorkItemMode;
  readonly projectId?: string;
  readonly states?: readonly string[];
  readonly workItemTypes?: readonly string[];
  readonly excludeClosed?: boolean;
  readonly activityTypes?: readonly WorkItemActivityType[];
  readonly top?: number;
  readonly skip?: number;
}

/**
 * List work items assigned to, created by, or recently accessed by the
 * authenticated caller across Azure DevOps Services and Azure DevOps Server.
 */
export async function listMyWorkItems(
  connection: WebApi,
  options: ListMyWorkItemsOptions = {},
  execution?: ToolExecutionOptions,
): Promise<ListMyWorkItemsResult> {
  try {
    throwIfAborted(execution?.signal);
    const mode: MyWorkItemMode = options.mode ?? 'assigned';
    const { top, skip } = validateMyWorkItemsPagination(
      options.top,
      options.skip,
    );
    const witApi = await connection.getWorkItemTrackingApi();

    if (mode === 'recent_activity') {
      const recentItems = (await witApi.getRecentActivityData()) ?? [];
      throwIfAborted(execution?.signal);
      return buildRecentActivityResponse(recentItems, {
        projectId: options.projectId,
        activityTypes: options.activityTypes,
        states: options.states,
        workItemTypes: options.workItemTypes,
        excludeClosed: options.excludeClosed,
        top,
        skip,
      });
    }

    const query = buildMyWorkItemsWiql({
      mode,
      projectId: options.projectId,
      states: options.states,
      workItemTypes: options.workItemTypes,
      excludeClosed: options.excludeClosed,
    });

    const projectId = options.projectId?.trim() || undefined;
    const teamContext: TeamContext | undefined = projectId
      ? { project: projectId }
      : undefined;

    const queryResult = await witApi.queryByWiql({ query }, teamContext);
    throwIfAborted(execution?.signal);

    const refs = getQueryWorkItemRefs(queryResult);
    const totalCount = refs.length;
    const pageIds = paginateWorkItemIds(refs, { skip, top });

    if (pageIds.length === 0) {
      return {
        mode,
        ...(projectId !== undefined ? { projectId } : {}),
        count: 0,
        totalCount,
        hasMore: false,
        items: [],
      };
    }

    const fields = [...DEFAULT_MY_WORK_ITEM_FIELDS];
    const reportProgress = execution?.reportProgress;

    const hydrated = await fetchWorkItemBatches<WorkItem>(
      pageIds,
      (batch) => witApi.getWorkItems(batch, fields, undefined, undefined),
      {
        batchSize: MAX_WORK_ITEM_BATCH_SIZE,
        signal: execution?.signal,
        onBatchComplete: reportProgress
          ? (completed, total) =>
              reportProgress(
                completed,
                total,
                `Fetched work item batch ${completed} of ${total}`,
              )
          : undefined,
      },
    );

    const summaries: MyWorkItemSummary[] = [];
    for (const item of hydrated) {
      const normalized = normalizeWorkItemSummary(item);
      if (normalized) {
        summaries.push(normalized);
      }
    }

    const sorted = sortMyWorkItems(summaries);

    return {
      mode,
      ...(projectId !== undefined ? { projectId } : {}),
      count: sorted.length,
      totalCount,
      hasMore: skip + pageIds.length < totalCount,
      items: sorted,
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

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
      `Failed to list my work items: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
