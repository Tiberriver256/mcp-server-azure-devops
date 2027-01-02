import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import { listBranches } from '../list-branches/feature.ts';
import { listRepositories } from '../list-repositories/feature.ts';
import {
  MAX_MY_BRANCHES_TOP,
  aggregateMyBranches,
  normalizeMyBranchPrefixFilter,
  selectRepositoriesForBranchScan,
  validateMyBranchesLimits,
} from './my-branches.ts';
import type {
  ListMyBranchesResult,
  RepositoryBranchBatch,
} from './my-branches.ts';

export interface ListMyBranchesOptions {
  readonly projectId: string;
  readonly repositoryId?: string | undefined;
  readonly filter?: string | undefined;
  readonly filterContains?: string | undefined;
  readonly includeStatuses?: boolean | undefined;
  readonly includeStats?: boolean | undefined;
  readonly top?: number | undefined;
  readonly maxRepositories?: number | undefined;
}

const REPO_FANOUT_CONCURRENCY = 5;

function isAbortError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    if (current.name === 'AbortError') {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/**
 * List Git branches created by the authenticated caller in one repository or
 * across up to `maxRepositories` repositories in a project (Cloud and Server 2019–2022).
 */
export async function listMyBranches(
  connection: WebApi,
  options: ListMyBranchesOptions,
  execution?: ToolExecutionOptions,
): Promise<ListMyBranchesResult> {
  try {
    throwIfAborted(execution?.signal);
    const { top, maxRepositories } = validateMyBranchesLimits(
      options.top,
      options.maxRepositories,
    );
    const hasClientPrefixFilter =
      normalizeMyBranchPrefixFilter(options.filter) !== undefined;
    const perRepoFetchTop = hasClientPrefixFilter ? MAX_MY_BRANCHES_TOP : top;
    const explicitRepoId = options.repositoryId?.trim() || undefined;

    if (explicitRepoId) {
      const response = await listBranches(connection, {
        projectId: options.projectId,
        repositoryId: explicitRepoId,
        includeMyBranches: true,
        filterContains: options.filterContains,
        includeStatuses: options.includeStatuses,
        includeStats: options.includeStats,
        top: perRepoFetchTop,
      });

      return aggregateMyBranches({
        projectId: options.projectId,
        repositoryId: explicitRepoId,
        batches: [
          {
            repositoryId: explicitRepoId,
            repositoryName: explicitRepoId,
            branches: response.branches,
            continuationToken: response.continuationToken,
          },
        ],
        filter: options.filter,
        filterContains: options.filterContains,
        top,
        scannedRepositories: 1,
        truncatedRepositories: 0,
      });
    }

    const repos = await listRepositories(connection, {
      projectId: options.projectId,
    });
    throwIfAborted(execution?.signal);

    const plan = selectRepositoriesForBranchScan(repos, maxRepositories);
    const batches = await mapWithConcurrency<
      (typeof plan.selected)[number],
      RepositoryBranchBatch
    >(plan.selected, REPO_FANOUT_CONCURRENCY, async (repo, index) => {
      throwIfAborted(execution?.signal);
      try {
        const response = await listBranches(connection, {
          projectId: options.projectId,
          repositoryId: repo.id,
          includeMyBranches: true,
          filterContains: options.filterContains,
          includeStatuses: options.includeStatuses,
          includeStats: options.includeStats,
          top: perRepoFetchTop,
        });
        await execution?.reportProgress?.(
          index + 1,
          plan.selected.length,
          `Scanned repository ${repo.name} (${index + 1}/${plan.selected.length})`,
        );
        return {
          repositoryId: repo.id,
          repositoryName: repo.name,
          branches: response.branches,
          continuationToken: response.continuationToken,
        };
      } catch (error) {
        if (
          execution?.signal?.aborted ||
          isAbortError(error) ||
          error instanceof AzureDevOpsAuthenticationError
        ) {
          throw error;
        }
        await execution?.reportProgress?.(
          index + 1,
          plan.selected.length,
          `Skipped inaccessible repository ${repo.name} (${index + 1}/${plan.selected.length})`,
        );
        return {
          repositoryId: repo.id,
          repositoryName: repo.name,
          branches: [],
        };
      }
    });

    return aggregateMyBranches({
      projectId: options.projectId,
      batches,
      filter: options.filter,
      filterContains: options.filterContains,
      top,
      scannedRepositories: plan.scannedRepositories,
      truncatedRepositories: plan.truncatedRepositories,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to list my branches: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
