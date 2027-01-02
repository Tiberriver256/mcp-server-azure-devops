import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import type { CommentTextFormat } from './types.ts';

export const COMMENTS_API_VERSION_V4 = '7.1-preview.4';
export const COMMENTS_API_VERSION_V3 = '7.0-preview.3';
/** `wit/comments` CRUD first shipped in Azure DevOps Server 2020 (`6.0-preview.3`). */
export const MIN_COMMENT_CRUD_RESOURCE_VERSION = 3;
/** `?format=markdown` needs `7.1-preview.4` (Azure DevOps Services). */
export const MIN_COMMENT_FORMAT_RESOURCE_VERSION = 4;

export interface CommentUpdateInput {
  readonly workItemId: number;
  readonly commentId: number;
  readonly text: string;
  readonly format?: CommentTextFormat | undefined;
}

export interface CommentLocationLike {
  readonly resourceVersion?: number | string | undefined;
}

export interface CommentUpdatePlan {
  readonly apiVersion: string;
  readonly queryParams?: { readonly format: CommentTextFormat };
}

function requirePositiveInteger(label: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new AzureDevOpsValidationError(`${label} must be a positive integer`);
  }
}

/**
 * Validate `update_work_item_comment` input and trim the comment text.
 */
export function validateCommentUpdateInput(
  input: CommentUpdateInput,
): CommentUpdateInput {
  requirePositiveInteger('workItemId', input.workItemId);
  requirePositiveInteger('commentId', input.commentId);
  const text = input.text.trim();
  if (!text) {
    throw new AzureDevOpsValidationError('Comment text must not be empty');
  }
  return {
    workItemId: input.workItemId,
    commentId: input.commentId,
    text,
    ...(input.format === undefined ? {} : { format: input.format }),
  };
}

/**
 * Negotiate the `wit/comments` API version for an update from the probed
 * resource location.
 *
 * - No location, or `resourceVersion < 3`: Server 2019 and older expose only a
 *   read-only comments resource, so editing is unsupported.
 * - `resourceVersion >= 4` (Services, `7.1-preview.4`): `format` is honored.
 * - `resourceVersion 3` (Server 2020 and 2022): HTML only. An explicit
 *   `markdown` request fails instead of silently storing Markdown source as
 *   HTML, because an edit would overwrite the existing comment.
 */
export function planCommentUpdate(
  location: CommentLocationLike | undefined,
  format: CommentTextFormat | undefined,
): CommentUpdatePlan {
  const resourceVersion = Number(location?.resourceVersion ?? 0);
  if (
    location === undefined ||
    !Number.isFinite(resourceVersion) ||
    resourceVersion < MIN_COMMENT_CRUD_RESOURCE_VERSION
  ) {
    throw new AzureDevOpsValidationError(
      'Editing work item comments requires Azure DevOps Server 2020 or later (wit/comments api-version >= 6.0-preview.3); this server only exposes read-only comments',
    );
  }

  if (resourceVersion >= MIN_COMMENT_FORMAT_RESOURCE_VERSION) {
    return {
      apiVersion: COMMENTS_API_VERSION_V4,
      ...(format === undefined ? {} : { queryParams: { format } }),
    };
  }

  if (format === 'markdown') {
    throw new AzureDevOpsValidationError(
      "format 'markdown' requires wit/comments api-version >= 7.1-preview.4 (Azure DevOps Services); this server supports HTML comments only",
    );
  }
  return { apiVersion: COMMENTS_API_VERSION_V3 };
}
