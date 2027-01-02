import type {
  GitPullRequest,
  GitPullRequestSearchCriteria,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveCurrentUserId } from '../../../shared/session/identity-resolver.ts';
import {
  MAX_COMBINED_MY_PR_FETCH_TOP,
  mergeMyPullRequests,
  resolvePullRequestStatusCode,
  validateMyPullRequestsPagination,
} from './my-pull-requests.ts';
import type {
  ListMyPullRequestsResult,
  MyPullRequestRole,
  MyPullRequestStatus,
} from './my-pull-requests.ts';

export interface ListMyPullRequestsOptions {
  readonly projectId?: string | undefined;
  readonly organizationId?: string | undefined;
  readonly repositoryId?: string | undefined;
  readonly role?: MyPullRequestRole | undefined;
  readonly status?: MyPullRequestStatus | undefined;
  readonly top?: number | undefined;
  readonly skip?: number | undefined;
}

const MAX_COMBINED_FETCH_TOP = MAX_COMBINED_MY_PR_FETCH_TOP;

/**
 * List pull requests authored by or assigned for review to the authenticated
 * caller across Azure DevOps Services and Azure DevOps Server 2019–2022.
 */
export async function listMyPullRequests(
  ctx: ToolContext,
  options: ListMyPullRequestsOptions = {},
): Promise<ListMyPullRequestsResult> {
  try {
    const projectId = ctx.resolveProjectId(options.projectId);
    const role: MyPullRequestRole = options.role ?? 'all';
    const status: MyPullRequestStatus = options.status ?? 'active';
    const { top, skip } = validateMyPullRequestsPagination(
      options.top,
      options.skip,
    );

    const [currentUser, connection] = await Promise.all([
      resolveCurrentUserId(ctx, options.organizationId),
      ctx.getWebApi(options.organizationId),
    ]);
    const gitApi = await connection.getGitApi();
    const statusCode = resolvePullRequestStatusCode(status);
    const repositoryId = options.repositoryId?.trim() || undefined;

    const queryPullRequests = async (
      criteria: GitPullRequestSearchCriteria,
      querySkip: number,
      queryTop: number,
    ): Promise<GitPullRequest[]> => {
      if (repositoryId) {
        const result = await gitApi.getPullRequests(
          repositoryId,
          criteria,
          projectId,
          undefined,
          querySkip,
          queryTop,
        );
        if (!result) {
          throw new AzureDevOpsResourceNotFoundError(
            `Repository '${repositoryId}' not found in project '${projectId}'`,
          );
        }
        return result;
      }
      const result = await gitApi.getPullRequestsByProject(
        projectId,
        criteria,
        undefined,
        querySkip,
        queryTop,
      );
      if (!result) {
        throw new AzureDevOpsResourceNotFoundError(
          `Project '${projectId}' not found`,
        );
      }
      return result;
    };

    if (role === 'all') {
      const combinedTop = Math.min(skip + top + 1, MAX_COMBINED_FETCH_TOP);
      const [authored, reviewing] = await Promise.all([
        queryPullRequests(
          { status: statusCode, creatorId: currentUser.id },
          0,
          combinedTop,
        ),
        queryPullRequests(
          { status: statusCode, reviewerId: currentUser.id },
          0,
          combinedTop,
        ),
      ]);

      return mergeMyPullRequests({
        currentUserId: currentUser.id,
        userDisplayName: currentUser.displayName,
        projectId,
        repositoryId,
        role,
        status,
        authored,
        reviewing,
        top,
        skip,
        fetchedLimitPerQuery: combinedTop,
      });
    }

    if (role === 'author') {
      const authored = await queryPullRequests(
        { status: statusCode, creatorId: currentUser.id },
        skip,
        top,
      );
      return mergeMyPullRequests({
        currentUserId: currentUser.id,
        userDisplayName: currentUser.displayName,
        projectId,
        repositoryId,
        role,
        status,
        authored,
        top,
        skip,
        fetchedLimitPerQuery: top,
      });
    }

    const reviewing = await queryPullRequests(
      { status: statusCode, reviewerId: currentUser.id },
      skip,
      top,
    );
    return mergeMyPullRequests({
      currentUserId: currentUser.id,
      userDisplayName: currentUser.displayName,
      projectId,
      repositoryId,
      role,
      status,
      reviewing,
      top,
      skip,
      fetchedLimitPerQuery: top,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to list my pull requests: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
