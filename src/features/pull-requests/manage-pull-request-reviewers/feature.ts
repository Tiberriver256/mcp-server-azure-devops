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
import { deleteVersionedVsoResource } from '../../../shared/http/vso-rest-client.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveIdentityId } from '../../../shared/session/identity-resolver.ts';
import { resolvePullRequestRepository } from '../resolve-pull-request-repository.ts';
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
  isRequired?: boolean | undefined;
}

interface ResolvedReviewerSlot {
  index: number;
  entry: NormalizedReviewerEntry;
  status: 'resolved';
  resolvedId: string;
}

interface FailedReviewerSlot {
  index: number;
  entry: NormalizedReviewerEntry;
  status: 'failed';
  error: AzureDevOpsError;
}

type Phase1ReviewerSlot = ResolvedReviewerSlot | FailedReviewerSlot;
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
    const singleError = params.rawErrors[0];
    if (params.rawErrors.length === 1 && singleError !== undefined) {
      throw singleError;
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
  const restResult = await deleteVersionedVsoResource({
    client: gitApi,
    apiVersion: PR_REVIEWERS_API_VERSION,
    area: GIT_AREA,
    locationId: PR_REVIEWERS_LOCATION_ID,
    routeValues: {
      project: projectId,
      repositoryId,
      pullRequestId,
      reviewerId,
    },
    onMissingVersioningData: () =>
      new AzureDevOpsError(
        `Unable to resolve pull request reviewers endpoint URL for pull request ${pullRequestId}`,
      ),
    onNotFound: () =>
      new AzureDevOpsResourceNotFoundError(
        `Reviewer '${reviewerId}' not found on pull request ${pullRequestId} (404)`,
      ),
    onErrorStatus: (statusCode) =>
      new AzureDevOpsError(
        `Failed to remove reviewer '${reviewerId}' from pull request ${pullRequestId} (HTTP ${statusCode})`,
      ),
  });

  if (restResult.handled) {
    return;
  }

  await gitApi.deletePullRequestReviewer(
    repositoryId,
    pullRequestId,
    reviewerId,
    projectId,
  );
}

