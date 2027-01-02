import type {
  WorkItem,
  WorkItemReference,
  Comment,
  CommentList,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';

export type WorkItemQueryType = 'flat' | 'tree' | 'oneHop';

/**
 * Options for listing work items
 */
export interface ListWorkItemsOptions {
  projectId: string;
  teamId?: string | undefined;
  queryId?: string | undefined;
  wiql?: string | undefined;
  top?: number | undefined;
  skip?: number | undefined;
  /** Additional fields to include beyond the default four (Id, Title, State, AssignedTo). */
  fields?: string[] | undefined;
  /** Optional known Azure DevOps query type hint (for example, from `getSavedQuery` metadata). */
  queryType?: WorkItemQueryType | undefined;
}

export type DescriptionFormat = 'html' | 'markdown';
export type CommentTextFormat = 'markdown' | 'html';
export type WorkItemExpandOption =
  | 'none'
  | 'relations'
  | 'fields'
  | 'links'
  | 'all';

/**
 * Options for creating a work item
 */
export interface CreateWorkItemOptions {
  title: string;
  description?: string | undefined;
  descriptionFormat?: DescriptionFormat | undefined;
  assignedTo?: string | undefined;
  areaPath?: string | undefined;
  iterationPath?: string | undefined;
  priority?: number | undefined;
  parentId?: number | undefined;
  tags?: string[] | undefined;
  additionalFields?:
    | Record<string, string | number | boolean | null>
    | undefined;
}

/**
 * Options for updating a work item
 */
export interface UpdateWorkItemOptions {
  title?: string | undefined;
  description?: string | undefined;
  descriptionFormat?: DescriptionFormat | undefined;
  assignedTo?: string | undefined;
  areaPath?: string | undefined;
  iterationPath?: string | undefined;
  priority?: number | undefined;
  state?: string | undefined;
  tags?: string[] | undefined;
  tagsToAdd?: string[] | undefined;
  tagsToRemove?: string[] | undefined;
  additionalFields?:
    | Record<string, string | number | boolean | null>
    | undefined;
}

/**
 * Options for getting work item comments
 */
export interface GetWorkItemCommentsOptions {
  workItemId: number;
  projectId?: string | undefined;
  top?: number | undefined;
  continuationToken?: string | undefined;
  includeDeleted?: boolean | undefined;
  expand?: 'none' | 'reactions' | 'renderedText' | 'all' | undefined;
  order?: 'asc' | 'desc' | undefined;
}

/**
 * Options for adding a comment to a work item
 */
export interface AddWorkItemCommentOptions {
  workItemId: number;
  text: string;
  projectId?: string | undefined;
  format?: CommentTextFormat | undefined;
}

/**
 * Result returned when adding a comment falls back to patching System.History
 * (e.g., on Azure DevOps Server 2019 RTM where the Comments CRUD API does not exist).
 */
export interface AddWorkItemCommentFallbackResult {
  workItemId: number;
  text: string;
  version?: number | undefined;
  url?: string | undefined;
  fallback: true;
  fallbackMethod: 'System.History';
}

/**
 * Result of adding a comment to a work item
 */
export type AddWorkItemCommentResult =
  | Comment
  | AddWorkItemCommentFallbackResult;

/**
 * Options for getting work item revisions
 */
export interface GetWorkItemRevisionsOptions {
  workItemId: number;
  projectId?: string | undefined;
  revisionNumber?: number | undefined;
  top?: number | undefined;
  skip?: number | undefined;
  expand?: WorkItemExpandOption | undefined;
}

/**
 * Options for creating an attachment on a work item
 */
export interface CreateWorkItemAttachmentOptions {
  filePath: string;
  fileName?: string | undefined;
  comment?: string | undefined;
}

/**
 * Options for getting an attachment from a work item
 */
export interface GetWorkItemAttachmentOptions {
  attachmentId: string;
  outputPath: string;
}

/**
 * Result of getting an attachment
 */
export interface GetWorkItemAttachmentResult {
  filePath: string;
  fileName: string;
  size: number;
}

/**
 * Options for deleting an attachment from a work item
 */
export interface DeleteWorkItemAttachmentOptions {
  workItemId: number;
  attachmentId: string;
}

// Re-export WorkItem, WorkItemReference, Comment and CommentList types for convenience
export type { WorkItem, WorkItemReference, Comment, CommentList };
