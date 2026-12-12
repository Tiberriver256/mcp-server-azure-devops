import type { Build } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';

export const MY_PIPELINE_RUN_STATUSES = [
  'all',
  'inProgress',
  'completed',
  'canceling',
  'cancelling',
  'postponed',
  'notStarted',
  'none',
] as const;
export type MyPipelineRunStatus = (typeof MY_PIPELINE_RUN_STATUSES)[number];

export const MY_PIPELINE_RUN_RESULTS = [
  'succeeded',
  'partiallySucceeded',
  'failed',
  'canceled',
  'none',
] as const;
export type MyPipelineRunResult = (typeof MY_PIPELINE_RUN_RESULTS)[number];

export const DEFAULT_MY_PIPELINE_RUNS_TOP = 25;
export const MAX_MY_PIPELINE_RUNS_TOP = 100;
export const BUILD_QUERY_ORDER_QUEUE_TIME_DESC = 4;

const BUILD_STATUS_CODE_MAP: Readonly<Record<MyPipelineRunStatus, number>> = {
  none: 0,
  inProgress: 1,
  completed: 2,
  canceling: 4,
  cancelling: 4,
  postponed: 8,
  notStarted: 32,
  all: 47,
};

const BUILD_STATUS_LABEL_BY_CODE: Readonly<Record<number, string>> = {
  0: 'none',
  1: 'inProgress',
  2: 'completed',
  4: 'canceling',
  8: 'postponed',
  32: 'notStarted',
  47: 'all',
};

const BUILD_RESULT_CODE_MAP: Readonly<Record<MyPipelineRunResult, number>> = {
  none: 0,
  succeeded: 2,
  partiallySucceeded: 4,
  failed: 8,
  canceled: 32,
};

const BUILD_RESULT_LABEL_BY_CODE: Readonly<Record<number, string>> = {
  0: 'none',
  2: 'succeeded',
  4: 'partiallySucceeded',
  8: 'failed',
  32: 'canceled',
};

export interface MyPipelineRunSummary {
  readonly id: number;
  readonly buildNumber?: string;
  readonly pipelineId?: number;
  readonly pipelineName?: string;
  readonly status: string;
  readonly result?: string;
  readonly sourceBranch?: string;
  readonly sourceVersion?: string;
  readonly queueTime?: string;
  readonly startTime?: string;
  readonly finishTime?: string;
  readonly requestedFor?: string;
  readonly url?: string;
}

export interface ListMyPipelineRunsResult {
  readonly userId: string;
  readonly userDisplayName?: string;
  readonly projectId: string;
  readonly count: number;
  readonly hasMore: boolean;
  readonly continuationToken?: string;
  readonly runs: MyPipelineRunSummary[];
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
 * Validate `top` (1..100, default 25) and optional `pipelineIds` (positive integers).
 */
export function validateMyPipelineRunsQuery(options: {
  readonly top?: number;
  readonly pipelineIds?: readonly number[];
}): { readonly top: number; readonly pipelineIds?: number[] } {
  const top = options.top ?? DEFAULT_MY_PIPELINE_RUNS_TOP;
  if (!Number.isInteger(top) || top < 1 || top > MAX_MY_PIPELINE_RUNS_TOP) {
    throw new AzureDevOpsValidationError(
      `Invalid top value '${top}'. Must be an integer between 1 and ${MAX_MY_PIPELINE_RUNS_TOP}.`,
    );
  }

  if (!options.pipelineIds || options.pipelineIds.length === 0) {
    return { top };
  }

  const seen = new Set<number>();
  const normalized: number[] = [];
  for (const id of options.pipelineIds) {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new AzureDevOpsValidationError(
        `Invalid pipelineId '${id}'. Pipeline IDs must be positive integers.`,
      );
    }
    if (!seen.has(id)) {
      seen.add(id);
      normalized.push(id);
    }
  }
  return { top, pipelineIds: normalized };
}

/**
 * Choose the strongest `requestedFor` query string from a resolved caller identity:
 * prefer `uniqueName` (email/UPN/domain\\alias) and fall back to identity GUID `id`.
 */
export function resolveRequestedForFilter(identity: {
  readonly id: string;
  readonly uniqueName?: string;
}): string {
  const uniqueName = asNonEmptyString(identity.uniqueName);
  if (uniqueName) {
    return uniqueName;
  }
  const id = asNonEmptyString(identity.id);
  if (id) {
    return id;
  }
  throw new AzureDevOpsValidationError(
    'Authenticated user identity must provide id or uniqueName',
  );
}

/**
 * Normalize a branch name to a full Git ref (`refs/heads/...`) unless it
 * already starts with `refs/`.
 */
export function normalizePipelineBranchFilter(
  branch?: string,
): string | undefined {
  const trimmed = asNonEmptyString(branch);
  if (!trimmed) {
    return undefined;
  }
  return trimmed.startsWith('refs/') ? trimmed : `refs/heads/${trimmed}`;
}

/**
 * Map a friendly build status string to the Azure DevOps `BuildStatus` wire code.
 */
