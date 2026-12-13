import type { Comment } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';

const COMMENT_TYPE_LABEL_BY_CODE: Readonly<Record<number, string>> = {
  0: 'unknown',
  1: 'text',
  2: 'codeChange',
  3: 'system',
};

export interface PrCommentAuthorSummary {
  readonly id?: string;
  readonly displayName?: string;
  readonly uniqueName?: string;
}

export interface ValidatedPrCommentEditInput {
  readonly pullRequestId: number;
  readonly threadId: number;
  readonly commentId: number;
  readonly content: string;
}

export interface UpdatePullRequestCommentResult {
  readonly projectId: string;
  readonly repositoryId: string;
  readonly pullRequestId: number;
  readonly threadId: number;
  readonly commentId: number;
  readonly content: string;
  readonly commentType?: string;
  readonly author?: PrCommentAuthorSummary;
  readonly publishedDate?: string;
  readonly lastUpdatedDate?: string;
  readonly lastContentUpdatedDate?: string;
  readonly isDeleted: boolean;
}

function assertPositiveInt(value: number, fieldName: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new AzureDevOpsValidationError(
      `${fieldName} must be a positive integer`,
    );
  }
  return value;
}

/**
 * Validate inputs for editing a pull request comment.
 */
export function validatePrCommentEditInput(input: {
  readonly pullRequestId: number;
  readonly threadId: number;
  readonly commentId: number;
  readonly content: string;
}): ValidatedPrCommentEditInput {
  const pullRequestId = assertPositiveInt(input.pullRequestId, 'pullRequestId');
  const threadId = assertPositiveInt(input.threadId, 'threadId');
  const commentId = assertPositiveInt(input.commentId, 'commentId');

  if (input.content.trim().length === 0) {
    throw new AzureDevOpsValidationError('content must be a non-empty string');
  }

  return {
    pullRequestId,
    threadId,
    commentId,
    content: input.content,
  };
}

function isDate(value: unknown): value is Date {
  return Object.prototype.toString.call(value) === '[object Date]';
}

function toIsoDateString(
  value: Date | string | null | undefined,
): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (isDate(value)) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  return undefined;
}

function normalizeCommentType(commentType: unknown): string | undefined {
  if (typeof commentType === 'number') {
    return COMMENT_TYPE_LABEL_BY_CODE[commentType];
  }
  if (typeof commentType === 'string') {
    const trimmed = commentType.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function normalizeAuthor(
  author:
    | { id?: string; displayName?: string; uniqueName?: string }
    | undefined,
): PrCommentAuthorSummary | undefined {
  if (!author) {
    return undefined;
  }
  const summary: PrCommentAuthorSummary = {
    ...(author.id ? { id: author.id } : {}),
    ...(author.displayName ? { displayName: author.displayName } : {}),
    ...(author.uniqueName ? { uniqueName: author.uniqueName } : {}),
  };
  return Object.keys(summary).length > 0 ? summary : undefined;
}

/**
 * Normalize the updated pull request comment response into a structured result.
 */
export function normalizeUpdatedPrComment(
  comment: Comment,
  context: {
    readonly projectId: string;
    readonly repositoryId: string;
    readonly pullRequestId: number;
    readonly threadId: number;
    readonly commentId: number;
    readonly fallbackContent: string;
  },
): UpdatePullRequestCommentResult {
  const commentType = normalizeCommentType(comment.commentType);
  const author = normalizeAuthor(comment.author);
  const publishedDate = toIsoDateString(comment.publishedDate);
  const lastUpdatedDate = toIsoDateString(comment.lastUpdatedDate);
  const lastContentUpdatedDate = toIsoDateString(
    comment.lastContentUpdatedDate,
  );

  return {
    projectId: context.projectId,
    repositoryId: context.repositoryId,
    pullRequestId: context.pullRequestId,
    threadId: context.threadId,
    commentId:
      typeof comment.id === 'number' &&
      Number.isInteger(comment.id) &&
      comment.id > 0
        ? comment.id
        : context.commentId,
    content: comment.content ?? context.fallbackContent,
    ...(commentType ? { commentType } : {}),
    ...(author ? { author } : {}),
    ...(publishedDate ? { publishedDate } : {}),
    ...(lastUpdatedDate ? { lastUpdatedDate } : {}),
    ...(lastContentUpdatedDate ? { lastContentUpdatedDate } : {}),
    isDeleted: comment.isDeleted === true,
  };
}
