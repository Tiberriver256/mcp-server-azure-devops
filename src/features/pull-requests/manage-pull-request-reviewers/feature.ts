import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type { IdentityRefWithVote } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
  extractErrorStatusCode,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveIdentityId } from '../../../shared/session/identity-resolver.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import type {
  ManagePullRequestReviewersMutationResponse,
  ManagePullRequestReviewersOptions,
  ManagePullRequestReviewersResponse,
  ReviewerInput,
  ReviewerMutationResult,
} from '../types.ts';

const GIT_AREA = 'git';
const PR_REVIEWERS_LOCATION_ID = '4b6702c7-aa35-4b89-9c96-b9abf6d3e540';
const PR_REVIEWERS_API_VERSION = '7.2-preview.1';
const MAX_CONCURRENCY = 5;

export interface NormalizedReviewerEntry {
  input: string;
  isRequired?: boolean;
}

interface ResolvedReviewerEntry {
  index: number;
  entry: NormalizedReviewerEntry;
  resolvedId: string;
}

type ReviewerResolutionOutcome =
  | (ResolvedReviewerEntry & { ok: true })
  | {
      index: number;
      entry: NormalizedReviewerEntry;
      ok: false;
      error: AzureDevOpsError;
    };

interface IndexedMutationOutcome {
  result: ReviewerMutationResult;
  error?: AzureDevOpsError;
}

interface GitApiRestClientLike {
  vsoClient?: {
    getVersioningData: (
      apiVersion: string,
      area: string,
      locationId: string,
      routeValues?: Record<string, unknown>,
      queryParams?: Record<string, unknown>,
    ) => Promise<{ requestUrl: string; apiVersion: string }>;
  };
  createRequestOptions?: (
    contentType: string,
    apiVersion: string,
  ) => Record<string, unknown>;
  rest?: {
    del: <T>(
      url: string,
      options?: Record<string, unknown>,
    ) => Promise<{
      statusCode?: number;
      result: T;
      headers?: Record<string, unknown>;
    }>;
  };
}

function mapReviewerError(error: unknown, context: string): AzureDevOpsError {
  if (error instanceof AzureDevOpsError) {
    return error;
  }

  const statusCode = extractErrorStatusCode(error);
  const message = error instanceof Error ? error.message : String(error);

  switch (statusCode) {
    case 400:
    case 409:
      return new AzureDevOpsValidationError(
        `${context}: ${message}`,
        { statusCode, message },
        { cause: error },
      );
    case 401:
      return new AzureDevOpsAuthenticationError(`${context}: ${message}`, {
        cause: error,
      });
    case 403:
      return new AzureDevOpsPermissionError(
        `${context}: ${message}. Verify your PAT has Code Read & Write permissions (vso.code_write).`,
        { cause: error },
      );
    case 404:
      return new AzureDevOpsResourceNotFoundError(`${context}: ${message}`, {
        cause: error,
      });
    default:
      return new AzureDevOpsError(`${context}: ${message}`, { cause: error });
  }
}

export function collectReviewerEntries(
  options: Pick<
    ManagePullRequestReviewersOptions,
    'reviewers' | 'reviewerId' | 'isRequired'
  >,
): NormalizedReviewerEntry[] {
  const entries: NormalizedReviewerEntry[] = [];

  if (Array.isArray(options.reviewers)) {
    for (const raw of options.reviewers) {
      const normalized = normalizeReviewerInput(raw);
      if (normalized) {
        entries.push(normalized);
      }
    }
  }

  if (typeof options.reviewerId === 'string' && options.reviewerId.trim()) {
    entries.push({
      input: options.reviewerId.trim(),
      isRequired: options.isRequired,
    });
  }

  return entries;
}

function normalizeReviewerInput(
  raw: ReviewerInput,
): NormalizedReviewerEntry | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? { input: trimmed } : undefined;
  }

  const identifier = (raw.id ?? raw.reviewer)?.trim();
  if (!identifier) {
    return undefined;
  }

  return {
    input: identifier,
    isRequired: raw.isRequired,
  };
}

export function finalizeReviewerMutationResults(params: {
  action: 'add' | 'update' | 'remove';
  pullRequestId: number;
  repositoryId: string;
  results: readonly ReviewerMutationResult[];
  rawErrors: readonly AzureDevOpsError[];
}): ManagePullRequestReviewersMutationResponse {
  const results = [...params.results];
  const succeeded = results.filter((r) => r.status === 'succeeded');
  const failed = results.filter((r) => r.status === 'failed');

  if (succeeded.length === 0 && failed.length > 0) {
    if (params.rawErrors.length === 1) {
      throw params.rawErrors[0];
    }
    const summary = failed
      .map((item) => `${item.input}: ${item.error ?? 'unknown error'}`)
      .join('; ');
    throw new AzureDevOpsError(
      `Failed to ${params.action} reviewers on pull request ${params.pullRequestId}: ${summary}`,
    );
  }

  return {
    action: params.action,
    pullRequestId: params.pullRequestId,
    repositoryId: params.repositoryId,
    results,
    succeeded,
    failed,
    hasErrors: failed.length > 0,
  };
}

