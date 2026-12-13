import type {
  GitPullRequest,
  GitPullRequestQuery,
  GitPullRequestQueryType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';

export const PR_COMMITS_MAX = 100;
export const PR_COMMIT_QUERY_TYPES = ['lastMergeCommit', 'commit'] as const;
export type PrCommitQueryType = (typeof PR_COMMIT_QUERY_TYPES)[number];

const COMMIT_SHA_RE = /^[0-9a-fA-F]{4,40}$/;

export const PR_COMMIT_QUERY_TYPE_CODE: Readonly<
  Record<PrCommitQueryType, GitPullRequestQueryType>
> = {
  lastMergeCommit: 1,
  commit: 2,
};

const PR_STATUS_LABEL_BY_CODE: Readonly<Record<number, string>> = {
  1: 'active',
  2: 'abandoned',
  3: 'completed',
  4: 'all',
};

const MERGE_STATUS_LABEL_BY_CODE: Readonly<Record<number, string>> = {
  0: 'notSet',
  1: 'queued',
  2: 'conflicts',
  3: 'succeeded',
  4: 'rejectedByPolicy',
  5: 'failure',
};

export interface CommitPrIdentitySummary {
  readonly id?: string;
  readonly displayName?: string;
  readonly uniqueName?: string;
}

export interface CommitPullRequestSummary {
  readonly pullRequestId: number;
  readonly title?: string;
  readonly status: string;
  readonly isDraft: boolean;
  readonly repositoryId?: string;
  readonly repositoryName?: string;
  readonly sourceRefName?: string;
  readonly targetRefName?: string;
  readonly createdBy?: CommitPrIdentitySummary;
  readonly creationDate?: string;
  readonly closedDate?: string;
  readonly mergeStatus?: string;
  readonly lastMergeCommitId?: string;
  readonly url?: string;
}

export interface ListPrsByCommitsResult {
  readonly projectId: string;
  readonly repositoryId: string;
  readonly queryType: PrCommitQueryType;
  readonly commitCount: number;
  readonly pullRequestCount: number;
  readonly resultsByCommit: Record<string, CommitPullRequestSummary[]>;
  readonly pullRequests: CommitPullRequestSummary[];
}

/**
 * Validate, lowercase, and deduplicate commit SHAs (1..100 items, 4..40 hex chars).
 */
export function normalizeCommitShas(commits: readonly string[]): string[] {
  if (commits.length === 0) {
    throw new AzureDevOpsValidationError(
      'commits must contain at least one commit SHA',
    );
  }
  if (commits.length > PR_COMMITS_MAX) {
    throw new AzureDevOpsValidationError(
      `commits must contain at most ${PR_COMMITS_MAX} commit SHAs`,
    );
  }

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of commits) {
    const trimmed = raw.trim();
    if (!COMMIT_SHA_RE.test(trimmed)) {
      throw new AzureDevOpsValidationError(
        `Invalid commit SHA "${raw}": expected 4 to 40 hexadecimal characters`,
      );
    }
    const lower = trimmed.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      normalized.push(lower);
    }
  }
  return normalized;
}

/**
 * Build the `GitPullRequestQuery` payload for `gitApi.getPullRequestQuery`.
 */
