import type { WebApi } from 'azure-devops-node-api';
import { normalizeGitFullRef } from '../../../shared/domain/ado-identifiers.ts';
import { normalizeUniqueStrings } from '../../../shared/domain/ado-normalization.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveIdentityId } from '../../../shared/session/identity-resolver.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import type { CreatePullRequestOptions, PullRequest } from '../types.ts';

const MAX_CONCURRENCY = 5;

/**
 * Create a pull request
 *
 * @param connection The Azure DevOps WebApi connection
 * @param projectId The ID or name of the project
 * @param repositoryId The ID or name of the repository
 * @param options Options for creating the pull request
 * @returns The created pull request
 */
export async function createPullRequest(
  connection: WebApi,
  projectId: string,
  repositoryId: string,
  options: CreatePullRequestOptions,
  ctx?: ToolContext,
): Promise<PullRequest> {
  try {
    if (!options.title) {
      throw new Error('Title is required');
    }

    if (!options.sourceRefName) {
      throw new Error('Source branch is required');
    }

    if (!options.targetRefName) {
      throw new Error('Target branch is required');
    }

    throwIfAborted(ctx?.signal);
    const gitApi = await connection.getGitApi();
    throwIfAborted(ctx?.signal);

    const normalizedTags = normalizeUniqueStrings(options.tags);

    const resolvedReviewerIds = options.reviewers
      ? await mapWithConcurrency(
          options.reviewers,
          MAX_CONCURRENCY,
          async (reviewer) => {
            throwIfAborted(ctx?.signal);
            if (!ctx) {
              return reviewer;
            }
            const identity = await resolveIdentityId(
              ctx,
              reviewer,
              options.organizationId,
            );
            return identity.id;
          },
        )
      : undefined;
    throwIfAborted(ctx?.signal);

    // Create the pull request object
    const pullRequest: PullRequest = {
      title: options.title,
      ...(options.description !== undefined
        ? { description: options.description }
        : {}),
      sourceRefName: normalizeGitFullRef(options.sourceRefName),
      targetRefName: normalizeGitFullRef(options.targetRefName),
      isDraft: options.isDraft || false,
      ...(options.workItemRefs !== undefined
        ? {
            workItemRefs: options.workItemRefs.map((id) => ({
              id: id.toString(),
            })),
          }
        : {}),
      ...(resolvedReviewerIds !== undefined
        ? {
            reviewers: resolvedReviewerIds.map((reviewerId) => ({
              id: reviewerId,
              isRequired: true,
            })),
          }
        : {}),
    };

    if (options.additionalProperties) {
      Object.assign(pullRequest, options.additionalProperties);
    }

    if (normalizedTags.length > 0) {
      pullRequest.labels = normalizedTags.map((tag) => ({ name: tag }));
    }

    // Create the pull request
    const createdPullRequest = await gitApi.createPullRequest(
      pullRequest,
      repositoryId,
      projectId,
    );

    if (!createdPullRequest) {
      throw new Error('Failed to create pull request');
    }

    if (normalizedTags.length > 0) {
      const pullRequestId = createdPullRequest.pullRequestId;

      if (!pullRequestId) {
        throw new Error('Pull request created without identifier for tagging');
      }

      const existing = new Set(
        (createdPullRequest.labels ?? [])
          .map((label) => label.name?.toLowerCase())
          .filter((name): name is string => Boolean(name)),
      );

      const tagsToCreate = normalizedTags.filter(
        (tag) => !existing.has(tag.toLowerCase()),
      );

      if (tagsToCreate.length > 0) {
        const createdLabels = await mapWithConcurrency(
          tagsToCreate,
          MAX_CONCURRENCY,
          async (tag) => {
            throwIfAborted(ctx?.signal);
            return await gitApi.createPullRequestLabel(
              { name: tag },
              repositoryId,
              pullRequestId,
              projectId,
            );
          },
        );
        throwIfAborted(ctx?.signal);

        createdPullRequest.labels = [
          ...(createdPullRequest.labels ?? []),
          ...createdLabels,
        ];
      }
    }

    return createdPullRequest;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to create pull request: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
