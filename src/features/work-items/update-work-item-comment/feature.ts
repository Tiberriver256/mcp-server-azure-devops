import type { WebApi } from 'azure-devops-node-api';
import type { ApiResourceLocation } from 'azure-devops-node-api/interfaces/common/VsoBaseInterfaces.js';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  isNotFoundError,
} from '../../../shared/errors/index.ts';
import {
  planCommentUpdate,
  validateCommentUpdateInput,
} from '../comment-update-core.ts';
import type { CommentUpdateInput } from '../comment-update-core.ts';
import { resolveWorkItemProjectId } from '../resolve-work-item-project.ts';
import type { Comment } from '../types.ts';

const WIT_AREA = 'wit';
const COMMENTS_LOCATION_ID = '608aac0a-32e1-4493-a863-b9cf4566d257';

export interface UpdateWorkItemCommentOptions extends CommentUpdateInput {
  readonly projectId?: string | undefined;
}

/**
 * Edit an existing work item comment.
 *
 * Probes the `wit/comments` resource location to negotiate the API version.
 * Azure DevOps Server 2019 exposes only read-only comments, so this throws an
 * `AzureDevOpsValidationError` there. `format=markdown` needs Services
 * (`7.1-preview.4`).
 */
export async function updateWorkItemComment(
  connection: WebApi,
  options: UpdateWorkItemCommentOptions,
): Promise<Comment> {
  const { workItemId, commentId, text, format } =
    validateCommentUpdateInput(options);

  try {
    const witApi = await connection.getWorkItemTrackingApi();
    const projectId = await resolveWorkItemProjectId(
      witApi,
      workItemId,
      options.projectId,
    );

    let location: ApiResourceLocation | undefined;
    try {
      location = await witApi.vsoClient.beginGetLocation(
        WIT_AREA,
        COMMENTS_LOCATION_ID,
      );
    } catch {
      // A failed probe means the CRUD comments resource is unavailable.
      location = undefined;
    }

    const plan = planCommentUpdate(location, format);

    const verData = await witApi.vsoClient.getVersioningData(
      plan.apiVersion,
      WIT_AREA,
      COMMENTS_LOCATION_ID,
      { project: projectId, workItemId, commentId },
      plan.queryParams,
    );
    if (!verData.requestUrl) {
      throw new AzureDevOpsError(
        `Failed to resolve comment endpoint URL for work item '${workItemId}'`,
      );
    }

    const requestOptions = witApi.createRequestOptions(
      'application/json',
      verData.apiVersion,
    );
    const response = await witApi.rest.update<Comment>(
      verData.requestUrl,
      { text },
      requestOptions,
    );

    if (response.statusCode === 404 || !response.result) {
      throw new AzureDevOpsResourceNotFoundError(
        `Comment '${commentId}' not found on work item '${workItemId}'`,
      );
    }
    return response.result;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    if (isNotFoundError(error)) {
      throw new AzureDevOpsResourceNotFoundError(
        `Comment '${commentId}' not found on work item '${workItemId}'`,
      );
    }
    throw new AzureDevOpsError(
      `Failed to update work item comment: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
