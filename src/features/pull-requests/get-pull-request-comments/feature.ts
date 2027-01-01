import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import type {
  GetPullRequestCommentsOptions,
  CommentThreadWithStringEnums,
} from '../types.ts';
import type { GitPullRequestCommentThread } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  transformCommentThreadStatus,
  transformCommentType,
} from '../../../shared/enums/index.ts';

/**
 * Get comments from a pull request
 *
 * @param connection The Azure DevOps WebApi connection
 * @param projectId The ID or name of the project
 * @param repositoryId The ID or name of the repository
 * @param pullRequestId The ID of the pull request
 * @param options Options for filtering comments
 * @returns Array of comment threads with their comments
 */
export async function getPullRequestComments(
  connection: WebApi,
  projectId: string,
  repositoryId: string,
  pullRequestId: number,
  options: GetPullRequestCommentsOptions,
): Promise<CommentThreadWithStringEnums[]> {
  try {
    const gitApi = await connection.getGitApi();

    if (options.threadId) {
      // If a specific thread is requested, only return that thread
      const thread = await gitApi.getPullRequestThread(
        repositoryId,
        pullRequestId,
        options.threadId,
        projectId,
      );
      if (!thread) {
        throw new AzureDevOpsResourceNotFoundError(
          `Comment thread ${options.threadId} not found on pull request ${pullRequestId} in repository '${repositoryId}'`,
        );
      }
      if (!options.includeDeleted && thread.isDeleted) {
        return [];
      }
      return [transformThread(thread, options.includeDeleted === true)];
    } else {
      // Get all threads without passing $baseIteration (5th param is $baseIteration, not includeDeleted)
      const threads = await gitApi.getThreads(
        repositoryId,
        pullRequestId,
        projectId,
      );
      if (!threads) {
        throw new AzureDevOpsResourceNotFoundError(
          `Pull request ${pullRequestId} or repository '${repositoryId}' not found in project '${projectId}'`,
        );
      }

      const includeDeleted = options.includeDeleted === true;
      const filteredThreads = threads.filter(
        (thread) => includeDeleted || !thread.isDeleted,
      );
      const transformedThreads = filteredThreads.map((thread) =>
        transformThread(thread, includeDeleted),
      );
      if (options.top) {
        return transformedThreads.slice(0, options.top);
      }
      return transformedThreads;
    }
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to get pull request comments: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Transform a comment thread to include filePath and lineNumber fields
 * @param thread The original comment thread
 * @returns Transformed comment thread with additional fields
 */
function transformThread(
  thread: GitPullRequestCommentThread,
  includeDeleted = false,
): CommentThreadWithStringEnums {
  if (!thread.comments) {
    return {
      ...thread,
      status: transformCommentThreadStatus(thread.status),
      comments: undefined,
    };
  }

  // Get file path and positions from thread context
  const filePath = thread.threadContext?.filePath;
  const leftFileStart =
    thread.threadContext && 'leftFileStart' in thread.threadContext
      ? thread.threadContext.leftFileStart
      : undefined;
  const leftFileEnd =
    thread.threadContext && 'leftFileEnd' in thread.threadContext
      ? thread.threadContext.leftFileEnd
      : undefined;
  const rightFileStart =
    thread.threadContext && 'rightFileStart' in thread.threadContext
      ? thread.threadContext.rightFileStart
      : undefined;
  const rightFileEnd =
    thread.threadContext && 'rightFileEnd' in thread.threadContext
      ? thread.threadContext.rightFileEnd
      : undefined;

  const visibleComments = includeDeleted
    ? thread.comments
    : thread.comments.filter((comment) => !comment.isDeleted);

  // Transform each comment to include the new fields and string enums
  const transformedComments = visibleComments.map((comment) => ({
    ...comment,
    filePath,
    leftFileStart,
    leftFileEnd,
    rightFileStart,
    rightFileEnd,
    // Transform enum values to strings
    commentType: transformCommentType(comment.commentType),
  }));

  return {
    ...thread,
    comments: transformedComments,
    // Transform thread status to string
    status: transformCommentThreadStatus(thread.status),
  };
}
