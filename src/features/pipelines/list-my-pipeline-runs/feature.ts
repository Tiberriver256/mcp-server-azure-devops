import type { Build } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import type { PagedList } from 'azure-devops-node-api/interfaces/common/VSSInterfaces.js';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveCurrentUserId } from '../../../shared/session/identity-resolver.ts';
import { mapPipelineError } from '../errors.ts';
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
  readonly projectId?: string | undefined;
  readonly organizationId?: string | undefined;
  readonly pipelineIds?: readonly number[] | undefined;
  readonly branch?: string | undefined;
  readonly status?: MyPipelineRunStatus | undefined;
  readonly result?: MyPipelineRunResult | undefined;
  readonly top?: number | undefined;
  readonly continuationToken?: string | undefined;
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

    if (!builds) {
      throw new AzureDevOpsResourceNotFoundError(
        `Project '${projectId}' not found`,
      );
    }

    return normalizeMyPipelineRuns(builds, {
      userId: currentUser.id,
      userDisplayName: currentUser.displayName,
      projectId,
      continuationToken: builds.continuationToken,
      top,
    });
  } catch (error) {
    mapPipelineError(error, {
      notFoundPrefix: 'Project not found',
      fallbackPrefix: 'Failed to list my pipeline runs',
    });
  }
}
