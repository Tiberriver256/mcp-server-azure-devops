import type { WebApi } from 'azure-devops-node-api';
import { mapPipelineError } from '../errors.ts';
import type { ListPipelinesOptions, Pipeline } from '../types.ts';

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
  try {
    const pipelinesApi = await connection.getPipelinesApi();
    const { projectId, orderBy, top, continuationToken } = options;

    // Call the pipelines API to get the list of pipelines
    const pipelines = await pipelinesApi.listPipelines(
      projectId,
      orderBy,
      top,
      continuationToken,
    );

    return pipelines;
  } catch (error) {
    mapPipelineError(error, {
      checkUnsupportedLocation: true,
      caseSensitiveMatching: true,
      notFoundPrefix: 'Project or resource not found',
      fallbackPrefix: 'Failed to list pipelines',
    });
  }
}
