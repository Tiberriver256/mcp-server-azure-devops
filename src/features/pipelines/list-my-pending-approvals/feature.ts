import {
  AzureDevOpsError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveCurrentUserId } from '../../../shared/session/identity-resolver.ts';
import {
  PIPELINES_AREA,
  PIPELINES_UNSUPPORTED_ERROR_MESSAGE,
  PIPELINE_APPROVALS_LOCATION_ID,
  isUnsupportedPipelinesLocationError,
  negotiatePipelineApiVersion,
} from '../api-version.ts';
import { resolvePipelineApiVersion } from '../helpers.ts';
import {
  buildMyApprovalsRequestUrl,
  normalizeMyApprovals,
  validateMyApprovalsTop,
} from './my-approvals.ts';
import type {
  ListMyPendingApprovalsResult,
  MyApprovalState,
} from './my-approvals.ts';

export interface ListMyPendingApprovalsOptions {
  readonly projectId?: string | undefined;
  readonly organizationId?: string | undefined;
  readonly state?: MyApprovalState | undefined;
  readonly top?: number | undefined;
}

/**
 * List pipeline approvals assigned to the authenticated caller using
 * `GET {coreBaseUrl}/{project}/_apis/pipelines/approvals` with `OPTIONS /_apis/pipelines`
 * API version negotiation (Azure DevOps Services and Server 2020+).
 */
export async function listMyPendingApprovals(
  ctx: ToolContext,
  options: ListMyPendingApprovalsOptions = {},
): Promise<ListMyPendingApprovalsResult> {
  try {
    const projectId = ctx.resolveProjectId(options.projectId);
    const state: MyApprovalState = options.state ?? 'pending';
    const top = validateMyApprovalsTop(options.top);

    const [currentUser, connection] = await Promise.all([
      resolveCurrentUserId(ctx, options.organizationId),
      ctx.getWebApi(options.organizationId),
    ]);
    const pipelinesApi = await connection.getPipelinesApi();

    const baseUrls =
      options.organizationId && typeof ctx.resolveBaseUrls === 'function'
        ? ctx.resolveBaseUrls({ organizationId: options.organizationId })
        : ctx.baseUrls;
    const coreBaseUrl = baseUrls.coreBaseUrl.replace(/\/+$/, '');

    const apiVersion = await negotiatePipelineApiVersion({
      apiClient: pipelinesApi,
      baseUrl: coreBaseUrl,
      area: PIPELINES_AREA,
      locationId: PIPELINE_APPROVALS_LOCATION_ID,
      resourceName: 'approvals',
      fallbackApiVersion: resolvePipelineApiVersion(ctx.config.apiVersion),
      missingLocationErrorMessage: PIPELINES_UNSUPPORTED_ERROR_MESSAGE,
    });

    const url = buildMyApprovalsRequestUrl({
      coreBaseUrl,
      projectId,
      userId: currentUser.id,
      state,
      top,
      apiVersion,
    });

    const response = await ctx.requestAzureDevOps<unknown>({
      method: 'GET',
      url,
      headers: { Accept: 'application/json' },
      context: 'list my pending approvals',
    });

    return normalizeMyApprovals(response.data, {
      currentUserId: currentUser.id,
      userDisplayName: currentUser.displayName,
      projectId,
      state,
      top,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    if (isUnsupportedPipelinesLocationError(error)) {
      throw new AzureDevOpsValidationError(PIPELINES_UNSUPPORTED_ERROR_MESSAGE);
    }
    throw new AzureDevOpsError(
      `Failed to list my pending approvals: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
