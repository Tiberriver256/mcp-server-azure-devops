import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import {
  normalizePipelineRevisions,
  validatePipelineRevisionsInput,
} from '../pipeline-revisions-core.ts';
import type {
  ListPipelineRevisionsResult,
  PipelineRevisionOrder,
} from '../pipeline-revisions-core.ts';

export interface ListPipelineRevisionsOptions {
  readonly projectId: string;
  readonly pipelineId: number;
  readonly top?: number | undefined;
  readonly order?: PipelineRevisionOrder | undefined;
}

/**
 * List revision history for a pipeline or build definition (`buildApi.getDefinitionRevisions`).
 * Compatible with Azure DevOps Services and Azure DevOps Server 2019–2022.
 */
export async function listPipelineRevisions(
  connection: WebApi,
  options: ListPipelineRevisionsOptions,
): Promise<ListPipelineRevisionsResult> {
  try {
    const validated = validatePipelineRevisionsInput({
      pipelineId: options.pipelineId,
      top: options.top,
      order: options.order,
    });

    const buildApi = await connection.getBuildApi();
    const rawRevisions = await buildApi.getDefinitionRevisions(
      options.projectId,
      validated.pipelineId,
    );
    if (!rawRevisions) {
      throw new AzureDevOpsResourceNotFoundError(
        `Pipeline ${validated.pipelineId} not found in project '${options.projectId}'`,
      );
    }

    return normalizePipelineRevisions(rawRevisions, {
      projectId: options.projectId,
      pipelineId: validated.pipelineId,
      top: validated.top,
      order: validated.order,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to list revisions for pipeline ${options.pipelineId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