async function prefetchExistingReviewerRequiredMap(
  gitApi: IGitApi,
  repositoryId: string,
  pullRequestId: number,
  projectId?: string,
  signal?: AbortSignal,
): Promise<Map<string, boolean> | undefined> {
  try {
    throwIfAborted(signal);
    const existingReviewers = await gitApi.getPullRequestReviewers(
      repositoryId,
      pullRequestId,
      projectId,
    );
    throwIfAborted(signal);
    if (!Array.isArray(existingReviewers)) {
      return undefined;
    }

    const requiredByGuid = new Map<string, boolean>();
    for (const reviewer of existingReviewers) {
      const id = reviewer?.id?.trim();
      if (id) {
        requiredByGuid.set(id.toLowerCase(), Boolean(reviewer.isRequired));
      }
    }
    return requiredByGuid;
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    return undefined;
  }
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
    throwIfAborted(ctx.signal);
    const connection = await ctx.getWebApi(options.organizationId);
    throwIfAborted(ctx.signal);
    const gitApi = await connection.getGitApi();
    const projectId = ctx.resolveOptionalProjectId(options.projectId);

    const { repositoryId: resolvedRepositoryId, projectId: resolvedProjectId } =
      await resolvePullRequestRepository(gitApi, {
        pullRequestId: options.pullRequestId,
        repositoryId: options.repositoryId,
        projectId,
        throwIfNotFound: true,
      });
    throwIfAborted(ctx.signal);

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

    const entriesNeedingUpdateLookup =
      options.action === 'update'
        ? entries.filter(
            (entry) => (entry.isRequired ?? options.isRequired) === undefined,
          ).length
        : 0;
    const shouldPrefetchExistingReviewers = entriesNeedingUpdateLookup > 1;
    const phase1Concurrency = shouldPrefetchExistingReviewers
      ? Math.max(1, MAX_CONCURRENCY - 1)
      : MAX_CONCURRENCY;

    const phase1Promise = mapWithConcurrency<
      NormalizedReviewerEntry,
      Phase1ReviewerSlot
    >(entries, phase1Concurrency, async (entry, index) => {
      throwIfAborted(ctx.signal);
      try {
        const identity = await resolveIdentityId(
          ctx,
          entry.input,
          options.organizationId,
        );
        return {
          index,
          entry,
          status: 'resolved',
          resolvedId: identity.id,
        };
      } catch (err) {
        if (ctx.signal?.aborted) {
          throw err;
        }
        const mapped = mapReviewerError(
          err,
          `Failed to ${options.action} reviewer '${entry.input}' on pull request ${options.pullRequestId}`,
        );
        return {
          index,
          entry,
          status: 'failed',
          error: mapped,
        };
      }
    });

    const prefetchPromise = shouldPrefetchExistingReviewers
      ? prefetchExistingReviewerRequiredMap(
          gitApi,
          resolvedRepositoryId,
          options.pullRequestId,
          resolvedProjectId,
          ctx.signal,
        )
      : Promise.resolve(undefined);

    const [phase1Slots, existingRequiredMap] = await Promise.all([
      phase1Promise,
      prefetchPromise,
    ]);
    throwIfAborted(ctx.signal);

    const orderedResults = new Array<ReviewerMutationResult | undefined>(
      entries.length,
    ).fill(undefined);
    const orderedErrors = new Array<AzureDevOpsError | undefined>(
      entries.length,
    ).fill(undefined);
    const groupsByGuid = new Map<string, ResolvedReviewerSlot[]>();

    for (const slot of phase1Slots) {
      if (slot.status === 'failed') {
        orderedErrors[slot.index] = slot.error;
        orderedResults[slot.index] = {
          input: slot.entry.input,
          status: 'failed',
          error: slot.error.message,
        };
        continue;
      }

      const guidKey = slot.resolvedId.toLowerCase();
      const group = groupsByGuid.get(guidKey);
      if (group) {
        group.push(slot);
      } else {
        groupsByGuid.set(guidKey, [slot]);
      }
    }

    const reviewerGroups = Array.from(groupsByGuid.values());

    await mapWithConcurrency(reviewerGroups, MAX_CONCURRENCY, async (group) => {
      for (const slot of group) {
        throwIfAborted(ctx.signal);
        const { entry, resolvedId, index } = slot;
        try {
          if (options.action === 'add' || options.action === 'update') {
            let effectiveIsRequired = entry.isRequired ?? options.isRequired;

            if (
              effectiveIsRequired === undefined &&
              options.action === 'update'
            ) {
              if (existingRequiredMap) {
                effectiveIsRequired =
                  existingRequiredMap.get(resolvedId.toLowerCase()) ?? false;
              } else {
                let existing: IdentityRefWithVote | null | undefined;
                try {
                  existing = await gitApi.getPullRequestReviewer(
                    resolvedRepositoryId,
                    options.pullRequestId,
                    resolvedId,
                    resolvedProjectId,
                  );
                } catch (lookupError) {
                  if (extractErrorStatusCode(lookupError) !== 404) {
                    throw lookupError;
                  }
                  existing = undefined;
                }
                effectiveIsRequired = Boolean(existing?.isRequired);
              }
            } else if (effectiveIsRequired === undefined) {
              effectiveIsRequired = false;
            }

            const updatedReviewer = await gitApi.createPullRequestReviewer(
              {
                id: resolvedId,
                isRequired: effectiveIsRequired,
              },
              resolvedRepositoryId,
              options.pullRequestId,
              resolvedId,
              resolvedProjectId,
            );

            if (!updatedReviewer) {
              throw new AzureDevOpsResourceNotFoundError(
                `Pull request ${options.pullRequestId} or reviewer '${resolvedId}' not found in repository '${resolvedRepositoryId}'`,
              );
            }

            if (existingRequiredMap) {
              existingRequiredMap.set(
                resolvedId.toLowerCase(),
                Boolean(updatedReviewer.isRequired ?? effectiveIsRequired),
              );
            }

            orderedResults[index] = {
              input: entry.input,
              id: resolvedId,
              status: 'succeeded',
              reviewer: updatedReviewer,
            };
          } else {
            await deletePullRequestReviewerStrict(
              gitApi,
              resolvedRepositoryId,
              options.pullRequestId,
              resolvedId,
              resolvedProjectId,
            );

            orderedResults[index] = {
              input: entry.input,
              id: resolvedId,
              status: 'succeeded',
            };
          }
        } catch (err) {
          if (ctx.signal?.aborted) {
            throwIfAborted(ctx.signal);
          }
          const mapped = mapReviewerError(
            err,
            `Failed to ${options.action} reviewer '${entry.input}' on pull request ${options.pullRequestId}`,
          );
          orderedErrors[index] = mapped;
          orderedResults[index] = {
            input: entry.input,
            id: resolvedId,
            status: 'failed',
            error: mapped.message,
          };
        }
      }
    });
    throwIfAborted(ctx.signal);

    const rawErrors: AzureDevOpsError[] = [];
    for (const err of orderedErrors) {
      if (err) {
        rawErrors.push(err);
      }
    }

    const results: ReviewerMutationResult[] = [];
    for (const result of orderedResults) {
      if (result) {
        results.push(result);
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
