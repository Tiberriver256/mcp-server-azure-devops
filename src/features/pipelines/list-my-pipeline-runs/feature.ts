import type { Build } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import type { PagedList } from 'azure-devops-node-api/interfaces/common/VSSInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveCurrentUserId } from '../../../shared/session/identity-resolver.ts';
import {
  BUILD_QUERY_ORDER_QUEUE_TIME_DESC,
  normalizeMyPipelineRuns,
  normalizePipelineBranchFilter,
  resolveBuildResultCode,
  resolveBuildStatusCode,
  resolveRequestedForFilter,
  validateMyPipelineRunsQuery,
} from './my-pipeline-runs.ts';
import type {
  ListMyPipelineRunsResult,
  MyPipelineRunResult,
  MyPipelineRunStatus,
} from './my-pipeline-runs.ts';

export interface ListMyPipelineRunsOptions {
  readonly projectId?: string;
  readonly organizationId?: string;
  readonly pipelineIds?: readonly number[];
  readonly branch?: string;
  readonly status?: MyPipelineRunStatus;
  readonly result?: MyPipelineRunResult;
  readonly top?: number;
  readonly continuationToken?: string;
}

/**
 * List pipeline runs requested for the authenticated caller across all pipelines
 * in a project using the Build API (`GET /{project}/_apis/build/builds?requestedFor=...`),
 * supporting both Azure DevOps Services and Azure DevOps Server 2019–2022.
 */
export async function listMyPipelineRuns(
  ctx: ToolContext,
  options: ListMyPipelineRunsOptions = {},
): Promise<ListMyPipelineRunsResult> {
  try {
    const projectId = ctx.resolveProjectId(options.projectId);
    const { top, pipelineIds } = validateMyPipelineRunsQuery({
      top: options.top,
      pipelineIds: options.pipelineIds,
    });

    const [currentUser, connection] = await Promise.all([
      resolveCurrentUserId(ctx, options.organizationId),
      ctx.getWebApi(options.organizationId),
    ]);
    const buildApi = await connection.getBuildApi();
    const requestedFor = resolveRequestedForFilter(currentUser);
    const branchName = normalizePipelineBranchFilter(options.branch);
    const statusFilter = resolveBuildStatusCode(options.status);
    const resultFilter = resolveBuildResultCode(options.result);

    const builds = (await buildApi.getBuilds(
      projectId,
      pipelineIds,
      undefined, // queues
      undefined, // buildNumber
      undefined, // minTime
      undefined, // maxTime
      requestedFor,
      undefined, // reasonFilter
      statusFilter,
      resultFilter,
      undefined, // tagFilters
      undefined, // properties
      top,
      options.continuationToken,
      undefined, // maxBuildsPerDefinition
      undefined, // deletedFilter
      BUILD_QUERY_ORDER_QUEUE_TIME_DESC,
      branchName,
    )) as PagedList<Build> | undefined;

    return normalizeMyPipelineRuns(builds ?? [], {
      userId: currentUser.id,
      userDisplayName: currentUser.displayName,
      projectId,
      continuationToken: builds?.continuationToken,
      top,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

    if (error instanceof Error) {
      const message = error.message.toLowerCase();
      if (
        message.includes('authentication') ||
        message.includes('unauthorized') ||
        message.includes('401')
      ) {
        throw new AzureDevOpsAuthenticationError(
          `Failed to authenticate: ${error.message}`,
        );
      }

      if (
        message.includes('not found') ||
        message.includes('does not exist') ||
        message.includes('404')
      ) {
        throw new AzureDevOpsResourceNotFoundError(
          `Project not found: ${error.message}`,
        );
      }
    }

    throw new AzureDevOpsError(
      `Failed to list my pipeline runs: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
