import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { fetchWorkItemBatches } from '../../../shared/utils/work-item-batches.ts';
import {
  BATCH_ERROR_POLICY_VALUES,
  orderBatchResults,
} from '../batch-work-items-core.ts';
import {
  MAX_WORK_ITEM_BATCH_SIZE,
  mergeWorkItemFields,
} from '../list-work-items/query-result.ts';
import { isNotFoundError } from '../resolve-work-item-project.ts';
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
  readonly artifactUris?: readonly string[];
  readonly gitArtifacts?: readonly GitArtifactDescriptor[];
  readonly projectId?: string;
  readonly includeWorkItemDetails?: boolean;
  readonly fields?: readonly string[];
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

/**
 * Find work items linked to raw `vstfs:///` artifact URIs and structured Git
 * artifacts (pull request, commit, branch), optionally hydrating details.
 */
export async function listWorkItemsForArtifact(
  connection: WebApi,
  options: ListWorkItemsForArtifactOptions,
): Promise<ListWorkItemsForArtifactResult> {
  const rawUris = normalizeRawArtifactUris(options.artifactUris);
  const repositoryIds = collectRepositoryIds(options.gitArtifacts);

  try {
    const idsByRepository = new Map<string, ResolvedGitIds>();
    if (repositoryIds.length > 0) {
      const gitApi = await connection.getGitApi();
      await Promise.all(
        repositoryIds.map(async (repositoryId) => {
          const repository = await gitApi.getRepository(
            repositoryId,
            options.projectId,
          );
          idsByRepository.set(
            repositoryId,
            resolveGitIdsFromRepository(repositoryId, repository),
          );
        }),
      );
    }

    const builtUris = buildGitArtifactUris(
      options.gitArtifacts,
      idsByRepository,
    );
    const artifactUris = combineArtifactUris(rawUris, builtUris);

    const witApi = await connection.getWorkItemTrackingApi();
    const queryResult = await witApi.queryWorkItemsForArtifactUris(
      { artifactUris },
      options.projectId,
    );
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
        { batchSize: MAX_WORK_ITEM_BATCH_SIZE },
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