function isGitApiRestClient(value: unknown): value is GitApiRestClientLike {
  return typeof value === 'object' && value !== null;
}

/**
 * Delete a reviewer while explicitly surfacing HTTP 404 (typed-rest-client
 * resolves `rest.del()` to `null` on 404 instead of throwing, which would
 * otherwise hide missing-reviewer failures in `gitApi.deletePullRequestReviewer`).
 */
async function deletePullRequestReviewerStrict(
  gitApi: IGitApi,
  repositoryId: string,
  pullRequestId: number,
  reviewerId: string,
  projectId?: string,
): Promise<void> {
  const restApi = isGitApiRestClient(gitApi) ? gitApi : undefined;
  if (
    restApi?.vsoClient?.getVersioningData &&
    restApi.rest?.del &&
    restApi.createRequestOptions
  ) {
    const verData = await restApi.vsoClient.getVersioningData(
      PR_REVIEWERS_API_VERSION,
      GIT_AREA,
      PR_REVIEWERS_LOCATION_ID,
      {
        project: projectId,
        repositoryId,
        pullRequestId,
        reviewerId,
      },
    );
    if (!verData.requestUrl || !verData.apiVersion) {
      throw new AzureDevOpsError(
        `Unable to resolve pull request reviewers endpoint URL for pull request ${pullRequestId}`,
      );
    }
    const requestOptions = restApi.createRequestOptions(
      'application/json',
      verData.apiVersion,
    );
    const res = await restApi.rest.del<unknown>(
      verData.requestUrl,
      requestOptions,
    );
    if (res.statusCode === 404) {
      throw new AzureDevOpsResourceNotFoundError(
        `Reviewer '${reviewerId}' not found on pull request ${pullRequestId} (404)`,
      );
    }
    if (res.statusCode !== undefined && res.statusCode >= 400) {
      throw new AzureDevOpsError(
        `Failed to remove reviewer '${reviewerId}' from pull request ${pullRequestId} (HTTP ${res.statusCode})`,
      );
    }
    return;
  }

  await gitApi.deletePullRequestReviewer(
    repositoryId,
    pullRequestId,
    reviewerId,
    projectId,
  );
}

/**
 * List, add, update, or remove reviewers on an Azure DevOps pull request.
 * Resolves email/name reviewer identifiers across Cloud and On-Prem Server while
 * rejecting ambiguous or unknown identities cleanly without mutating the PR.
 */
