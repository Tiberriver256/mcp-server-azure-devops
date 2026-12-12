import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import {
  normalizeUpdatedPrComment,
  validatePrCommentEditInput,
} from '../pr-comment-core.ts';
import type { UpdatePullRequestCommentResult } from '../pr-comment-core.ts';

export interface UpdatePullRequestCommentOptions {
  readonly projectId: string;
  readonly repositoryId?: string;
  readonly pullRequestId: number;
  readonly threadId: number;
  readonly commentId: number;
  readonly content: string;
}

/**
 * Edit the markdown content of an existing pull request comment.
 */
export async function updatePullRequestComment(
  connection: WebApi,
  options: UpdatePullRequestCommentOptions,
): Promise<UpdatePullRequestCommentResult> {
  try {
    const validated = validatePrCommentEditInput({
      pullRequestId: options.pullRequestId,
      threadId: options.threadId,
      commentId: options.commentId,
      content: options.content,
    });

    const gitApi = await connection.getGitApi();
    let resolvedRepositoryId = options.repositoryId?.trim();
    if (!resolvedRepositoryId) {
      const pr = await gitApi.getPullRequestById(
        validated.pullRequestId,
        options.projectId,
      );
      resolvedRepositoryId = pr?.repository?.id;
    }

    if (!resolvedRepositoryId) {
      throw new AzureDevOpsValidationError(
        'repositoryId is required (or must be derivable from pullRequestId)',
      );
    }

    const updated = await gitApi.updateComment(
      { content: validated.content },
      resolvedRepositoryId,
      validated.pullRequestId,
      validated.threadId,
      validated.commentId,
      options.projectId,
    );

    if (!updated) {
      throw new AzureDevOpsResourceNotFoundError(
        `Comment ${validated.commentId} in thread ${validated.threadId} on pull request ${validated.pullRequestId} was not found`,
      );
    }

    return normalizeUpdatedPrComment(updated, {
      projectId: options.projectId,
      repositoryId: resolvedRepositoryId,
      pullRequestId: validated.pullRequestId,
      threadId: validated.threadId,
      commentId: validated.commentId,
      fallbackContent: validated.content,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to update pull request comment: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