export function buildPullRequestQueryInput(
  commits: readonly string[],
  queryType: PrCommitQueryType = 'lastMergeCommit',
): GitPullRequestQuery {
  const items = normalizeCommitShas(commits);
  return {
    queries: [
      {
        type: PR_COMMIT_QUERY_TYPE_CODE[queryType],
        items,
      },
    ],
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

function normalizeStatus(status: unknown): string {
  if (typeof status === 'number') {
    return PR_STATUS_LABEL_BY_CODE[status] ?? 'unknown';
  }
  if (typeof status === 'string') {
    const trimmed = status.trim();
    return trimmed.length > 0 ? trimmed.toLowerCase() : 'unknown';
  }
  return 'unknown';
}

function normalizeMergeStatus(mergeStatus: unknown): string | undefined {
  if (typeof mergeStatus === 'number') {
    return MERGE_STATUS_LABEL_BY_CODE[mergeStatus];
  }
  if (typeof mergeStatus === 'string') {
    const trimmed = mergeStatus.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function normalizeIdentity(
  identity:
    | { id?: string; displayName?: string; uniqueName?: string }
    | undefined,
): CommitPrIdentitySummary | undefined {
  if (!identity) {
    return undefined;
  }
  const summary: CommitPrIdentitySummary = {
    ...(identity.id ? { id: identity.id } : {}),
    ...(identity.displayName ? { displayName: identity.displayName } : {}),
    ...(identity.uniqueName ? { uniqueName: identity.uniqueName } : {}),
  };
  return Object.keys(summary).length > 0 ? summary : undefined;
}

/**
 * Normalize a raw `GitPullRequest` into a deterministic summary object.
 */
export function normalizeCommitPullRequest(
  pr: GitPullRequest,
): CommitPullRequestSummary | null {
  if (
    !pr ||
    typeof pr.pullRequestId !== 'number' ||
    !Number.isInteger(pr.pullRequestId) ||
    pr.pullRequestId <= 0
  ) {
    return null;
  }

  const createdBy = normalizeIdentity(pr.createdBy);
  const creationDate = toIsoDateString(pr.creationDate);
  const closedDate = toIsoDateString(pr.closedDate);
  const mergeStatus = normalizeMergeStatus(pr.mergeStatus);
  const lastMergeCommitId = pr.lastMergeCommit?.commitId;

  return {
    pullRequestId: pr.pullRequestId,
    ...(typeof pr.title === 'string' ? { title: pr.title } : {}),
    status: normalizeStatus(pr.status),
    isDraft: pr.isDraft === true,
    ...(pr.repository?.id ? { repositoryId: pr.repository.id } : {}),
    ...(pr.repository?.name ? { repositoryName: pr.repository.name } : {}),
    ...(pr.sourceRefName ? { sourceRefName: pr.sourceRefName } : {}),
    ...(pr.targetRefName ? { targetRefName: pr.targetRefName } : {}),
    ...(createdBy ? { createdBy } : {}),
    ...(creationDate ? { creationDate } : {}),
    ...(closedDate ? { closedDate } : {}),
    ...(mergeStatus ? { mergeStatus } : {}),
    ...(lastMergeCommitId ? { lastMergeCommitId } : {}),
    ...(pr.url ? { url: pr.url } : {}),
  };
}

/**
 * Normalize a `GitPullRequestQuery` response into per-commit mappings and a
 * deduplicated, deterministically sorted pull request list.
 */
export function normalizePullRequestsByCommitsResult(
  rawQuery: GitPullRequestQuery | null | undefined,
  options: {
    readonly projectId: string;
    readonly repositoryId: string;
    readonly queryType: PrCommitQueryType;
    readonly commits: readonly string[];
  },
): ListPrsByCommitsResult {
  const normalizedCommits = normalizeCommitShas(options.commits);
  const rawBucket = rawQuery?.results?.[0];

  const bucketByLowerCommit = new Map<string, GitPullRequest[]>();
  if (rawBucket && typeof rawBucket === 'object') {
    for (const [key, prs] of Object.entries(rawBucket)) {
      if (!Array.isArray(prs)) {
        continue;
      }
      const lowerKey = key.trim().toLowerCase();
      const existing = bucketByLowerCommit.get(lowerKey);
      if (existing) {
        existing.push(...prs);
      } else {
        bucketByLowerCommit.set(lowerKey, [...prs]);
      }
    }
  }

  const resultsByCommit: Record<string, CommitPullRequestSummary[]> = {};
  const dedupedGlobal = new Map<number, CommitPullRequestSummary>();

  for (const commit of normalizedCommits) {
    const rawPrs = bucketByLowerCommit.get(commit) ?? [];
    const perCommitMap = new Map<number, CommitPullRequestSummary>();

    for (const rawPr of rawPrs) {
      const summary = normalizeCommitPullRequest(rawPr);
      if (!summary) {
        continue;
      }
      if (!perCommitMap.has(summary.pullRequestId)) {
        perCommitMap.set(summary.pullRequestId, summary);
      }
      if (!dedupedGlobal.has(summary.pullRequestId)) {
        dedupedGlobal.set(summary.pullRequestId, summary);
      }
    }

    resultsByCommit[commit] = [...perCommitMap.values()].sort(
      (a, b) => a.pullRequestId - b.pullRequestId,
    );
  }

  const pullRequests = [...dedupedGlobal.values()].sort(
    (a, b) => a.pullRequestId - b.pullRequestId,
  );

  return {
    projectId: options.projectId,
    repositoryId: options.repositoryId,
    queryType: options.queryType,
    commitCount: normalizedCommits.length,
    pullRequestCount: pullRequests.length,
    resultsByCommit,
    pullRequests,
  };
}
