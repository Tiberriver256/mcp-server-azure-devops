import type { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type { WebApi } from 'azure-devops-node-api';
import type { WorkItemRelation } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { logError } from '../../../shared/logging.ts';
import { createSessionFromEnv } from '../../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveIdentityId } from '../../../shared/session/identity-resolver.ts';
import type { UpdatePullRequestOptions } from '../types.ts';
import { pullRequestStatusMapper } from '../../../shared/enums/index.ts';

function normalizeTags(tags?: string[]): string[] {
  if (!tags) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const rawTag of tags) {
    const trimmed = rawTag.trim();
    if (!trimmed) {
      continue;
    }

    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    normalized.push(trimmed);
  }

  return normalized;
}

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
    const connection =
      providedConnection ?? (await createSessionFromEnv().getWebApi());

    // Get the Git API client
    const gitApi = await connection.getGitApi();

    // First, get the current pull request
    const pullRequest = await gitApi.getPullRequestById(
      pullRequestId,
      projectId,
    );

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

    // Handle work items separately if needed
    const addIds = addWorkItemIds ?? [];
    const removeIds = removeWorkItemIds ?? [];
    if (addIds.length > 0 || removeIds.length > 0) {
      await handleWorkItems({
        connection,
        pullRequestId,
        repositoryId,
        projectId,
        workItemIdsToAdd: addIds,
        workItemIdsToRemove: removeIds,
        artifactId,
      });
    }

    // Handle reviewers separately if needed
    const addReviewerIds = addReviewers ?? [];
    const removeReviewerIds = removeReviewers ?? [];
    if (addReviewerIds.length > 0 || removeReviewerIds.length > 0) {
      await handleReviewers({
        connection,
        ctx,
        organizationId: options.organizationId,
        pullRequestId,
        repositoryId,
        projectId,
        reviewersToAdd: addReviewerIds,
        reviewersToRemove: removeReviewerIds,
      });
    }

    const normalizedTagsToAdd = normalizeTags(addTags);
    const normalizedTagsToRemove = normalizeTags(removeTags);

    if (
      effectivePullRequestId &&
      (normalizedTagsToAdd.length > 0 || normalizedTagsToRemove.length > 0)
    ) {
      let labels =
        (await gitApi.getPullRequestLabels(
          repositoryId,
          effectivePullRequestId,
          projectId,
        )) ?? [];

      const existingNames = new Set(
        labels
          .map((label) => label.name?.toLowerCase())
          .filter((name): name is string => Boolean(name)),
      );

      const tagsToCreate = normalizedTagsToAdd.filter(
        (tag) => !existingNames.has(tag.toLowerCase()),
      );

      for (const tag of tagsToCreate) {
        try {
          const createdLabel = await gitApi.createPullRequestLabel(
            { name: tag },
            repositoryId,
            effectivePullRequestId,
            projectId,
          );
          labels.push(createdLabel);
          existingNames.add(tag.toLowerCase());
        } catch (error) {
          throw new Error(
            `Failed to add tag '${tag}': ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }

      for (const tag of normalizedTagsToRemove) {
        try {
          await gitApi.deletePullRequestLabels(
            repositoryId,
            effectivePullRequestId,
            tag,
            projectId,
          );
          labels = labels.filter((label) => {
            const name = label.name?.toLowerCase();
            return name ? name !== tag.toLowerCase() : true;
          });
          existingNames.delete(tag.toLowerCase());
        } catch (error) {
          if (
            error &&
            typeof error === 'object' &&
            'statusCode' in error &&
            error.statusCode === 404
          ) {
            continue;
          }

          throw new Error(
            `Failed to remove tag '${tag}': ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }

      updatedPullRequest.labels = labels;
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
  projectId?: string;
  workItemIdsToAdd: number[];
  workItemIdsToRemove: number[];
  artifactId?: string;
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
  } = options;

  try {
    const workItemTrackingApi =
      workItemIdsToAdd.length > 0 || workItemIdsToRemove.length > 0
        ? await connection.getWorkItemTrackingApi()
        : undefined;

    // For each work item to add, create a link
    if (workItemTrackingApi && workItemIdsToAdd.length > 0) {
      for (const workItemId of workItemIdsToAdd) {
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
      }
    }

    // For each work item to remove, remove the link
    if (workItemTrackingApi && workItemIdsToRemove.length > 0) {
      for (const workItemId of workItemIdsToRemove) {
        try {
          // First, get the work item with relations expanded
          const workItem = await workItemTrackingApi.getWorkItem(
            workItemId,
            undefined, // fields
            undefined, // asOf
            WorkItemExpand.Relations,
          );

          if (workItem?.relations) {
            // Find the relationship to the pull request using the artifactId
            const prRelationIndex = workItem.relations.findIndex(
              (rel: WorkItemRelation) =>
                rel.rel === 'ArtifactLink' &&
                rel.attributes &&
                rel.attributes.name === 'Pull Request' &&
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
          logError(
            `Error removing work item ${workItemId} from pull request ${pullRequestId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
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
  connection: WebApi;
  ctx?: ToolContext;
  organizationId?: string;
  pullRequestId: number;
  repositoryId: string;
  projectId?: string;
  reviewersToAdd: string[];
  reviewersToRemove: string[];
}

async function handleReviewers(
  options: ReviewerHandlingOptions,
): Promise<void> {
  const {
    connection,
    ctx,
    organizationId,
    pullRequestId,
    repositoryId,
    projectId,
    reviewersToAdd,
    reviewersToRemove,
  } = options;

  try {
    const gitApi = await connection.getGitApi();
    const resolveReviewer = async (reviewer: string): Promise<string> => {
      if (!ctx) {
        return reviewer;
      }
      const identity = await resolveIdentityId(ctx, reviewer, organizationId);
      return identity.id;
    };

    // Add reviewers
    if (reviewersToAdd.length > 0) {
      for (const reviewer of reviewersToAdd) {
        try {
          const resolvedId = await resolveReviewer(reviewer);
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
          logError(
            `Error adding reviewer ${reviewer} to pull request ${pullRequestId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }

    // Remove reviewers
    if (reviewersToRemove.length > 0) {
      for (const reviewer of reviewersToRemove) {
        try {
          const resolvedId = await resolveReviewer(reviewer);
          await gitApi.deletePullRequestReviewer(
            repositoryId,
            pullRequestId,
            resolvedId,
            projectId,
          );
        } catch (error) {
          logError(
            `Error removing reviewer ${reviewer} from pull request ${pullRequestId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
  } catch (error) {
    throw new AzureDevOpsError(
      `Failed to update reviewers for pull request ${pullRequestId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
