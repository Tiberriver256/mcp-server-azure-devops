import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import {
  PIPELINES_AREA,
  PIPELINES_LOCATION_ID,
  PIPELINES_UNSUPPORTED_ERROR_MESSAGE,
  isUnsupportedPipelinesLocationError,
  negotiatePipelineApiVersion,
} from '../api-version.ts';
import { resolvePipelineApiVersion } from '../helpers.ts';
import {
  buildCreatePipelinePayload,
  buildCreatePipelineUrl,
  isUuidString,
  normalizeCreatePipelineResult,
} from '../pipeline-mutation-core.ts';
import type {
  CreatePipelineResult,
  PipelineRepositoryType,
} from '../pipeline-mutation-core.ts';

export interface CreatePipelineOptions {
  readonly projectId?: string | undefined;
  readonly name: string;
  readonly folder?: string | undefined;
  readonly yamlPath: string;
  readonly repositoryType?: PipelineRepositoryType | undefined;
  readonly repositoryId: string;
  readonly serviceConnectionId?: string | undefined;
}

/**
 * Create a YAML pipeline via negotiated `POST {coreBaseUrl}/{project}/_apis/pipelines`.
 * Requires Azure DevOps Services or Azure DevOps Server 2020+.
 */
export async function createPipeline(
  ctx: ToolContext,
  options: CreatePipelineOptions,
): Promise<CreatePipelineResult> {
  try {
    const projectId = ctx.resolveProjectId(options.projectId);
    const repositoryType: PipelineRepositoryType =
      options.repositoryType ?? 'azureReposGit';

    // Validate all inputs before making network calls.
    const initialPayload = buildCreatePipelinePayload({
      name: options.name,
      folder: options.folder,
      yamlPath: options.yamlPath,
      repositoryType,
      repositoryId: options.repositoryId,
      serviceConnectionId: options.serviceConnectionId,
    });

    const connection = await ctx.getWebApi();
    let resolvedRepositoryId = options.repositoryId.trim();
    let resolvedRepositoryName: string | undefined;

    if (
      repositoryType === 'azureReposGit' &&
      !isUuidString(resolvedRepositoryId)
    ) {
      const gitApi = await connection.getGitApi();
      const repo = await gitApi.getRepository(resolvedRepositoryId, projectId);
      if (!repo?.id) {
        throw new AzureDevOpsResourceNotFoundError(
          `Repository '${resolvedRepositoryId}' not found in project '${projectId}'`,
        );
      }
      resolvedRepositoryId = repo.id;
      resolvedRepositoryName = repo.name ?? options.repositoryId.trim();
    }

    const payload = buildCreatePipelinePayload({
      name: initialPayload.name,
      folder: initialPayload.folder,
      yamlPath: initialPayload.configuration.path,
      repositoryType,
      repositoryId: resolvedRepositoryId,
      repositoryName: resolvedRepositoryName,
      serviceConnectionId: options.serviceConnectionId,
    });

    const pipelinesApi = await connection.getPipelinesApi();
    const coreBaseUrl = ctx.baseUrls.coreBaseUrl.replace(/\/+$/, '');

    const apiVersion = await negotiatePipelineApiVersion({
      apiClient: pipelinesApi,
      baseUrl: coreBaseUrl,
      area: PIPELINES_AREA,
      locationId: PIPELINES_LOCATION_ID,
      resourceName: 'pipelines',
      fallbackApiVersion: resolvePipelineApiVersion(ctx.config.apiVersion),
      missingLocationErrorMessage: PIPELINES_UNSUPPORTED_ERROR_MESSAGE,
    });

    const url = buildCreatePipelineUrl({
      coreBaseUrl,
      projectId,
      apiVersion,
    });

    const response = await ctx.requestAzureDevOps<unknown>({
      method: 'POST',
      url,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: payload,
      context: 'create pipeline',
    });

    return normalizeCreatePipelineResult(response.data, {
      projectId,
      fallbackName: payload.name,
      fallbackFolder: payload.folder,
      yamlPath: payload.configuration.path,
      repositoryType,
      repositoryId: resolvedRepositoryId,
      repositoryName: resolvedRepositoryName,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    if (isUnsupportedPipelinesLocationError(error)) {
      throw new AzureDevOpsValidationError(PIPELINES_UNSUPPORTED_ERROR_MESSAGE);
    }
    throw new AzureDevOpsError(
      `Failed to create pipeline '${options.name}': ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
