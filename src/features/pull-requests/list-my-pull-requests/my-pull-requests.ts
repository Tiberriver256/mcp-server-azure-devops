import type {
  GitPullRequest,
  IdentityRefWithVote,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';

export const MY_PR_ROLES = ['all', 'author', 'reviewer'] as const;
export type MyPullRequestRole = (typeof MY_PR_ROLES)[number];

export const MY_PR_STATUSES = [
  'active',
  'completed',
  'abandoned',
  'all',
] as const;
export type MyPullRequestStatus = (typeof MY_PR_STATUSES)[number];

export type PullRequestParticipationRole = 'author' | 'reviewer' | 'both';

export const DEFAULT_MY_PR_TOP = 25;
export const MAX_MY_PR_TOP = 100;

const PR_STATUS_CODE_MAP: Readonly<Record<MyPullRequestStatus, number>> = {
  active: 1,
  abandoned: 2,
  completed: 3,
  all: 4,
};

const PR_STATUS_LABEL_BY_CODE: Readonly<Record<number, string>> = {
  1: 'active',
  2: 'abandoned',
  3: 'completed',
  4: 'all',
};

const VOTE_LABEL_BY_NUMBER: Readonly<Record<number, string>> = {
  10: 'approved',
  5: 'approvedWithSuggestions',
  0: 'noVote',
  '-5': 'waitingForAuthor',
  '-10': 'rejected',
};

const MERGE_STATUS_LABEL_BY_CODE: Readonly<Record<number, string>> = {
  0: 'notSet',
  1: 'queued',
  2: 'conflicts',
  3: 'succeeded',
  4: 'rejectedByPolicy',
  5: 'failure',
};

export interface MyPullRequestIdentitySummary {
  readonly id?: string;
  readonly displayName?: string;
  readonly uniqueName?: string;
}

export interface MyPullRequestSummary {
  readonly pullRequestId: number;
  readonly title?: string;
  readonly status: string;
  readonly isDraft: boolean;
  readonly myRole: PullRequestParticipationRole;
  readonly myVote?: number;
  readonly myVoteLabel?: string;
  readonly repositoryId?: string;
  readonly repositoryName?: string;
  readonly sourceRefName?: string;
  readonly targetRefName?: string;
  readonly createdBy?: MyPullRequestIdentitySummary;
  readonly creationDate?: string;
  readonly closedDate?: string;
  readonly mergeStatus?: string;
  readonly url?: string;
}

export interface MergeMyPullRequestsInput {
  readonly currentUserId: string;
  readonly userDisplayName?: string;
  readonly projectId: string;
  readonly repositoryId?: string;
  readonly role: MyPullRequestRole;
  readonly status: MyPullRequestStatus;
  readonly authored?: readonly GitPullRequest[];
  readonly reviewing?: readonly GitPullRequest[];
  readonly top?: number;
  readonly skip?: number;
  readonly fetchedLimitPerQuery?: number;
}

export interface ListMyPullRequestsResult {
  readonly userId: string;
  readonly userDisplayName?: string;
  readonly projectId: string;
  readonly repositoryId?: string;
  readonly role: MyPullRequestRole;
  readonly status: MyPullRequestStatus;
  readonly count: number;
  readonly hasMore: boolean;
  readonly pullRequests: MyPullRequestSummary[];
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isDateLike(
  value: unknown,
): value is { getTime: () => number; toISOString: () => string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getTime' in value &&
    typeof value.getTime === 'function' &&
    'toISOString' in value &&
    typeof value.toISOString === 'function'
  );
}

function toIsoDate(value: Date | string | undefined): string | undefined {
  if (isDateLike(value)) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? value.toISOString() : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  }
  return undefined;
}

function parseSortableMs(iso?: string): number {
  return iso ? Date.parse(iso) : Number.NEGATIVE_INFINITY;
}

/**
 * Validate `top` (1..100, default 25) and `skip` (>= 0, default 0).
 */
