import type { WebApi } from 'azure-devops-node-api';
import { GitVersionType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { normalizeGitBranchName } from '../../../shared/domain/ado-identifiers.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import {
  BLOB_FETCH_CONCURRENCY,
  buildGitChangesDiffs,
} from '../../../shared/utils/git-diff.ts';
import type {
  CommitWithContent,
  ListCommitsOptions,
  ListCommitsResponse,
} from '../types.ts';

export const COMMIT_HYDRATION_CONCURRENCY = 4;

/**
 * List commits on a branch including their file-level diffs with bounded
 * concurrency, blob size limits, and binary file guards.
 */
export async function listCommits(
  connection: WebApi,
  options: ListCommitsOptions,
): Promise<ListCommitsResponse> {
  try {
    const gitApi = await connection.getGitApi();
    const branchName = normalizeGitBranchName(options.branchName);
    const commits = await gitApi.getCommits(
      options.repositoryId,
      {
        itemVersion: {
          version: branchName,
          versionType: GitVersionType.Branch,
        },
        $top: options.top ?? 10,
        $skip: options.skip,
      },
      options.projectId,
    );

    if (!commits || commits.length === 0) {
      return { commits: [] };
    }

    const validCommits = commits.filter(
      (commit): commit is typeof commit & { commitId: string } =>
        typeof commit.commitId === 'string' && commit.commitId.length > 0,
    );

    if (validCommits.length === 0) {
      return { commits: [] };
    }

    const activeCommitConcurrency = Math.min(
      COMMIT_HYDRATION_CONCURRENCY,
      validCommits.length,
    );
    const diffConcurrency = Math.max(
      1,
      Math.floor(BLOB_FETCH_CONCURRENCY / activeCommitConcurrency),
    );

    const commitsWithContent = await mapWithConcurrency(
      validCommits,
      activeCommitConcurrency,
      async (commit): Promise<CommitWithContent> => {
        const commitId = commit.commitId;
        const commitChanges = await gitApi.getChanges(
          commitId,
          options.repositoryId,
          options.projectId,
        );
        const changeEntries = commitChanges?.changes ?? [];
        const files = await buildGitChangesDiffs(
          gitApi,
          options.repositoryId,
          options.projectId,
          changeEntries,
          { concurrency: diffConcurrency },
        );

        return {
          commitId,
          comment: commit.comment,
          author: commit.author,
          committer: commit.committer,
          url: commit.url,
          parents: commit.parents,
          files,
        };
      },
    );

    return { commits: commitsWithContent };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to list commits: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
