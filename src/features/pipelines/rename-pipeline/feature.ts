import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import {
  buildRenamedDefinitionPayload,
  normalizePipelineFolder,
  normalizeRenamePipelineResult,
  validatePipelineName,
} from '../pipeline-mutation-core.ts';
import type { RenamePipelineResult } from '../pipeline-mutation-core.ts';

export interface RenamePipelineOptions {
  readonly projectId: string;
  readonly pipelineId: number;
  readonly newName: string;
  readonly newFolder?: string | undefined;
  readonly comment?: string | undefined;
}

/**
 * Rename and/or move a pipeline or build definition (`buildApi.getDefinition` + `buildApi.updateDefinition`).
 * Compatible with Azure DevOps Services and Azure DevOps Server 2019–2022.
 */
export async function renamePipeline(
  connection: WebApi,
  options: RenamePipelineOptions,
): Promise<RenamePipelineResult> {
  try {
    validatePipelineName(options.newName, 'newName');
    if (options.newFolder !== undefined) {
      normalizePipelineFolder(options.newFolder);
    }

    const buildApi = await connection.getBuildApi();
    const existing = await buildApi.getDefinition(
      options.projectId,
      options.pipelineId,
    );

    if (!existing) {
      throw new AzureDevOpsResourceNotFoundError(
        `Pipeline definition ${options.pipelineId} not found in project '${options.projectId}'`,
      );
    }

    const planned = buildRenamedDefinitionPayload(existing, {
      pipelineId: options.pipelineId,
      newName: options.newName,
      newFolder: options.newFolder,
      comment: options.comment,
    });

    const updated = await buildApi.updateDefinition(
      planned.updated,
      options.projectId,
      options.pipelineId,
    );

    if (!updated) {
      throw new AzureDevOpsError(
        `Failed to update pipeline definition ${options.pipelineId}`,
      );
    }

    return normalizeRenamePipelineResult(updated, {
      projectId: options.projectId,
      pipelineId: options.pipelineId,
      previousName: planned.previousName,
      previousFolder: planned.previousFolder,
      fallbackName: planned.nextName,
      fallbackFolder: planned.nextFolder,
      comment: planned.comment,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to rename pipeline ${options.pipelineId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
