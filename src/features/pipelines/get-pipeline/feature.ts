import type { WebApi } from 'azure-devops-node-api';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import { mapPipelineError } from '../errors.ts';
import type { GetPipelineOptions, Pipeline } from '../types.ts';

/**
 * Get a specific pipeline by ID
 *
 * @param connection The Azure DevOps WebApi connection
 * @param options Options for getting a pipeline
 * @returns Pipeline details
 */
export async function getPipeline(
  connection: WebApi,
  options: GetPipelineOptions,
): Promise<Pipeline> {
  try {
    const pipelinesApi = await connection.getPipelinesApi();
    const { projectId, pipelineId, pipelineVersion } = options;

    // Call the pipelines API to get the pipeline
    const pipeline = await pipelinesApi.getPipeline(
      projectId,
      pipelineId,
      pipelineVersion,
    );

    // If pipeline not found, API returns null instead of throwing error
    if (pipeline === null) {
      throw new AzureDevOpsResourceNotFoundError(
        `Pipeline not found with ID: ${pipelineId}`,
      );
    }

    return pipeline;
  } catch (error) {
    mapPipelineError(error, {
      checkUnsupportedLocation: true,
      caseSensitiveMatching: true,
      notFoundPrefix: 'Pipeline or project not found',
      fallbackPrefix: 'Failed to get pipeline',
    });
  }
}
