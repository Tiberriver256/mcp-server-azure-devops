import type { WebApi } from 'azure-devops-node-api';
import { TypeInfo } from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import { getVersionedVsoCollection } from '../../../shared/http/vso-rest-client.ts';
import { PIPELINES_AREA, PIPELINES_LOCATION_ID } from '../api-version.ts';
import { mapPipelineError } from '../errors.ts';
import type { ListPipelinesOptions, Pipeline } from '../types.ts';

export interface ListPipelinesPageResult {
  readonly items: Pipeline[];
  readonly continuationToken?: string;
}

/**
 * List a page of pipelines in a project, preserving `x-ms-continuationtoken`
 * when the underlying `VsoClient` REST transport is available.
 */
export async function listPipelinesPage(
  connection: WebApi,
  options: ListPipelinesOptions,
): Promise<ListPipelinesPageResult> {
  try {
    const pipelinesApi = await connection.getPipelinesApi();
    const { projectId, orderBy, top, continuationToken } = options;

    const restResult = await getVersionedVsoCollection<Pipeline>({
      client: pipelinesApi,
      apiVersion: '7.2-preview.1',
      area: PIPELINES_AREA,
      locationId: PIPELINES_LOCATION_ID,
      routeValues: { project: projectId },
      queryParams: {
        orderBy,
        $top: top,
        continuationToken,
      },
      typeInfo: TypeInfo.Pipeline,
    });

    if (restResult.handled) {
      return restResult.continuationToken !== undefined
        ? {
            items: restResult.items,
            continuationToken: restResult.continuationToken,
          }
        : { items: restResult.items };
    }

    const pipelines = await pipelinesApi.listPipelines(
      projectId,
      orderBy,
      top,
      continuationToken,
    );
    if (!pipelines) {
      throw new AzureDevOpsResourceNotFoundError(
        `Project '${projectId}' not found`,
      );
    }

    return { items: pipelines };
  } catch (error) {
    mapPipelineError(error, {
      checkUnsupportedLocation: true,
      caseSensitiveMatching: true,
      notFoundPrefix: 'Project or resource not found',
      fallbackPrefix: 'Failed to list pipelines',
    });
  }
}

/**
 * List pipelines in a project
 *
 * @param connection The Azure DevOps WebApi connection
 * @param options Options for listing pipelines
 * @returns List of pipelines
 */
export async function listPipelines(
  connection: WebApi,
  options: ListPipelinesOptions,
): Promise<Pipeline[]> {
  const page = await listPipelinesPage(connection, options);
  return page.items;
}
