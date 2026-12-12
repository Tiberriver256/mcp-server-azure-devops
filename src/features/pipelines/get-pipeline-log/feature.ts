import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import {
  BUILD_AREA,
  BUILD_LOGS_LOCATION_ID,
  negotiatePipelineApiVersion,
} from '../api-version.ts';
import {
  resolvePipelineApiVersion,
  resolvePipelineProjectId,
} from '../helpers.ts';
import type { GetPipelineLogOptions, PipelineLogContent } from '../types.ts';

export async function getPipelineLog(
  connection: WebApi,
  options: GetPipelineLogOptions,
  ctx?: ToolContext,
): Promise<PipelineLogContent> {
  try {
    throwIfAborted(ctx?.signal);
    const buildApi = await connection.getBuildApi();
    const projectId = ctx
      ? ctx.resolveProjectId(options.projectId)
      : resolvePipelineProjectId(options.projectId);
    const { runId, logId, format, startLine, endLine } = options;

    await ctx?.reportProgress?.(
      0,
      2,
      `Fetching pipeline log ${logId} for run ${runId}`,
    );

    if (format === 'json') {
      const baseUrl = connection.serverUrl.replace(/\/+$/, '');
      const apiVersion = await negotiatePipelineApiVersion({
        apiClient: buildApi,
        baseUrl,
        area: BUILD_AREA,
        locationId: BUILD_LOGS_LOCATION_ID,
        resourceName: 'logs',
        fallbackApiVersion: resolvePipelineApiVersion(ctx?.config.apiVersion),
      });
      throwIfAborted(ctx?.signal);
      await ctx?.reportProgress?.(
        1,
        2,
        `Downloading pipeline log ${logId} for run ${runId}`,
      );
      const route = `${encodeURIComponent(projectId)}/_apis/build/builds/${runId}/logs/${logId}`;
      const url = new URL(`${route}`, `${baseUrl}/`);
      url.searchParams.set('api-version', apiVersion);
      if (typeof startLine === 'number') {
        url.searchParams.set('startLine', startLine.toString());
      }
      if (typeof endLine === 'number') {
        url.searchParams.set('endLine', endLine.toString());
      }

      const requestOptions = buildApi.createRequestOptions(
        'application/json',
        apiVersion,
      );

      const response = await buildApi.rest.get<PipelineLogContent | null>(
        url.toString(),
        requestOptions,
      );

      if (response.statusCode === 404 || response.result === null) {
        throw new AzureDevOpsResourceNotFoundError(
          `Log ${logId} not found for run ${runId} in project ${projectId}`,
        );
      }

      throwIfAborted(ctx?.signal);
      await ctx?.reportProgress?.(
        2,
        2,
        `Retrieved pipeline log ${logId} for run ${runId}`,
      );
      return response.result;
    }

    throwIfAborted(ctx?.signal);
    await ctx?.reportProgress?.(
      1,
      2,
      `Downloading pipeline log ${logId} for run ${runId}`,
    );

    const lines = await buildApi.getBuildLogLines(
      projectId,
      runId,
      logId,
      startLine,
      endLine,
    );

    if (!lines) {
      throw new AzureDevOpsResourceNotFoundError(
        `Log ${logId} not found for run ${runId} in project ${projectId}`,
      );
    }

    throwIfAborted(ctx?.signal);
    await ctx?.reportProgress?.(
      2,
      2,
      `Retrieved pipeline log ${logId} for run ${runId}`,
    );
    return lines.join('\n');
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

    if (error instanceof Error) {
      const message = error.message.toLowerCase();
      if (
        message.includes('authentication') ||
        message.includes('unauthorized') ||
        message.includes('401')
      ) {
        throw new AzureDevOpsAuthenticationError(
          `Failed to authenticate: ${error.message}`,
        );
      }

      if (
        message.includes('not found') ||
        message.includes('does not exist') ||
        message.includes('404')
      ) {
        throw new AzureDevOpsResourceNotFoundError(
          `Pipeline log or project not found: ${error.message}`,
        );
      }
    }

    throw new AzureDevOpsError(
      `Failed to retrieve pipeline log: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
