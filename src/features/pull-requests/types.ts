import type {
  GitPullRequest,
  Comment,
  GitPullRequestCommentThread,
  CommentPosition,
  IdentityRefWithVote,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';

export type PullRequest = GitPullRequest;

/**
 * Extended Comment type with string enum values
 */
export interface CommentWithStringEnums extends Omit<Comment, 'commentType'> {
  commentType?: string | undefined;
  filePath?: string | undefined;
  leftFileStart?: CommentPosition | undefined;
  leftFileEnd?: CommentPosition | undefined;
  rightFileStart?: CommentPosition | undefined;
  rightFileEnd?: CommentPosition | undefined;
}

/**
 * Extended GitPullRequestCommentThread type with string enum values
 */
export interface CommentThreadWithStringEnums extends Omit<
  GitPullRequestCommentThread,
  'status' | 'comments'
> {
  status?: string | undefined;
  comments?: CommentWithStringEnums[] | undefined;
}

/**
 * Response type for add comment operations
 */
export interface AddCommentResponse {
  comment: CommentWithStringEnums;
  thread?: CommentThreadWithStringEnums;
}

/**
 * Options for creating a pull request
 */
export interface CreatePullRequestOptions {
  organizationId?: string | undefined;
  title: string;
  description?: string | undefined;
  sourceRefName: string;
  targetRefName: string;
  reviewers?: string[] | undefined;
  isDraft?: boolean | undefined;
  workItemRefs?: number[] | undefined;
  tags?: string[] | undefined;
  additionalProperties?: Record<string, string | number | boolean> | undefined;
}

/**
 * Options for listing pull requests
 */
export interface ListPullRequestsOptions {
  projectId: string;
  repositoryId: string;
  status?: 'all' | 'active' | 'completed' | 'abandoned' | undefined;
  creatorId?: string | undefined;
  reviewerId?: string | undefined;
  sourceRefName?: string | undefined;
  targetRefName?: string | undefined;
  top?: number | undefined;
  skip?: number | undefined;
}

/**
 * Options for getting pull request comments
 */
export interface GetPullRequestCommentsOptions {
  projectId: string;
  repositoryId: string;
  pullRequestId: number;
  threadId?: number | undefined;
  includeDeleted?: boolean | undefined;
  top?: number | undefined;
}

/**
 * Options for adding a comment to a pull request
 */
export interface AddPullRequestCommentOptions {
  projectId: string;
  repositoryId?: string | undefined;
  pullRequestId: number;
  content: string;
  // For responding to an existing comment
  threadId?: number | undefined;
  parentCommentId?: number | undefined;
  // For file comments (new threads)
  filePath?: string | undefined;
  lineNumber?: number | undefined;
  endLineNumber?: number | undefined;
  // Additional options
  status?:
    | 'active'
    | 'fixed'
    | 'wontFix'
    | 'closed'
    | 'pending'
    | 'byDesign'
    | 'unknown'
    | undefined;
}

/**
 * Options for updating a pull request
 */
export interface UpdatePullRequestOptions {
  organizationId?: string | undefined;
  projectId: string;
  repositoryId: string;
  pullRequestId: number;
  title?: string | undefined;
  description?: string | undefined;
  status?: 'active' | 'abandoned' | 'completed' | undefined;
  isDraft?: boolean | undefined;
  addWorkItemIds?: number[] | undefined;
  removeWorkItemIds?: number[] | undefined;
  addReviewers?: string[] | undefined; // Array of reviewer identifiers (email or ID)
  removeReviewers?: string[] | undefined; // Array of reviewer identifiers (email or ID)
  addTags?: string[] | undefined;
  removeTags?: string[] | undefined;
  additionalProperties?: Record<string, string | number | boolean> | undefined;
}

/**
 * Options for updating a pull request thread status
 */
export interface UpdatePullRequestThreadStatusOptions {
  projectId?: string | undefined;
  organizationId?: string | undefined;
  repositoryId?: string | undefined;
  pullRequestId: number;
  threadId: number;
  status:
    | 'active'
    | 'fixed'
    | 'wontFix'
    | 'closed'
    | 'pending'
    | 'byDesign'
    | 'unknown';
}

/**
 * Response type for updating a pull request thread status
 */
export interface UpdatePullRequestThreadStatusResponse {
  thread: CommentThreadWithStringEnums;
}

/**
 * Supported merge strategy string names for completing a pull request
 */
export type PullRequestMergeStrategyName =
  | 'noFastForward'
  | 'squash'
  | 'rebase'
  | 'rebaseMerge';

/**
 * Options for merging or completing a pull request
 */
export interface MergePullRequestOptions {
  projectId?: string | undefined;
  repositoryId?: string | undefined;
  pullRequestId: number;
  mergeStrategy?: PullRequestMergeStrategyName | undefined;
  deleteSourceBranch?: boolean | undefined;
  transitionWorkItems?: boolean | undefined;
  mergeCommitMessage?: string | undefined;
  bypassPolicy?: boolean | undefined;
  bypassReason?: string | undefined;
  autoComplete?: boolean | undefined;
  autoCompleteIgnoreConfigIds?: number[] | undefined;
  lastMergeSourceCommitId?: string | undefined;
}

/**
 * Friendly string labels for Azure DevOps pull request votes
 */
export type PullRequestVoteString =
  | 'approved'
  | 'approvedWithSuggestions'
  | 'noVote'
  | 'waitingForAuthor'
  | 'rejected';

/**
 * Exact numeric Azure DevOps pull request vote values
 */
export type PullRequestNumericVote = 10 | 5 | 0 | -5 | -10;

/**
 * Accepted vote input (numeric or friendly string)
 */
export type PullRequestVoteInput =
  | PullRequestNumericVote
  | PullRequestVoteString;

/**
 * Options for voting on a pull request
 */
export interface VotePullRequestOptions {
  projectId?: string | undefined;
  organizationId?: string | undefined;
  repositoryId?: string | undefined;
  pullRequestId: number;
  vote: PullRequestVoteInput;
  reviewerId?: string | undefined;
  isRequired?: boolean | undefined;
  isReapprove?: boolean | undefined;
  hasDeclined?: boolean | undefined;
}

/**
 * Response returned by vote_pull_request
 */
export interface VotePullRequestResponse extends IdentityRefWithVote {
  pullRequestId: number;
  repositoryId: string;
  voteLabel: PullRequestVoteString;
}

/**
 * Supported actions for managing pull request reviewers
 */
export type ManagePullRequestReviewersAction =
  | 'list'
  | 'add'
  | 'update'
  | 'remove';

/**
 * Reviewer entry accepted in manage_pull_request_reviewers
 */
export type ReviewerInput =
  | string
  | {
      id?: string | undefined;
      reviewer?: string | undefined;
      isRequired?: boolean | undefined;
    };

/**
 * Options for managing pull request reviewers
 */
export interface ManagePullRequestReviewersOptions {
  projectId?: string | undefined;
  organizationId?: string | undefined;
  repositoryId?: string | undefined;
  pullRequestId: number;
  action: ManagePullRequestReviewersAction;
  reviewers?: ReviewerInput[] | undefined;
  reviewerId?: string | undefined;
  isRequired?: boolean | undefined;
}

/**
 * Per-reviewer outcome for add/update/remove mutations
 */
export interface ReviewerMutationResult {
  input: string;
  id?: string;
  status: 'succeeded' | 'failed';
  reviewer?: IdentityRefWithVote;
  error?: string;
}

/**
 * Response for manage_pull_request_reviewers list action
 */
export interface ManagePullRequestReviewersListResponse {
  action: 'list';
  pullRequestId: number;
  repositoryId: string;
  count: number;
  reviewers: IdentityRefWithVote[];
}

/**
 * Response for manage_pull_request_reviewers add/update/remove actions
 */
export interface ManagePullRequestReviewersMutationResponse {
  action: 'add' | 'update' | 'remove';
  pullRequestId: number;
  repositoryId: string;
  results: ReviewerMutationResult[];
  succeeded: ReviewerMutationResult[];
  failed: ReviewerMutationResult[];
  hasErrors: boolean;
}

export type ManagePullRequestReviewersResponse =
  | ManagePullRequestReviewersListResponse
  | ManagePullRequestReviewersMutationResponse;
