import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  isNotFoundError,
} from '../../../shared/errors/index.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { listWorkItems } from '../list-work-items/feature.ts';
import {
  normalizeQueryItem,
  normalizeQueryType,
  planQueryExecution,
  planSavedQuery,
} from '../saved-query-core.ts';
import type { SavedQueryInput, SavedQueryItem } from '../saved-query-core.ts';
import type { WorkItem } from '../types.ts';

export interface GetSavedQueryOptions extends SavedQueryInput {
  readonly projectId: string;
}

export interface GetSavedQueryResult {
  mode: 'query' | 'root-folders';
  count: number;
  query?: SavedQueryItem;
  queries?: SavedQueryItem[];
  execution?: {
    source: 'wiql' | 'queryId';
    top: number;
    count: number;
    items: WorkItem[];
  };
}

/**
 * Read one saved query (by ID or path), list the root query folders, and
 * optionally execute the saved query with a bounded result size.
 */
export async function getSavedQuery(
  connection: WebApi,
  options: GetSavedQueryOptions,
  execution?: ToolExecutionOptions,
): Promise<GetSavedQueryResult> {
  const plan = planSavedQuery(options);
  const { projectId } = options;
  try {
    const witApi = await connection.getWorkItemTrackingApi();

    if (plan.query === undefined) {
      const roots = await witApi.getQueries(
        projectId,
        plan.expandValue,
        plan.depth,
      );
      if (!roots) {
        throw new AzureDevOpsResourceNotFoundError(
          `Project '${projectId}' not found`,
        );
      }
      const queries = roots.map(normalizeQueryItem);
      return { mode: 'root-folders', count: queries.length, queries };
    }

    const item = await witApi.getQuery(
      projectId,
      plan.query,
      plan.expandValue,
      plan.depth,
    );
    if (!item) {
      throw new AzureDevOpsResourceNotFoundError(
        `Saved query '${plan.query}' not found`,
      );
    }
    const result: GetSavedQueryResult = {
      mode: 'query',
      count: 1,
      query: normalizeQueryItem(item),
    };

    if (plan.execute) {
      const runPlan = planQueryExecution(item);
      const queryType = normalizeQueryType(item.queryType);
      const items = await listWorkItems(
        connection,
        runPlan.kind === 'wiql'
          ? {
              projectId,
              wiql: runPlan.wiql,
              top: plan.top,
              ...(queryType === undefined ? {} : { queryType }),
            }
          : {
              projectId,
              queryId: runPlan.queryId,
              top: plan.top,
              ...(queryType === undefined ? {} : { queryType }),
            },
        execution,
      );
      result.execution = {
        source: runPlan.kind,
        top: plan.top,
        count: items.length,
        items,
      };
    }

    return result;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    if (isNotFoundError(error)) {
      throw new AzureDevOpsResourceNotFoundError(
        `Saved query '${plan.query ?? ''}' not found in project '${projectId}'`,
      );
    }
    throw new AzureDevOpsError(
      `Failed to get saved query: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
