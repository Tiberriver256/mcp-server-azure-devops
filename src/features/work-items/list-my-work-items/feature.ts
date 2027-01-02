import type { WebApi } from 'azure-devops-node-api';
import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { fetchWorkItemBatches } from '../../../shared/utils/work-item-batches.ts';
import {
  MAX_WIQL_TOP,
  MAX_WORK_ITEM_BATCH_SIZE,
  computeServerQueryTop,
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
  readonly mode?: MyWorkItemMode | undefined;
  readonly projectId?: string | undefined;
  readonly states?: readonly string[] | undefined;
  readonly workItemTypes?: readonly string[] | undefined;
  readonly excludeClosed?: boolean | undefined;
  readonly activityTypes?: readonly WorkItemActivityType[] | undefined;
  readonly top?: number | undefined;
  readonly skip?: number | undefined;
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

    if (mode !== 'recent_activity' && skip >= MAX_WIQL_TOP) {
      throw new AzureDevOpsValidationError(
        `Invalid skip (${skip}): must be less than ${MAX_WIQL_TOP} for "${mode}" mode because Azure DevOps WIQL queries cannot exceed the ${MAX_WIQL_TOP}-item offset ceiling`,
      );
    }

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

    const wiqlTop = computeServerQueryTop({ skip, top: top + 1 });
    const queryResult = await witApi.queryByWiql(
      { query },
      teamContext,
      undefined,
      wiqlTop,
    );
    throwIfAborted(execution?.signal);

    const refs = getQueryWorkItemRefs(queryResult);
    const pageIds = paginateWorkItemIds(refs, { skip, top });
    const consumedWindow = Math.min(top, Math.max(0, refs.length - skip));
    const reachedPaginationCeiling = skip + consumedWindow >= MAX_WIQL_TOP;
    const truncatedByCeiling =
      wiqlTop === MAX_WIQL_TOP && refs.length >= MAX_WIQL_TOP;
    const hasMore =
      pageIds.length > 0 &&
      !reachedPaginationCeiling &&
      (refs.length > skip + consumedWindow || truncatedByCeiling);
    const totalCount = hasMore || truncatedByCeiling ? undefined : refs.length;

    if (pageIds.length === 0) {
      return {
        mode,
        ...(projectId !== undefined ? { projectId } : {}),
        count: 0,
        ...(totalCount !== undefined ? { totalCount } : {}),
        hasMore,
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
        ...(execution?.signal !== undefined
          ? { signal: execution.signal }
          : {}),
        ...(reportProgress
          ? {
              onBatchComplete: (completed: number, total: number) =>
                reportProgress(
                  completed,
                  total,
                  `Fetched work item batch ${completed} of ${total}`,
                ),
            }
          : {}),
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
      ...(totalCount !== undefined ? { totalCount } : {}),
      hasMore,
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
