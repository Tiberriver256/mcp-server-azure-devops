import type {
  GitBranchStats,
  GitRef,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import type { BranchInfo, ListBranchesOptions } from '../types.ts';

const REFS_HEADS_PREFIX = /^refs\/heads\//;

export interface ListBranchesQueryPlan {
  repositoryId: string;
  wireFilter: string | undefined;
  queryParams: Record<string, unknown>;
}

/**
 * Normalize an optional branch prefix filter to Azure DevOps' `heads/...` format
 * without ever producing double `heads/heads/` or `heads/refs/heads/` prefixes.
 */
export function normalizeBranchFilter(filter?: string): string {
  const trimmed = filter?.trim() ?? '';
  if (!trimmed) {
    return 'heads/';
  }
  const withoutRefs = trimmed.replace(/^refs\//i, '');
  const withoutHeads = withoutRefs.replace(/^heads\//i, '');
  return `heads/${withoutHeads}`;
}

/**
 * Return true when the negotiated API version is below 6.0 (e.g., Azure DevOps
 * Server 2019 RTM `5.0`), where `$top` and `continuationToken` are unsupported
 * on Git Refs endpoints.
 */
export function isLegacyRefsApiVersion(apiVersion?: string): boolean {
  if (!apiVersion) {
    return false;
  }
  const match = /^(\d+)\./.exec(apiVersion.trim());
  if (!match) {
    return false;
  }
  return Number(match[1]) < 6;
}

/**
 * Validate `listBranches` options and build the normalized query parameters.
 */
export function buildListBranchesQuery(
  options: ListBranchesOptions,
): ListBranchesQueryPlan {
  const repositoryId = options.repositoryId?.trim();
  if (!repositoryId) {
    throw new AzureDevOpsValidationError('repositoryId is required');
  }

  const hasFilter =
    typeof options.filter === 'string' && options.filter.trim().length > 0;
  if (options.includeMyBranches === true && hasFilter) {
    throw new AzureDevOpsValidationError(
      'Cannot combine filter with includeMyBranches: true (mutually exclusive in Azure DevOps Git Refs API)',
    );
  }

  if (options.latestStatusesOnly === true && options.includeStatuses !== true) {
    throw new AzureDevOpsValidationError(
      'latestStatusesOnly requires includeStatuses to be true',
    );
  }

  if (
    options.top !== undefined &&
    (!Number.isInteger(options.top) || options.top < 1 || options.top > 1000)
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid top value '${options.top}'. Must be an integer between 1 and 1000.`,
    );
  }

  // CRITICAL: omit `filter` completely when `includeMyBranches: true`
  const wireFilter =
    options.includeMyBranches === true
      ? undefined
      : normalizeBranchFilter(options.filter);

  const queryParams: Record<string, unknown> = {};
  if (wireFilter !== undefined) {
    queryParams.filter = wireFilter;
  }
  if (options.filterContains !== undefined) {
    queryParams.filterContains = options.filterContains;
  }
  if (options.includeMyBranches !== undefined) {
    queryParams.includeMyBranches = options.includeMyBranches;
  }
  if (options.includeStatuses !== undefined) {
    queryParams.includeStatuses = options.includeStatuses;
  }
  if (options.latestStatusesOnly !== undefined) {
    queryParams.latestStatusesOnly = options.latestStatusesOnly;
  }
  if (options.top !== undefined) {
    queryParams.$top = options.top;
  }
  if (options.continuationToken !== undefined) {
    queryParams.continuationToken = options.continuationToken;
  }

  return {
    repositoryId,
    wireFilter,
    queryParams,
  };
}

export function stripLegacyPaginationParams(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.delete('$top');
    parsed.searchParams.delete('continuationToken');
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function resolveRefsRequestUrl(
  requestUrl: string,
  apiVersion?: string,
): string {
  return isLegacyRefsApiVersion(apiVersion)
    ? stripLegacyPaginationParams(requestUrl)
    : requestUrl;
}

function isPlainObject<T extends object>(
  value: T | null | undefined,
): value is T {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHeadRef(ref: GitRef): ref is GitRef & { name: string } {
  return typeof ref.name === 'string' && REFS_HEADS_PREFIX.test(ref.name);
}

function normalizeBranchRef(ref: GitRef & { name: string }): BranchInfo {
  const refName = ref.name;
  const name = refName.replace(REFS_HEADS_PREFIX, '');
  return {
    name,
    refName,
    ...(typeof ref.objectId === 'string' ? { objectId: ref.objectId } : {}),
    ...(isPlainObject(ref.creator) ? { creator: ref.creator } : {}),
    isLocked: Boolean(ref.isLocked),
    ...(isPlainObject(ref.isLockedBy) ? { isLockedBy: ref.isLockedBy } : {}),
    ...(Array.isArray(ref.statuses) ? { statuses: ref.statuses } : {}),
  };
}

export function mapBranchRefs(refs: readonly GitRef[]): BranchInfo[] {
  return refs.filter(isHeadRef).map(normalizeBranchRef);
}

export function enrichBranchesWithStats(
  branches: readonly BranchInfo[],
  statsList?: readonly GitBranchStats[],
): BranchInfo[] {
  if (!statsList || statsList.length === 0 || branches.length === 0) {
    return [...branches];
  }

  const statsByName = new Map<string, GitBranchStats>();
  for (const stat of statsList) {
    if (stat?.name) {
      const cleanName = stat.name.replace(REFS_HEADS_PREFIX, '');
      statsByName.set(cleanName, stat);
    }
  }

  return branches.map((branch) => {
    const stat = statsByName.get(branch.name);
    if (!stat) {
      return branch;
    }
    return {
      ...branch,
      ...(typeof stat.aheadCount === 'number'
        ? { aheadCount: stat.aheadCount }
        : {}),
      ...(typeof stat.behindCount === 'number'
        ? { behindCount: stat.behindCount }
        : {}),
      ...(typeof stat.isBaseVersion === 'boolean'
        ? { isBaseVersion: stat.isBaseVersion }
        : {}),
      ...(isPlainObject(stat.commit) ? { commit: stat.commit } : {}),
    };
  });
}