export function validateMyPullRequestsPagination(
  top?: number,
  skip?: number,
): { readonly top: number; readonly skip: number } {
  const resolvedTop = top ?? DEFAULT_MY_PR_TOP;
  const resolvedSkip = skip ?? 0;

  if (
    !Number.isInteger(resolvedTop) ||
    resolvedTop < 1 ||
    resolvedTop > MAX_MY_PR_TOP
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid top value '${resolvedTop}'. Must be an integer between 1 and ${MAX_MY_PR_TOP}.`,
    );
  }
  if (!Number.isInteger(resolvedSkip) || resolvedSkip < 0) {
    throw new AzureDevOpsValidationError(
      `Invalid skip value '${resolvedSkip}'. Must be a non-negative integer.`,
    );
  }
  return { top: resolvedTop, skip: resolvedSkip };
}

/**
 * Map a pull request status string to its Azure DevOps `PullRequestStatus` wire integer.
 */
export function resolvePullRequestStatusCode(
  status: MyPullRequestStatus = 'active',
): number {
  return PR_STATUS_CODE_MAP[status];
}

/**
 * Format an Azure DevOps pull request status number or string into a lowercase label.
 */
export function formatPullRequestStatus(
  status: number | string | undefined,
): string {
  if (typeof status === 'number') {
    return PR_STATUS_LABEL_BY_CODE[status] ?? 'unknown';
  }
  const trimmed = asNonEmptyString(status);
  return trimmed ? trimmed.toLowerCase() : 'unknown';
}

/**
 * Map a numeric Azure DevOps reviewer vote to its canonical string label.
 */
export function formatPullRequestVoteLabel(
  vote: number | undefined,
): string | undefined {
  if (typeof vote !== 'number' || !Number.isFinite(vote)) {
    return undefined;
  }
  return VOTE_LABEL_BY_NUMBER[vote];
}

function formatMergeStatus(
  mergeStatus: number | string | undefined,
): string | undefined {
  if (typeof mergeStatus === 'number') {
    return MERGE_STATUS_LABEL_BY_CODE[mergeStatus];
  }
  return asNonEmptyString(mergeStatus);
}

function findMatchingReviewer(
  reviewers: readonly IdentityRefWithVote[] | undefined,
  normalizedUserId: string,
): IdentityRefWithVote | undefined {
  if (!reviewers || reviewers.length === 0) {
    return undefined;
  }
  for (const reviewer of reviewers) {
    const id = reviewer?.id?.trim().toLowerCase();
    if (id === normalizedUserId) {
      return reviewer;
    }
  }
  return undefined;
}

function summarizeIdentity(
  identity:
    | { id?: string; displayName?: string; uniqueName?: string }
    | undefined,
): MyPullRequestIdentitySummary | undefined {
  if (!identity) {
    return undefined;
  }
  const id = asNonEmptyString(identity.id);
  const displayName = asNonEmptyString(identity.displayName);
  const uniqueName = asNonEmptyString(identity.uniqueName);
  if (
    id === undefined &&
    displayName === undefined &&
    uniqueName === undefined
  ) {
    return undefined;
  }
  return {
    ...(id !== undefined ? { id } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(uniqueName !== undefined ? { uniqueName } : {}),
  };
}

function normalizePullRequestItem(
  pullRequestId: number,
  pr: GitPullRequest,
  normalizedUserId: string,
  fromAuthored: boolean,
  fromReviewing: boolean,
): MyPullRequestSummary {
  const reviewerEntry = findMatchingReviewer(pr.reviewers, normalizedUserId);
  const createdById = pr.createdBy?.id?.trim().toLowerCase();
  const isAuthor = fromAuthored || createdById === normalizedUserId;
  const isReviewer = fromReviewing || reviewerEntry !== undefined;

  const myRole: PullRequestParticipationRole =
    isAuthor && isReviewer ? 'both' : isAuthor ? 'author' : 'reviewer';

  const myVote =
    typeof reviewerEntry?.vote === 'number' &&
    Number.isFinite(reviewerEntry.vote)
      ? reviewerEntry.vote
      : undefined;
  const myVoteLabel = formatPullRequestVoteLabel(myVote);

  const title = asNonEmptyString(pr.title);
  const repositoryId = asNonEmptyString(pr.repository?.id);
  const repositoryName = asNonEmptyString(pr.repository?.name);
  const sourceRefName = asNonEmptyString(pr.sourceRefName);
  const targetRefName = asNonEmptyString(pr.targetRefName);
  const createdBy = summarizeIdentity(pr.createdBy);
  const creationDate = toIsoDate(pr.creationDate);
  const closedDate = toIsoDate(pr.closedDate);
  const mergeStatus = formatMergeStatus(pr.mergeStatus);
  const url = asNonEmptyString(pr.url);

  return {
    pullRequestId,
    ...(title !== undefined ? { title } : {}),
    status: formatPullRequestStatus(pr.status),
    isDraft: Boolean(pr.isDraft),
    myRole,
    ...(myVote !== undefined ? { myVote } : {}),
    ...(myVoteLabel !== undefined ? { myVoteLabel } : {}),
    ...(repositoryId !== undefined ? { repositoryId } : {}),
    ...(repositoryName !== undefined ? { repositoryName } : {}),
    ...(sourceRefName !== undefined ? { sourceRefName } : {}),
    ...(targetRefName !== undefined ? { targetRefName } : {}),
    ...(createdBy !== undefined ? { createdBy } : {}),
    ...(creationDate !== undefined ? { creationDate } : {}),
    ...(closedDate !== undefined ? { closedDate } : {}),
    ...(mergeStatus !== undefined ? { mergeStatus } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

/**
 * Deduplicate authored and reviewing pull requests by `pullRequestId`, tag
 * `myRole` (`author` | `reviewer` | `both`) and `myVote`, sort newest-first
 * deterministically by `creationDate` (tie-break by `pullRequestId` descending),
 * and apply pagination cleanly.
 */
export function mergeMyPullRequests(
  input: MergeMyPullRequestsInput,
): ListMyPullRequestsResult {
  const userId = input.currentUserId.trim();
  if (!userId) {
    throw new AzureDevOpsValidationError('currentUserId must not be empty');
  }

  const { top, skip } = validateMyPullRequestsPagination(input.top, input.skip);
  const normalizedUserId = userId.toLowerCase();

  const byId = new Map<
    number,
    { pr: GitPullRequest; fromAuthored: boolean; fromReviewing: boolean }
  >();

  for (const pr of input.authored ?? []) {
    if (
      typeof pr?.pullRequestId !== 'number' ||
      !Number.isSafeInteger(pr.pullRequestId)
    ) {
      continue;
    }
    byId.set(pr.pullRequestId, {
      pr,
      fromAuthored: true,
      fromReviewing: false,
    });
  }

  for (const pr of input.reviewing ?? []) {
    if (
      typeof pr?.pullRequestId !== 'number' ||
      !Number.isSafeInteger(pr.pullRequestId)
    ) {
      continue;
    }
    const existing = byId.get(pr.pullRequestId);
    if (existing) {
      existing.fromReviewing = true;
    } else {
      byId.set(pr.pullRequestId, {
        pr,
        fromAuthored: false,
        fromReviewing: true,
      });
    }
  }

  const summaries: MyPullRequestSummary[] = [];
  for (const [pullRequestId, entry] of byId.entries()) {
    summaries.push(
      normalizePullRequestItem(
        pullRequestId,
        entry.pr,
        normalizedUserId,
        entry.fromAuthored,
        entry.fromReviewing,
      ),
    );
  }

  summaries.sort((a, b) => {
    const aMs = parseSortableMs(a.creationDate);
    const bMs = parseSortableMs(b.creationDate);
    if (aMs !== bMs) {
      return bMs - aMs;
    }
    return b.pullRequestId - a.pullRequestId;
  });

  const paged =
    input.role === 'all'
      ? summaries.slice(skip, skip + top)
      : summaries.slice(0, top);

  const authoredLen = input.authored?.length ?? 0;
  const reviewingLen = input.reviewing?.length ?? 0;
  const limit = input.fetchedLimitPerQuery ?? top;

  const hasMore =
    input.role === 'all'
      ? summaries.length > skip + paged.length ||
        authoredLen >= limit ||
        reviewingLen >= limit
      : summaries.length > paged.length ||
        (input.role === 'author'
          ? authoredLen >= limit
          : reviewingLen >= limit);

  const userDisplayName = asNonEmptyString(input.userDisplayName);
  const repositoryId = asNonEmptyString(input.repositoryId);

  return {
    userId,
    ...(userDisplayName !== undefined ? { userDisplayName } : {}),
    projectId: input.projectId,
    ...(repositoryId !== undefined ? { repositoryId } : {}),
    role: input.role,
    status: input.status,
    count: paged.length,
    hasMore,
    pullRequests: paged,
  };
}