export async function managePullRequestReviewers(
  ctx: ToolContext,
  options: ManagePullRequestReviewersOptions,
): Promise<ManagePullRequestReviewersResponse> {
  try {
    const connection = await ctx.getWebApi(options.organizationId);
    const gitApi = await connection.getGitApi();
    const projectId = ctx.resolveOptionalProjectId(options.projectId);

    let resolvedRepositoryId = options.repositoryId;
    let resolvedProjectId = projectId;

    if (!resolvedRepositoryId) {
      const pr = await gitApi.getPullRequestById(
        options.pullRequestId,
        projectId,
      );
      if (!pr) {
        throw new AzureDevOpsResourceNotFoundError(
          `Pull request ${options.pullRequestId} not found`,
        );
      }
      resolvedRepositoryId = pr.repository?.id;
      resolvedProjectId = projectId ?? pr.repository?.project?.id;
      if (!resolvedRepositoryId) {
        throw new AzureDevOpsValidationError(
          `Unable to determine repositoryId for pull request ${options.pullRequestId}`,
        );
      }
    }

    if (options.action === 'list') {
      const reviewers = await gitApi.getPullRequestReviewers(
        resolvedRepositoryId,
        options.pullRequestId,
        resolvedProjectId,
      );
      if (reviewers === null || reviewers === undefined) {
        throw new AzureDevOpsResourceNotFoundError(
          `Pull request ${options.pullRequestId} in repository '${resolvedRepositoryId}' was not found`,
        );
      }

      return {
        action: 'list',
        pullRequestId: options.pullRequestId,
        repositoryId: resolvedRepositoryId,
        count: reviewers.length,
        reviewers,
      };
    }

    const entries = collectReviewerEntries(options);
    if (entries.length === 0) {
      throw new AzureDevOpsValidationError(
        `Action '${options.action}' requires at least one reviewer via 'reviewers' or 'reviewerId'`,
      );
    }

    const resolvedEntries = await mapWithConcurrency<
      NormalizedReviewerEntry,
      ReviewerResolutionOutcome
    >(entries, MAX_CONCURRENCY, async (entry, index) => {
      try {
        const identity = await resolveIdentityId(
          ctx,
          entry.input,
          options.organizationId,
        );
        return {
          index,
          entry,
          ok: true,
          resolvedId: identity.id,
        };
      } catch (err) {
        const mapped = mapReviewerError(
          err,
          `Failed to ${options.action} reviewer '${entry.input}' on pull request ${options.pullRequestId}`,
        );
        return {
          index,
          entry,
          ok: false,
          error: mapped,
        };
      }
    });

    const outcomes = new Array<IndexedMutationOutcome | undefined>(
      entries.length,
    );
    const groupedByReviewer = new Map<string, ResolvedReviewerEntry[]>();

    for (const resolved of resolvedEntries) {
      if (!resolved.ok) {
        outcomes[resolved.index] = {
          result: {
            input: resolved.entry.input,
            status: 'failed',
            error: resolved.error.message,
          },
          error: resolved.error,
        };
        continue;
      }

      const key = resolved.resolvedId.toLowerCase();
      const group = groupedByReviewer.get(key);
      if (group) {
        group.push(resolved);
      } else {
        groupedByReviewer.set(key, [resolved]);
      }
    }

    await mapWithConcurrency(
      Array.from(groupedByReviewer.values()),
      MAX_CONCURRENCY,
      async (group) => {
        for (const item of group) {
          try {
            if (options.action === 'add' || options.action === 'update') {
              let effectiveIsRequired =
                item.entry.isRequired ?? options.isRequired;

              if (
                effectiveIsRequired === undefined &&
                options.action === 'update'
              ) {
                let existing: IdentityRefWithVote | null | undefined;
                try {
                  existing = await gitApi.getPullRequestReviewer(
                    resolvedRepositoryId,
                    options.pullRequestId,
                    item.resolvedId,
                    resolvedProjectId,
                  );
                } catch (lookupError) {
                  if (extractErrorStatusCode(lookupError) !== 404) {
                    throw lookupError;
                  }
                  existing = undefined;
                }
                effectiveIsRequired = Boolean(existing?.isRequired);
              } else if (effectiveIsRequired === undefined) {
                effectiveIsRequired = false;
              }

              const updatedReviewer = await gitApi.createPullRequestReviewer(
                {
                  id: item.resolvedId,
                  isRequired: effectiveIsRequired,
                },
                resolvedRepositoryId,
                options.pullRequestId,
                item.resolvedId,
                resolvedProjectId,
              );

              if (!updatedReviewer) {
                throw new AzureDevOpsResourceNotFoundError(
                  `Pull request ${options.pullRequestId} or reviewer '${item.resolvedId}' not found in repository '${resolvedRepositoryId}'`,
                );
              }

              outcomes[item.index] = {
                result: {
                  input: item.entry.input,
                  id: item.resolvedId,
                  status: 'succeeded',
                  reviewer: updatedReviewer,
                },
              };
            } else {
              await deletePullRequestReviewerStrict(
                gitApi,
                resolvedRepositoryId,
                options.pullRequestId,
                item.resolvedId,
                resolvedProjectId,
              );

              outcomes[item.index] = {
                result: {
                  input: item.entry.input,
                  id: item.resolvedId,
                  status: 'succeeded',
                },
              };
            }
          } catch (err) {
            const mapped = mapReviewerError(
              err,
              `Failed to ${options.action} reviewer '${item.entry.input}' on pull request ${options.pullRequestId}`,
            );
            outcomes[item.index] = {
              result: {
                input: item.entry.input,
                id: item.resolvedId,
                status: 'failed',
                error: mapped.message,
              },
              error: mapped,
            };
          }
        }
      },
    );

    const results: ReviewerMutationResult[] = [];
    const rawErrors: AzureDevOpsError[] = [];

    for (const outcome of outcomes) {
      if (!outcome) {
        continue;
      }
      results.push(outcome.result);
      if (outcome.error) {
        rawErrors.push(outcome.error);
      }
    }

    return finalizeReviewerMutationResults({
      action: options.action,
      pullRequestId: options.pullRequestId,
      repositoryId: resolvedRepositoryId,
      results,
      rawErrors,
    });
  } catch (error) {
    throw mapReviewerError(
      error,
      `Failed to manage reviewers (${options.action}) on pull request ${options.pullRequestId}`,
    );
  }
}
