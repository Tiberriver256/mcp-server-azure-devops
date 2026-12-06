import type { WebApi } from 'azure-devops-node-api';
import type { TimelineRecord } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import {
  TimelineRecordState,
  TaskResult,
} from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import {
  BUILD_AREA,
  BUILD_TIMELINE_LOCATION_ID,
  negotiatePipelineApiVersion,
} from '../api-version.ts';
import {
  resolvePipelineApiVersion,
  resolvePipelineProjectId,
} from '../helpers.ts';
import type { GetPipelineTimelineOptions, PipelineTimeline } from '../types.ts';

export async function getPipelineTimeline(
  connection: WebApi,
  options: GetPipelineTimelineOptions,
  ctx?: ToolContext,
): Promise<PipelineTimeline> {
  try {
    const buildApi = await connection.getBuildApi();
    const projectId = ctx
      ? ctx.resolveProjectId(options.projectId)
      : resolvePipelineProjectId(options.projectId);
    const baseUrl = connection.serverUrl.replace(/\/+$/, '');
    const apiVersion = await negotiatePipelineApiVersion({
      apiClient: buildApi,
      baseUrl,
      area: BUILD_AREA,
      locationId: BUILD_TIMELINE_LOCATION_ID,
      resourceName: 'timeline',
      fallbackApiVersion: resolvePipelineApiVersion(ctx?.config.apiVersion),
    });
    const { runId, timelineId, state, result } = options;

    const encodedProject = encodeURIComponent(projectId);
    const route = timelineId
      ? `${encodedProject}/_apis/build/builds/${runId}/timeline/${encodeURIComponent(timelineId)}`
      : `${encodedProject}/_apis/build/builds/${runId}/timeline`;
    const url = new URL(`${route}`, `${baseUrl}/`);
    url.searchParams.set('api-version', apiVersion);

    const requestOptions = buildApi.createRequestOptions(
      'application/json',
      apiVersion,
    );

    const response = await buildApi.rest.get<PipelineTimeline | null>(
      url.toString(),
      requestOptions,
    );

    if (response.statusCode === 404 || !response.result) {
      throw new AzureDevOpsResourceNotFoundError(
        `Timeline not found for run ${runId} in project ${projectId}`,
      );
    }

    const timeline = response.result as PipelineTimeline & {
      records?: TimelineRecord[];
    };
    const stateFilters = normalizeFilter(state);
    const resultFilters = normalizeFilter(result);

    if (Array.isArray(timeline.records) && (stateFilters || resultFilters)) {
      const filteredRecords = timeline.records.filter((record) => {
        const recordState = stateToString(record.state);
        const recordResult = resultToString(record.result);

        const stateMatch =
          !stateFilters || (recordState && stateFilters.has(recordState));
        const resultMatch =
          !resultFilters || (recordResult && resultFilters.has(recordResult));

        return stateMatch && resultMatch;
      });

      return {
        ...timeline,
        records: filteredRecords,
      };
    }

    return timeline;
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
          `Pipeline timeline or project not found: ${error.message}`,
        );
      }
    }

    throw new AzureDevOpsError(
      `Failed to retrieve pipeline timeline: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function normalizeFilter(value?: string | string[]): Set<string> | undefined {
  if (!value) {
    return undefined;
  }

  const values = Array.isArray(value) ? value : [value];
  const normalized = values
    .map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : ''))
    .filter((item) => item.length > 0);

  return normalized.length > 0 ? new Set(normalized) : undefined;
}

function stateToString(
  state?: TimelineRecordState | string,
): string | undefined {
  if (typeof state === 'number') {
    const stateName = TimelineRecordState[state];
    return typeof stateName === 'string' ? stateName.toLowerCase() : undefined;
  }

  if (typeof state === 'string' && state.length > 0) {
    return state.toLowerCase();
  }

  return undefined;
}

function resultToString(result?: TaskResult | string): string | undefined {
  if (typeof result === 'number') {
    const resultName = TaskResult[result];
    return typeof resultName === 'string'
      ? resultName.toLowerCase()
      : undefined;
  }

  if (typeof result === 'string' && result.length > 0) {
    return result.toLowerCase();
  }

  return undefined;
}
