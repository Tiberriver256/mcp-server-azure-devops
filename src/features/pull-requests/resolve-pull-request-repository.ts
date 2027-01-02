import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/index.ts';

export interface ResolvePullRequestRepositoryOptions {
  readonly pullRequestId: number;
  readonly repositoryId?: string | undefined;
  readonly projectId?: string | undefined;
  /**
   * Trim `repositoryId` before checking whether it is present.
   * Defaults to `false`.
   */
  readonly trimRepositoryId?: boolean | undefined;
  /**
   * Always fetch the pull request even when `repositoryId` is already provided
   * (using `gitApi.getPullRequest` when `repositoryId` is present, or
   * `gitApi.getPullRequestById` when omitted).
   * Defaults to `false`.
   */
  readonly alwaysFetch?: boolean | undefined;
  /**
   * Throw `AzureDevOpsResourceNotFoundError` when a pull request lookup returns
   * `null` or `undefined`.
   * Defaults to `false`.
   */
  readonly throwIfNotFound?: boolean | undefined;
  /**
   * Optional validation hook invoked immediately after a pull request is fetched
   * (and after the not-found check, if enabled) and before checking for a
   * missing `repositoryId`.
   */
  readonly validatePullRequest?:
    | ((pullRequest: GitPullRequest) => void)
    | undefined;
  /**
   * Factory for the error thrown when `repositoryId` cannot be resolved.
   * Defaults to `AzureDevOpsValidationError` with message
   * `Unable to determine repositoryId for pull request ${pullRequestId}`.
   */
  readonly createMissingRepositoryError?:
    | ((pullRequestId: number) => Error)
    | undefined;
}

export interface ResolvedPullRequestRepository {
  readonly repositoryId: string;
  readonly projectId?: string | undefined;
  readonly pullRequest?: GitPullRequest | undefined;
}

export interface ResolvedPullRequestWithEntity extends ResolvedPullRequestRepository {
  readonly pullRequest: GitPullRequest;
}

function defaultMissingRepositoryError(pullRequestId: number): Error {
  return new AzureDevOpsValidationError(
    `Unable to determine repositoryId for pull request ${pullRequestId}`,
  );
}

/**
 * Resolve the repository (and optional fallback project and `GitPullRequest`)
 * for a pull request, applying caller-specific lookup and error policies.
 */
export async function resolvePullRequestRepository(
  gitApi: IGitApi,
  options: ResolvePullRequestRepositoryOptions & {
    readonly alwaysFetch: true;
    readonly throwIfNotFound: true;
  },
): Promise<ResolvedPullRequestWithEntity>;
export async function resolvePullRequestRepository(
  gitApi: IGitApi,
  options: ResolvePullRequestRepositoryOptions,
): Promise<ResolvedPullRequestRepository>;
export async function resolvePullRequestRepository(
  gitApi: IGitApi,
  options: ResolvePullRequestRepositoryOptions,
): Promise<ResolvedPullRequestRepository> {
  const {
    pullRequestId,
    projectId,
    trimRepositoryId = false,
    alwaysFetch = false,
    throwIfNotFound = false,
    validatePullRequest,
    createMissingRepositoryError = defaultMissingRepositoryError,
  } = options;

  let resolvedRepositoryId = trimRepositoryId
    ? options.repositoryId?.trim()
    : options.repositoryId;
  let resolvedProjectId = projectId;
  let pullRequest: GitPullRequest | undefined;

  if (alwaysFetch || !resolvedRepositoryId) {
    pullRequest = resolvedRepositoryId
      ? await gitApi.getPullRequest(
          resolvedRepositoryId,
          pullRequestId,
          projectId,
        )
      : await gitApi.getPullRequestById(pullRequestId, projectId);

    if (!pullRequest) {
      if (throwIfNotFound) {
        throw new AzureDevOpsResourceNotFoundError(
          `Pull request ${pullRequestId} not found`,
        );
      }
    } else {
      validatePullRequest?.(pullRequest);
      resolvedRepositoryId = resolvedRepositoryId || pullRequest.repository?.id;
      resolvedProjectId = projectId ?? pullRequest.repository?.project?.id;
    }
  }

  if (!resolvedRepositoryId) {
    throw createMissingRepositoryError(pullRequestId);
  }

  return {
    repositoryId: resolvedRepositoryId,
    projectId: resolvedProjectId,
    pullRequest,
  };
}
