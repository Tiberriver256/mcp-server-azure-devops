import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  isNotFoundError,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import { fetchWorkItemBatches } from '../../../shared/utils/work-item-batches.ts';
import {
  BATCH_ERROR_POLICY_VALUES,
  orderBatchResults,
} from '../batch-work-items-core.ts';
import {
  MAX_WORK_ITEM_BATCH_SIZE,
  mergeWorkItemFields,
} from '../list-work-items/query-result.ts';
import type { WorkItem } from '../types.ts';
import {
  buildGitArtifactUris,
  collectRepositoryIds,
  collectUniqueWorkItemIds,
  combineArtifactUris,
  mapArtifactQueryResult,
  normalizeRawArtifactUris,
  resolveGitIdsFromRepository,
} from '../vstfs-artifact-uri.ts';
import type {
  GitArtifactDescriptor,
  ResolvedGitIds,
} from '../vstfs-artifact-uri.ts';

export interface ListWorkItemsForArtifactOptions {
  readonly artifactUris?: readonly string[] | undefined;
  readonly gitArtifacts?: readonly GitArtifactDescriptor[] | undefined;
  readonly projectId?: string | undefined;
  readonly includeWorkItemDetails?: boolean | undefined;
  readonly fields?: readonly string[] | undefined;
}

export interface ListWorkItemsForArtifactResult {
  artifacts: Array<{
    artifactUri: string;
    workItemIds: number[];
    count: number;
  }>;
  workItemIds: number[];
  count: number;
  items?: WorkItem[];
}

const MAX_CONCURRENCY = 5;

/**
 * Find work items linked to raw `vstfs:///` artifact URIs and structured Git
 * artifacts (pull request, commit, branch), optionally hydrating details.
 */
export async function listWorkItemsForArtifact(
  connection: WebApi,
  options: ListWorkItemsForArtifactOptions,
  execution?: ToolExecutionOptions,
): Promise<ListWorkItemsForArtifactResult> {
  const rawUris = normalizeRawArtifactUris(options.artifactUris);
  const repositoryIds = collectRepositoryIds(options.gitArtifacts);

  try {
    throwIfAborted(execution?.signal);
    const idsByRepository = new Map<string, ResolvedGitIds>();
    if (repositoryIds.length > 0) {
      const gitApi = await connection.getGitApi();
      throwIfAborted(execution?.signal);
      await mapWithConcurrency(
        repositoryIds,
        MAX_CONCURRENCY,
        async (repositoryId) => {
          throwIfAborted(execution?.signal);
          const repository = await gitApi.getRepository(
            repositoryId,
            options.projectId,
          );
          idsByRepository.set(
            repositoryId,
            resolveGitIdsFromRepository(repositoryId, repository),
          );
        },
      );
      throwIfAborted(execution?.signal);
    }

    const builtUris = buildGitArtifactUris(
      options.gitArtifacts,
      idsByRepository,
    );
    const artifactUris = combineArtifactUris(rawUris, builtUris);

    const witApi = await connection.getWorkItemTrackingApi();
    throwIfAborted(execution?.signal);
    const queryResult = await witApi.queryWorkItemsForArtifactUris(
      { artifactUris },
      options.projectId,
    );
    throwIfAborted(execution?.signal);
    const matches = mapArtifactQueryResult(artifactUris, queryResult);
    const workItemIds = collectUniqueWorkItemIds(matches);

    const result: ListWorkItemsForArtifactResult = {
      artifacts: matches.map((match) => ({
        artifactUri: match.artifactUri,
        workItemIds: [...match.workItemIds],
        count: match.workItemIds.length,
      })),
      workItemIds,
      count: workItemIds.length,
    };

    if (options.includeWorkItemDetails) {
      const fields = mergeWorkItemFields(options.fields);
      const returned = await fetchWorkItemBatches<WorkItem>(
        workItemIds,
        (batch) =>
          witApi.getWorkItemsBatch(
            { ids: batch, fields, errorPolicy: BATCH_ERROR_POLICY_VALUES.omit },
            options.projectId,
          ),
        {
          batchSize: MAX_WORK_ITEM_BATCH_SIZE,
          ...(execution?.signal !== undefined
            ? { signal: execution.signal }
            : {}),
        },
      );
      result.items = orderBatchResults(workItemIds, returned).items;
    }

    return result;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    if (isNotFoundError(error)) {
      throw new AzureDevOpsResourceNotFoundError(
        'Repository or project not found while resolving artifact URIs',
      );
    }
    throw new AzureDevOpsError(
      `Failed to list work items for artifact: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
