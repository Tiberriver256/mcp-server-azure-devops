import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type { WebApiTagDefinition } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type { WebApi } from 'azure-devops-node-api';
import type {
  WorkItem,
  WorkItemRelation,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  WorkItemErrorPolicy,
  WorkItemExpand,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { normalizeUniqueStrings } from '../../../shared/domain/ado-normalization.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { logError } from '../../../shared/logging.ts';
import {
  createSessionFromEnv,
  throwIfAborted,
} from '../../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveIdentityId } from '../../../shared/session/identity-resolver.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import type { UpdatePullRequestOptions } from '../types.ts';
import { pullRequestStatusMapper } from '../../../shared/enums/index.ts';

const WORK_ITEM_BATCH_SIZE = 200;
const MAX_CONCURRENCY = 5;

/**
 * Updates an existing pull request in Azure DevOps with the specified changes.
 *
 * @param options - The options for updating the pull request
 * @param providedConnection - Optional reusable WebApi connection (preferred)
 * @returns The updated pull request
 */
export const updatePullRequest = async (
  options: UpdatePullRequestOptions,
  providedConnection?: WebApi,
  ctx?: ToolContext,
): Promise<GitPullRequest> => {
  const {
    projectId,
    repositoryId,
    pullRequestId,
    title,
    description,
    status,
    isDraft,
    addWorkItemIds,
    removeWorkItemIds,
    addReviewers,
    removeReviewers,
    addTags,
    removeTags,
    additionalProperties,
  } = options;

  try {
    throwIfAborted(ctx?.signal);
    const connection =
      providedConnection ?? (await createSessionFromEnv().getWebApi());
    throwIfAborted(ctx?.signal);

    // Get the Git API client
    const gitApi = await connection.getGitApi();
    throwIfAborted(ctx?.signal);

    // First, get the current pull request
    const pullRequest = await gitApi.getPullRequestById(
      pullRequestId,
      projectId,
    );
    throwIfAborted(ctx?.signal);

    if (!pullRequest) {
      throw new AzureDevOpsError(
        `Pull request ${pullRequestId} not found in repository ${repositoryId}`,
      );
    }

    // Store the artifactId for work item linking
    const artifactId = pullRequest.artifactId;
    const effectivePullRequestId = pullRequest.pullRequestId ?? pullRequestId;

    // Create an object with the properties to update
    const updateObject: Partial<GitPullRequest> = {};

    if (title !== undefined) {
      updateObject.title = title;
    }

    if (description !== undefined) {
      updateObject.description = description;
    }

    if (isDraft !== undefined) {
      updateObject.isDraft = isDraft;
    }

    if (status) {
      const enumStatus = pullRequestStatusMapper.toEnum(status);
      if (enumStatus !== undefined) {
        updateObject.status = enumStatus;
      } else {
        throw new AzureDevOpsError(
          `Invalid status: ${status}. Valid values are: active, abandoned, completed`,
        );
      }
    }

    // Add any additional properties that were specified
    if (additionalProperties) {
      Object.assign(updateObject, additionalProperties);
    }

    // Update the pull request
    const updatedPullRequest = await gitApi.updatePullRequest(
      updateObject,
      repositoryId,
      pullRequestId,
      projectId,
    );
    if (!updatedPullRequest) {
      throw new AzureDevOpsError(
        `Pull request ${pullRequestId} update returned an empty response in repository ${repositoryId}`,
      );
    }
    throwIfAborted(ctx?.signal);

    // Run independent post-update phases concurrently
    const phases: Promise<void>[] = [];

    const addIds = addWorkItemIds ?? [];
    const removeIds = removeWorkItemIds ?? [];
    if (addIds.length > 0 || removeIds.length > 0) {
      phases.push(
        handleWorkItems({
          connection,
          pullRequestId,
          repositoryId,
          projectId,
          workItemIdsToAdd: addIds,
          workItemIdsToRemove: removeIds,
          artifactId,
          signal: ctx?.signal,
        }),
      );
    }

    const addReviewerIds = addReviewers ?? [];
    const removeReviewerIds = removeReviewers ?? [];
    if (addReviewerIds.length > 0 || removeReviewerIds.length > 0) {
      phases.push(
        handleReviewers({
          gitApi,
          ctx,
          organizationId: options.organizationId,
          pullRequestId,
          repositoryId,
          projectId,
          reviewersToAdd: addReviewerIds,
          reviewersToRemove: removeReviewerIds,
        }),
      );
    }

    const normalizedTagsToAdd = normalizeUniqueStrings(addTags);
    const normalizedTagsToRemove = normalizeUniqueStrings(removeTags);
    if (
      effectivePullRequestId &&
      (normalizedTagsToAdd.length > 0 || normalizedTagsToRemove.length > 0)
    ) {
      phases.push(
        handleTags({
          gitApi,
          pullRequestId: effectivePullRequestId,
          repositoryId,
          projectId,
          tagsToAdd: normalizedTagsToAdd,
          tagsToRemove: normalizedTagsToRemove,
          signal: ctx?.signal,
        }).then((labels) => {
          updatedPullRequest.labels = labels;
        }),
      );
    }

    if (phases.length > 0) {
      await Promise.all(phases);
      throwIfAborted(ctx?.signal);
    }

    return updatedPullRequest;
  } catch (error) {
    throw new AzureDevOpsError(
      `Failed to update pull request ${pullRequestId} in repository ${repositoryId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

/**
 * Handle adding or removing work items from a pull request
 */
interface WorkItemHandlingOptions {
  connection: WebApi;
  pullRequestId: number;
  repositoryId: string;
  projectId?: string | undefined;
  workItemIdsToAdd: number[];
  workItemIdsToRemove: number[];
  artifactId?: string | undefined;
  signal?: AbortSignal | undefined;
}

async function handleWorkItems(
  options: WorkItemHandlingOptions,
): Promise<void> {
  const {
    connection,
    pullRequestId,
    repositoryId,
    projectId,
    workItemIdsToAdd,
    workItemIdsToRemove,
    artifactId,
    signal,
  } = options;

  try {
    throwIfAborted(signal);
    const workItemTrackingApi =
      workItemIdsToAdd.length > 0 || workItemIdsToRemove.length > 0
        ? await connection.getWorkItemTrackingApi()
        : undefined;

    // For each work item to add, create a link (runs before removals for overlapping IDs)
    if (workItemTrackingApi && workItemIdsToAdd.length > 0) {
      const uniqueAddIds = [...new Set(workItemIdsToAdd)];
      await mapWithConcurrency(
        uniqueAddIds,
        MAX_CONCURRENCY,
        async (workItemId) => {
          throwIfAborted(signal);
          // Add the relationship between the work item and pull request
          await workItemTrackingApi.updateWorkItem(
            null,
            [
              {
                op: 'add',
                path: '/relations/-',
                value: {
                  rel: 'ArtifactLink',
                  // Use the artifactId if available, otherwise fall back to the old format
                  url:
                    artifactId ||
                    `vstfs:///Git/PullRequestId/${projectId ?? ''}/${repositoryId}/${pullRequestId}`,
                  attributes: {
                    name: 'Pull Request',
                  },
                },
              },
            ],
            workItemId,
          );
        },
      );
      throwIfAborted(signal);
    }

    // For each work item to remove, batch-fetch relations and remove the link
    if (workItemTrackingApi && workItemIdsToRemove.length > 0) {
      throwIfAborted(signal);
      const uniqueRemoveIds = [...new Set(workItemIdsToRemove)];
      const workItemsById = new Map<number, WorkItem>();
      const fallbackIds = new Set<number>();

      const chunks: number[][] = [];
      for (let i = 0; i < uniqueRemoveIds.length; i += WORK_ITEM_BATCH_SIZE) {
        chunks.push(uniqueRemoveIds.slice(i, i + WORK_ITEM_BATCH_SIZE));
      }

      if (typeof workItemTrackingApi.getWorkItemsBatch === 'function') {
        await mapWithConcurrency(chunks, MAX_CONCURRENCY, async (chunk) => {
          throwIfAborted(signal);
          try {
            const batch = await workItemTrackingApi.getWorkItemsBatch(
              {
                ids: chunk,
                $expand: WorkItemExpand.Relations,
                errorPolicy: WorkItemErrorPolicy.Omit,
              },
              projectId,
            );
            for (const item of batch ?? []) {
              if (item && typeof item.id === 'number') {
                workItemsById.set(item.id, item);
              }
            }
          } catch (error) {
            if (signal?.aborted) {
              throw error;
            }
            for (const id of chunk) {
              fallbackIds.add(id);
            }
          }
        });
        throwIfAborted(signal);
      } else {
        for (const id of uniqueRemoveIds) {
          fallbackIds.add(id);
        }
      }

      await mapWithConcurrency(
        uniqueRemoveIds,
        MAX_CONCURRENCY,
        async (workItemId) => {
          throwIfAborted(signal);
          try {
            const workItem = fallbackIds.has(workItemId)
              ? await workItemTrackingApi.getWorkItem(
                  workItemId,
                  undefined, // fields
                  undefined, // asOf
                  WorkItemExpand.Relations,
                )
              : workItemsById.get(workItemId);

            if (workItem?.relations) {
              // Find the relationship to the pull request using the artifactId
              const prRelationIndex = workItem.relations.findIndex(
                (rel: WorkItemRelation) =>
                  rel.rel === 'ArtifactLink' &&
                  rel.attributes &&
                  rel.attributes['name'] === 'Pull Request' &&
                  rel.url === artifactId,
              );

              if (prRelationIndex !== -1) {
                // Remove the relationship
                await workItemTrackingApi.updateWorkItem(
                  null,
                  [
                    {
                      op: 'remove',
                      path: `/relations/${prRelationIndex}`,
                    },
                  ],
                  workItemId,
                );
              }
            }
          } catch (error) {
            if (signal?.aborted) {
              throw error;
            }
            logError(
              `Error removing work item ${workItemId} from pull request ${pullRequestId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        },
      );
      throwIfAborted(signal);
    }
  } catch (error) {
    throw new AzureDevOpsError(
      `Failed to update work item links for pull request ${pullRequestId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Handle adding or removing reviewers from a pull request
 */
interface ReviewerHandlingOptions {
  gitApi: IGitApi;
  ctx?: ToolContext | undefined;
  organizationId?: string | undefined;
  pullRequestId: number;
  repositoryId: string;
  projectId?: string | undefined;
  reviewersToAdd: string[];
  reviewersToRemove: string[];
}

async function handleReviewers(
  options: ReviewerHandlingOptions,
): Promise<void> {
  const {
    gitApi,
    ctx,
    organizationId,
    pullRequestId,
    repositoryId,
    projectId,
    reviewersToAdd,
    reviewersToRemove,
  } = options;

  try {
    throwIfAborted(ctx?.signal);
    const resolveUniqueReviewers = async (
      rawReviewers: string[],
      actionVerb: 'adding' | 'removing',
    ): Promise<Array<{ input: string; resolvedId: string }>> => {
      const resolvedEntries = await mapWithConcurrency(
        rawReviewers,
        MAX_CONCURRENCY,
        async (reviewer) => {
          throwIfAborted(ctx?.signal);
          try {
            const resolvedId = ctx
              ? (await resolveIdentityId(ctx, reviewer, organizationId)).id
              : reviewer;
            return { input: reviewer, resolvedId };
          } catch (error) {
            if (ctx?.signal?.aborted) {
              throw error;
            }
            logError(
              `Error ${actionVerb} reviewer ${reviewer} ${actionVerb === 'adding' ? 'to' : 'from'} pull request ${pullRequestId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
            return undefined;
          }
        },
      );
      throwIfAborted(ctx?.signal);

      const dedupedByGuid = new Map<
        string,
        { input: string; resolvedId: string }
      >();
      for (const entry of resolvedEntries) {
        if (!entry) {
          continue;
        }
        const key = entry.resolvedId.toLowerCase();
        if (!dedupedByGuid.has(key)) {
          dedupedByGuid.set(key, entry);
        }
      }
      return Array.from(dedupedByGuid.values());
    };

    // Add reviewers (runs before removals for overlapping reviewers)
    if (reviewersToAdd.length > 0) {
      throwIfAborted(ctx?.signal);
      const uniqueAddReviewers = await resolveUniqueReviewers(
        reviewersToAdd,
        'adding',
      );
      await mapWithConcurrency(
        uniqueAddReviewers,
        MAX_CONCURRENCY,
        async ({ input, resolvedId }) => {
          throwIfAborted(ctx?.signal);
          try {
            await gitApi.createPullRequestReviewer(
              {
                id: resolvedId,
                isRequired: false,
              },
              repositoryId,
              pullRequestId,
              resolvedId,
              projectId,
            );
          } catch (error) {
            if (ctx?.signal?.aborted) {
              throw error;
            }
            logError(
              `Error adding reviewer ${input} to pull request ${pullRequestId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        },
      );
      throwIfAborted(ctx?.signal);
    }

    // Remove reviewers
    if (reviewersToRemove.length > 0) {
      throwIfAborted(ctx?.signal);
      const uniqueRemoveReviewers = await resolveUniqueReviewers(
        reviewersToRemove,
        'removing',
      );
      await mapWithConcurrency(
        uniqueRemoveReviewers,
        MAX_CONCURRENCY,
        async ({ input, resolvedId }) => {
          throwIfAborted(ctx?.signal);
          try {
            await gitApi.deletePullRequestReviewer(
              repositoryId,
              pullRequestId,
              resolvedId,
              projectId,
            );
          } catch (error) {
            if (ctx?.signal?.aborted) {
              throw error;
            }
            logError(
              `Error removing reviewer ${input} from pull request ${pullRequestId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        },
      );
      throwIfAborted(ctx?.signal);
    }
  } catch (error) {
    throw new AzureDevOpsError(
      `Failed to update reviewers for pull request ${pullRequestId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Handle adding or removing tags (labels) on a pull request
 */
interface TagHandlingOptions {
  gitApi: IGitApi;
  pullRequestId: number;
  repositoryId: string;
  projectId?: string | undefined;
  tagsToAdd: string[];
  tagsToRemove: string[];
  signal?: AbortSignal | undefined;
}

async function handleTags(
  options: TagHandlingOptions,
): Promise<WebApiTagDefinition[]> {
  const {
    gitApi,
    pullRequestId,
    repositoryId,
    projectId,
    tagsToAdd,
    tagsToRemove,
    signal,
  } = options;

  throwIfAborted(signal);
  const existingLabels =
    (await gitApi.getPullRequestLabels(
      repositoryId,
      pullRequestId,
      projectId,
    )) ?? [];
  throwIfAborted(signal);

  const existingNames = new Set(
    existingLabels
      .map((label) => label.name?.toLowerCase())
      .filter((name): name is string => Boolean(name)),
  );

  const tagsToCreate = tagsToAdd.filter(
    (tag) => !existingNames.has(tag.toLowerCase()),
  );

  const createdLabels = await mapWithConcurrency(
    tagsToCreate,
    MAX_CONCURRENCY,
    async (tag) => {
      throwIfAborted(signal);
      try {
        return await gitApi.createPullRequestLabel(
          { name: tag },
          repositoryId,
          pullRequestId,
          projectId,
        );
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        throw new Error(
          `Failed to add tag '${tag}': ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    },
  );
  throwIfAborted(signal);

  const labels = [...existingLabels, ...createdLabels];

  const removedTags = await mapWithConcurrency(
    tagsToRemove,
    MAX_CONCURRENCY,
    async (tag) => {
      throwIfAborted(signal);
      try {
        await gitApi.deletePullRequestLabels(
          repositoryId,
          pullRequestId,
          tag,
          projectId,
        );
        return tag.toLowerCase();
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        if (
          error &&
          typeof error === 'object' &&
          'statusCode' in error &&
          error.statusCode === 404
        ) {
          return null;
        }

        throw new Error(
          `Failed to remove tag '${tag}': ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    },
  );
  throwIfAborted(signal);

  const removedTagNames = new Set(
    removedTags.filter((name): name is string => name !== null),
  );

  return labels.filter((label) => {
    const name = label.name?.toLowerCase();
    return name ? !removedTagNames.has(name) : true;
  });
}
