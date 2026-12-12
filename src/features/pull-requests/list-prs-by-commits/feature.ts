import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import {
  buildPullRequestQueryInput,
  normalizeCommitShas,
  normalizePullRequestsByCommitsResult,
} from '../pr-commits-core.ts';
import type {
  ListPrsByCommitsResult,
  PrCommitQueryType,
} from '../pr-commits-core.ts';

export interface ListPrsByCommitsOptions {
  readonly projectId: string;
  readonly repositoryId: string;
  readonly commits: readonly string[];
  readonly queryType?: PrCommitQueryType;
}

/**
 * Query pull requests associated with one or more commit SHAs in a repository.
 */
export async function listPrsByCommits(
  connection: WebApi,
  options: ListPrsByCommitsOptions,
): Promise<ListPrsByCommitsResult> {
  try {
    const queryType: PrCommitQueryType = options.queryType ?? 'lastMergeCommit';
    const normalizedCommits = normalizeCommitShas(options.commits);
    const queryInput = buildPullRequestQueryInput(normalizedCommits, queryType);

    const gitApi = await connection.getGitApi();
    const rawQuery = await gitApi.getPullRequestQuery(
      queryInput,
      options.repositoryId,
      options.projectId,
    );

    if (!rawQuery) {
      throw new AzureDevOpsResourceNotFoundError(
        `No pull request query result returned for repository '${options.repositoryId}'`,
      );
    }

    return normalizePullRequestsByCommitsResult(rawQuery, {
      projectId: options.projectId,
      repositoryId: options.repositoryId,
      queryType,
      commits: normalizedCommits,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to list pull requests by commits: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
