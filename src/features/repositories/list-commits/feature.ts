import type { WebApi } from 'azure-devops-node-api';
import { GitVersionType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { normalizeGitBranchName } from '../../../shared/domain/ado-identifiers.ts';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import { buildBatchGitChangesDiffs } from '../../../shared/utils/git-diff.ts';
import type {
  CommitWithContent,
  ListCommitsOptions,
  ListCommitsResponse,
} from '../types.ts';

export const COMMIT_CHANGES_CONCURRENCY = 6;

/**
 * List commits on a branch including their file-level diffs with bounded
 * concurrency, blob size limits, and binary file guards.
 */
export async function listCommits(
  connection: WebApi,
  options: ListCommitsOptions,
  execution?: ToolExecutionOptions,
): Promise<ListCommitsResponse> {
  try {
    throwIfAborted(execution?.signal);
    const gitApi = await connection.getGitApi();
    throwIfAborted(execution?.signal);
    const branchName = normalizeGitBranchName(options.branchName);
    const commits = await gitApi.getCommits(
      options.repositoryId,
      {
        itemVersion: {
          version: branchName,
          versionType: GitVersionType.Branch,
        },
        $top: options.top ?? 10,
        ...(options.skip !== undefined ? { $skip: options.skip } : {}),
      },
      options.projectId,
    );
    throwIfAborted(execution?.signal);

    if (!commits) {
      throw new AzureDevOpsResourceNotFoundError(
        `Repository '${options.repositoryId}' or branch '${branchName}' not found in project '${options.projectId}'`,
      );
    }

    if (commits.length === 0) {
      return { commits: [] };
    }

    const validCommits = commits.filter(
      (commit): commit is typeof commit & { commitId: string } =>
        Boolean(commit.commitId),
    );

    if (validCommits.length === 0) {
      return { commits: [] };
    }

    const toBaseCommit = (
      commit: (typeof validCommits)[number],
    ): CommitWithContent => ({
      commitId: commit.commitId,
      ...(commit.comment !== undefined ? { comment: commit.comment } : {}),
      ...(commit.author !== undefined ? { author: commit.author } : {}),
      ...(commit.committer !== undefined
        ? { committer: commit.committer }
        : {}),
      ...(commit.url !== undefined ? { url: commit.url } : {}),
      ...(commit.parents !== undefined ? { parents: commit.parents } : {}),
    });

    const includeDiffs = options.includeDiffs ?? true;
    if (!includeDiffs) {
      const commitsMetadataOnly: CommitWithContent[] =
        validCommits.map(toBaseCommit);
      return { commits: commitsMetadataOnly };
    }

    const commitChangesList = await mapWithConcurrency(
      validCommits,
      COMMIT_CHANGES_CONCURRENCY,
      async (commit) => {
        throwIfAborted(execution?.signal);
        const changes = await gitApi.getChanges(
          commit.commitId,
          options.repositoryId,
          options.projectId,
        );
        throwIfAborted(execution?.signal);
        return changes;
      },
    );
    throwIfAborted(execution?.signal);

    const changeGroups = commitChangesList.map(
      (commitChanges) => commitChanges?.changes ?? [],
    );

    const groupedFiles = await buildBatchGitChangesDiffs(
      gitApi,
      options.repositoryId,
      options.projectId,
      changeGroups,
      execution?.signal !== undefined
        ? { signal: execution.signal }
        : undefined,
    );
    throwIfAborted(execution?.signal);

    const commitsWithContent: CommitWithContent[] = validCommits.map(
      (commit, index) => {
        const files = groupedFiles[index];
        return {
          ...toBaseCommit(commit),
          ...(files !== undefined ? { files } : {}),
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