export function resolveBuildStatusCode(
  status?: MyPipelineRunStatus,
): number | undefined {
  return status !== undefined ? BUILD_STATUS_CODE_MAP[status] : undefined;
}

/**
 * Map a friendly build result string to the Azure DevOps `BuildResult` wire code.
 */
export function resolveBuildResultCode(
  result?: MyPipelineRunResult,
): number | undefined {
  return result !== undefined ? BUILD_RESULT_CODE_MAP[result] : undefined;
}

/**
 * Format an Azure DevOps `BuildStatus` numeric or string value.
 */
export function formatBuildStatus(status: number | string | undefined): string {
  if (typeof status === 'number') {
    return BUILD_STATUS_LABEL_BY_CODE[status] ?? 'unknown';
  }
  const trimmed = asNonEmptyString(status);
  if (!trimmed) {
    return 'unknown';
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'cancelling') {
    return 'canceling';
  }
  return trimmed;
}

/**
 * Format an Azure DevOps `BuildResult` numeric or string value.
 */
export function formatBuildResult(
  result: number | string | undefined,
): string | undefined {
  if (typeof result === 'number') {
    return BUILD_RESULT_LABEL_BY_CODE[result];
  }
  return asNonEmptyString(result);
}

function extractBuildUrl(build: Build): string | undefined {
  const links: unknown = build._links;
  if (typeof links === 'object' && links !== null && 'web' in links) {
    const web: unknown = (links as Record<string, unknown>).web;
    if (typeof web === 'object' && web !== null && 'href' in web) {
      const href = asNonEmptyString((web as Record<string, unknown>).href);
      if (href) {
        return href;
      }
    }
  }
  return asNonEmptyString(build.url);
}

/**
 * Normalize and deterministically sort Azure DevOps `Build` records returned by
 * `buildApi.getBuilds(...)` into a `ListMyPipelineRunsResult`.
 */
export function normalizeMyPipelineRuns(
  builds: readonly Build[],
  meta: {
    readonly userId: string;
    readonly userDisplayName?: string;
    readonly projectId: string;
    readonly continuationToken?: string;
    readonly top?: number;
  },
): ListMyPipelineRunsResult {
  const { top } = validateMyPipelineRunsQuery({ top: meta.top });
  const runs: MyPipelineRunSummary[] = [];

  for (const build of builds) {
    if (typeof build?.id !== 'number' || !Number.isSafeInteger(build.id)) {
      continue;
    }

    const buildNumber = asNonEmptyString(build.buildNumber);
    const pipelineId =
      typeof build.definition?.id === 'number' &&
      Number.isSafeInteger(build.definition.id)
        ? build.definition.id
        : undefined;
    const pipelineName = asNonEmptyString(build.definition?.name);
    const status = formatBuildStatus(build.status);
    const result = formatBuildResult(build.result);
    const sourceBranch = asNonEmptyString(build.sourceBranch);
    const sourceVersion = asNonEmptyString(build.sourceVersion);
    const queueTime = toIsoDate(build.queueTime);
    const startTime = toIsoDate(build.startTime);
    const finishTime = toIsoDate(build.finishTime);
    const requestedFor =
      asNonEmptyString(build.requestedFor?.displayName) ??
      asNonEmptyString(build.requestedFor?.uniqueName);
    const url = extractBuildUrl(build);

    runs.push({
      id: build.id,
      ...(buildNumber !== undefined ? { buildNumber } : {}),
      ...(pipelineId !== undefined ? { pipelineId } : {}),
      ...(pipelineName !== undefined ? { pipelineName } : {}),
      status,
      ...(result !== undefined ? { result } : {}),
      ...(sourceBranch !== undefined ? { sourceBranch } : {}),
      ...(sourceVersion !== undefined ? { sourceVersion } : {}),
      ...(queueTime !== undefined ? { queueTime } : {}),
      ...(startTime !== undefined ? { startTime } : {}),
      ...(finishTime !== undefined ? { finishTime } : {}),
      ...(requestedFor !== undefined ? { requestedFor } : {}),
      ...(url !== undefined ? { url } : {}),
    });
  }

  runs.sort((a, b) => {
    const aMs = parseSortableMs(a.queueTime ?? a.startTime ?? a.finishTime);
    const bMs = parseSortableMs(b.queueTime ?? b.startTime ?? b.finishTime);
    if (aMs !== bMs) {
      return bMs - aMs;
    }
    return b.id - a.id;
  });

  const sliced = runs.slice(0, top);
  const continuationToken = asNonEmptyString(meta.continuationToken);
  const userDisplayName = asNonEmptyString(meta.userDisplayName);

  return {
    userId: meta.userId,
    ...(userDisplayName !== undefined ? { userDisplayName } : {}),
    projectId: meta.projectId,
    count: sliced.length,
    hasMore: continuationToken !== undefined || sliced.length < runs.length,
    ...(continuationToken !== undefined ? { continuationToken } : {}),
    runs: sliced,
  };
}
