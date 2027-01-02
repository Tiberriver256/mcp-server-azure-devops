import type { WebApi } from 'azure-devops-node-api';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import { mapPipelineError } from '../errors.ts';
import { normalizeBranch, resolvePipelineProjectId } from '../helpers.ts';
import type { Run, TriggerPipelineOptions } from '../types.ts';

/**
 * Trigger a pipeline run
 *
 * @param connection The Azure DevOps WebApi connection
 * @param options Options for triggering a pipeline
 * @returns The run details
 */
export async function triggerPipeline(
  connection: WebApi,
  options: TriggerPipelineOptions,
): Promise<Run> {
  try {
    const pipelinesApi = await connection.getPipelinesApi();
    const projectId = resolvePipelineProjectId(options.projectId);
    const { pipelineId, branch, variables, templateParameters, stagesToSkip } =
      options;

    // Prepare run parameters
    const runParameters: Record<string, unknown> = {};

    // Add variables
    if (variables) {
      runParameters['variables'] = variables;
    }

    // Add template parameters
    if (templateParameters) {
      runParameters['templateParameters'] = templateParameters;
    }

    // Add stages to skip
    if (stagesToSkip && stagesToSkip.length > 0) {
      runParameters['stagesToSkip'] = stagesToSkip;
    }

    // Prepare resources (including normalized branch ref)
    const refName = normalizeBranch(branch);
    const resources: Record<string, unknown> = refName
      ? { repositories: { self: { refName } } }
      : {};

    // Add resources to run parameters if not empty
    if (Object.keys(resources).length > 0) {
      runParameters['resources'] = resources;
    }
    // Call pipeline API to run pipeline
    const result = await pipelinesApi.runPipeline(
      runParameters,
      projectId,
      pipelineId,
    );

    // typed-rest-client resolves HTTP 404 Not Found to null instead of rejecting
    if (!result) {
      throw new AzureDevOpsResourceNotFoundError(
        `Pipeline ${pipelineId} not found in project ${projectId}`,
      );
    }

    return result;
  } catch (error) {
    mapPipelineError(error, {
      checkUnsupportedLocation: true,
      caseSensitiveMatching: true,
      notFoundPrefix: 'Pipeline or project not found',
      fallbackPrefix: 'Failed to trigger pipeline',
    });
  }
}
