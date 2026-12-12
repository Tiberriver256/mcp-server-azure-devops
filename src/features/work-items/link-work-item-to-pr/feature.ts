import type { WebApi } from 'azure-devops-node-api';
import { WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { planGuidResolution, planPullRequestLink } from '../pr-link-core.ts';
import type {
  PullRequestLinkAction,
  PullRequestLinkGuids,
  PullRequestLinkOutcome,
} from '../pr-link-core.ts';
import { isNotFoundError } from '../resolve-work-item-project.ts';
import type { WorkItem } from '../types.ts';
import {
  buildPullRequestArtifactUri,
  resolveGitIdsFromRepository,
} from '../vstfs-artifact-uri.ts';
import type { ResolvedGitIds } from '../vstfs-artifact-uri.ts';

export interface LinkWorkItemToPullRequestOptions extends PullRequestLinkGuids {
  readonly workItemId: number;
  readonly pullRequestId: number;
  readonly repositoryId?: string;
  readonly projectId?: string;
  readonly action?: PullRequestLinkAction;
}

export interface LinkWorkItemToPullRequestResult {
  workItemId: number;
  action: PullRequestLinkAction;
  artifactUri: string;
  changed: boolean;
  outcome: PullRequestLinkOutcome;
  workItem: WorkItem;
}

/**
 * Add or remove a Git pull request `ArtifactLink` on a work item. Repeating
 * the same call is safe: an existing link is not added twice and a missing
 * link is not removed.
 */
export async function linkWorkItemToPullRequest(
  connection: WebApi,
  options: LinkWorkItemToPullRequestOptions,
): Promise<LinkWorkItemToPullRequestResult> {
  const { workItemId, projectId } = options;
  const action = options.action ?? 'add';
  const guidPlan = planGuidResolution(options.repositoryId, options);

  try {
    let ids: ResolvedGitIds;
    if (guidPlan.resolved) {
      ids = guidPlan.ids;
    } else {
      const gitApi = await connection.getGitApi();
      const repository = await gitApi.getRepository(
        guidPlan.repositoryId,
        projectId,
      );
      ids = resolveGitIdsFromRepository(guidPlan.repositoryId, repository);
    }
    const artifactUri = buildPullRequestArtifactUri(ids, options.pullRequestId);

    const witApi = await connection.getWorkItemTrackingApi();
    const current = await witApi.getWorkItem(
      workItemId,
      undefined,
      undefined,
      WorkItemExpand.Relations,
      projectId,
    );
    if (!current) {
      throw new AzureDevOpsResourceNotFoundError(
        `Work item '${workItemId}' not found`,
      );
    }

    const plan = planPullRequestLink(
      action,
      artifactUri,
      current.relations,
      current.rev,
    );
    if (!plan.changed) {
      return {
        workItemId,
        action,
        artifactUri,
        changed: false,
        outcome: plan.outcome,
        workItem: current,
      };
    }

    const updated = await witApi.updateWorkItem(
      {},
      plan.document,
      workItemId,
      projectId,
    );
    if (!updated) {
      throw new AzureDevOpsResourceNotFoundError(
        `Work item '${workItemId}' not found`,
      );
    }
    return {
      workItemId,
      action,
      artifactUri,
      changed: true,
      outcome: plan.outcome,
      workItem: updated,
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    if (isNotFoundError(error)) {
      throw new AzureDevOpsResourceNotFoundError(
        `Work item '${workItemId}' or repository not found`,
      );
    }
    throw new AzureDevOpsError(
      `Failed to ${action} pull request link: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
