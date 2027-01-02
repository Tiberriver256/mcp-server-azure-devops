import type { GitRepository } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { normalizeGitBranchPrefix } from '../../../shared/domain/ado-identifiers.ts';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import type { BranchInfo } from '../types.ts';

export const DEFAULT_MY_BRANCHES_TOP = 50;
export const MAX_MY_BRANCHES_TOP = 200;
export const DEFAULT_MAX_REPOSITORIES = 20;
export const MAX_REPOSITORIES_LIMIT = 50;

export interface SelectedRepository {
  readonly id: string;
  readonly name: string;
}

export interface RepositoryScanPlan {
  readonly selected: SelectedRepository[];
  readonly scannedRepositories: number;
  readonly truncatedRepositories: number;
}

export interface RepositoryBranchBatch {
  readonly repositoryId: string;
  readonly repositoryName: string;
  readonly branches: readonly BranchInfo[];
  readonly continuationToken?: string | undefined;
}

export interface MyBranchEntry extends BranchInfo {
  readonly repositoryId: string;
  readonly repositoryName: string;
}

export interface ListMyBranchesResult {
  readonly projectId: string;
  readonly repositoryId?: string;
  readonly count: number;
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly scannedRepositories: number;
  readonly truncatedRepositories: number;
  readonly branches: MyBranchEntry[];
}

function compareAscii(a: string, b: string): number {
  const aLower = a.toLowerCase();
  const bLower = b.toLowerCase();
  if (aLower !== bLower) {
    return aLower < bLower ? -1 : 1;
  }
  if (a !== b) {
    return a < b ? -1 : 1;
  }
  return 0;
}

/**
 * Validate `top` (1..200, default 50) and `maxRepositories` (1..50, default 20).
 */
export function validateMyBranchesLimits(
  top?: number,
  maxRepositories?: number,
): { readonly top: number; readonly maxRepositories: number } {
  const resolvedTop = top ?? DEFAULT_MY_BRANCHES_TOP;
  const resolvedMaxRepos = maxRepositories ?? DEFAULT_MAX_REPOSITORIES;

  if (
    !Number.isInteger(resolvedTop) ||
    resolvedTop < 1 ||
    resolvedTop > MAX_MY_BRANCHES_TOP
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid top value '${resolvedTop}'. Must be an integer between 1 and ${MAX_MY_BRANCHES_TOP}.`,
    );
  }
  if (
    !Number.isInteger(resolvedMaxRepos) ||
    resolvedMaxRepos < 1 ||
    resolvedMaxRepos > MAX_REPOSITORIES_LIMIT
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid maxRepositories value '${resolvedMaxRepos}'. Must be an integer between 1 and ${MAX_REPOSITORIES_LIMIT}.`,
    );
  }

  return { top: resolvedTop, maxRepositories: resolvedMaxRepos };
}

/**
 * Normalize an optional branch prefix filter (`refs/heads/feat/` -> `feat/`)
 * for client-side filtering alongside `includeMyBranches: true`.
 */
export function normalizeMyBranchPrefixFilter(
  filter?: string,
): string | undefined {
  const prefix = normalizeGitBranchPrefix(filter).slice('heads/'.length);
  return prefix.length > 0 ? prefix : undefined;
}

/**
 * Select eligible repositories deterministically up to `maxRepositories` for
 * bounded multi-repository fan-out.
 */
export function selectRepositoriesForBranchScan(
  repositories: readonly GitRepository[],
  maxRepositories?: number,
): RepositoryScanPlan {
  const { maxRepositories: limit } = validateMyBranchesLimits(
    undefined,
    maxRepositories,
  );

  const eligible: SelectedRepository[] = [];
  for (const repo of repositories) {
    if (repo?.isDisabled === true) {
      continue;
    }
    const id = repo?.id?.trim();
    const name = repo?.name?.trim();
    if (!id || !name) {
      continue;
    }
    eligible.push({ id, name });
  }

  eligible.sort((a, b) => {
    const byName = compareAscii(a.name, b.name);
    return byName !== 0 ? byName : compareAscii(a.id, b.id);
  });

  const selected = eligible.slice(0, limit);
  return {
    selected,
    scannedRepositories: selected.length,
    truncatedRepositories: Math.max(0, eligible.length - selected.length),
  };
}

/**
 * Filter, combine, deterministically sort, and slice per-repository branch
 * batches into a `ListMyBranchesResult`.
 */
export function aggregateMyBranches(params: {
  readonly projectId: string;
  readonly repositoryId?: string | undefined;
  readonly batches: readonly RepositoryBranchBatch[];
  readonly filter?: string | undefined;
  readonly filterContains?: string | undefined;
  readonly top?: number | undefined;
  readonly scannedRepositories: number;
  readonly truncatedRepositories: number;
}): ListMyBranchesResult {
  const { top } = validateMyBranchesLimits(params.top);
  const prefix = normalizeMyBranchPrefixFilter(params.filter)?.toLowerCase();
  const contains = params.filterContains?.trim().toLowerCase() || undefined;

  const entries: MyBranchEntry[] = [];
  let anyBatchHasContinuation = false;

  for (const batch of params.batches) {
    if (batch.continuationToken) {
      anyBatchHasContinuation = true;
    }
    for (const branch of batch.branches) {
      const lowerName = branch.name.toLowerCase();
      if (prefix && !lowerName.startsWith(prefix)) {
        continue;
      }
      if (contains && !lowerName.includes(contains)) {
        continue;
      }
      entries.push({
        ...branch,
        repositoryId: batch.repositoryId,
        repositoryName: batch.repositoryName,
      });
    }
  }

  entries.sort((a, b) => {
    const byRepo = compareAscii(a.repositoryName, b.repositoryName);
    if (byRepo !== 0) {
      return byRepo;
    }
    return compareAscii(a.name, b.name);
  });

  const totalCount = entries.length;
  const sliced = entries.slice(0, top);
  const repositoryId = params.repositoryId?.trim() || undefined;

  return {
    projectId: params.projectId,
    ...(repositoryId !== undefined ? { repositoryId } : {}),
    count: sliced.length,
    totalCount,
    hasMore:
      sliced.length < totalCount ||
      params.truncatedRepositories > 0 ||
      anyBatchHasContinuation,
    scannedRepositories: params.scannedRepositories,
    truncatedRepositories: params.truncatedRepositories,
    branches: sliced,
  };
}
