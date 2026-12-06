import type { WebApi } from 'azure-devops-node-api';
import {
  RunResult,
  RunState,
  TypeInfo,
} from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { extractContinuationToken as extractHeaderContinuationToken } from '../../../shared/http/http-client.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import {
  PIPELINES_AREA,
  PIPELINES_UNSUPPORTED_ERROR_MESSAGE,
  PIPELINE_RUNS_LOCATION_ID,
  negotiatePipelineApiVersion,
} from '../api-version.ts';
import {
  normalizeBranch,
  resolvePipelineApiVersion,
  resolvePipelineProjectId,
} from '../helpers.ts';
import type {
  ListPipelineRunsOptions,
  ListPipelineRunsResult,
  Run,
} from '../types.ts';

export { normalizeBranch };

function isRunArray(value: unknown): value is Run[] {
  return Array.isArray(value);
}

function extractContinuationToken(
  headers: unknown,
  result: unknown,
): string | undefined {
  const headerToken = extractHeaderContinuationToken(headers);
  if (headerToken) {
    return headerToken;
  }

  if (result && typeof result === 'object') {
    const continuationToken = (result as { continuationToken?: unknown })
      .continuationToken;
    if (typeof continuationToken === 'string' && continuationToken.length > 0) {
      return continuationToken;
    }
  }

  return undefined;
}

function normalizeRunState(value: unknown): string | undefined {
  if (typeof value === 'number') {
    const name = RunState[value];
    if (typeof name === 'string') {
      return name.toLowerCase();
    }
    return undefined;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const lower = value.trim().toLowerCase();
    return lower === 'cancelling' ? 'canceling' : lower;
  }
  return undefined;
}

function normalizeRunResult(value: unknown): string | undefined {
  if (typeof value === 'number') {
    const name = RunResult[value];
    if (typeof name === 'string') {
      return name.toLowerCase();
    }
    return undefined;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim().toLowerCase();
  }
  return undefined;
}

function getRunBranch(run: Run): string | undefined {
  const selfRepo = run.resources?.repositories?.self;
  const refName =
    selfRepo && typeof selfRepo.refName === 'string'
      ? selfRepo.refName.trim()
      : undefined;
  return refName && refName.length > 0 ? refName : undefined;
}

function isDateLike(value: unknown): value is { getTime: () => number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getTime' in value &&
    typeof value.getTime === 'function'
  );
}

function getRunCreatedMs(run: Run): number | undefined {
  const raw: unknown = run.createdDate;
  if (isDateLike(raw)) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : undefined;
  }
  if (typeof raw === 'string' && raw.length > 0) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

export async function listPipelineRuns(
  connection: WebApi,
  options: ListPipelineRunsOptions,
  ctx?: ToolContext,
): Promise<ListPipelineRunsResult> {
  try {
    const pipelinesApi = await connection.getPipelinesApi();
    const projectId = ctx
      ? ctx.resolveProjectId(options.projectId)
      : resolvePipelineProjectId(options.projectId);
    const baseUrl = connection.serverUrl.replace(/\/+$/, '');
    const apiVersion = await negotiatePipelineApiVersion({
      apiClient: pipelinesApi,
      baseUrl,
      area: PIPELINES_AREA,
      locationId: PIPELINE_RUNS_LOCATION_ID,
      resourceName: 'runs',
      fallbackApiVersion: resolvePipelineApiVersion(ctx?.config.apiVersion),
      missingLocationErrorMessage: PIPELINES_UNSUPPORTED_ERROR_MESSAGE,
    });
    const pipelineId = options.pipelineId;

    // Azure DevOps Pipelines `Runs_List` (GET /{project}/_apis/pipelines/{pipelineId}/runs)
    // only defines `api-version` in the OpenAPI contract; filtering, sorting, and `top`
    // slicing are applied client-side so callers receive deterministic results.
    const route = `${encodeURIComponent(projectId)}/_apis/pipelines/${pipelineId}/runs`;
    const url = new URL(`${route}`, `${baseUrl}/`);
    url.searchParams.set('api-version', apiVersion);

    const top = Math.min(Math.max(options.top ?? 50, 1), 100);
    const branch = normalizeBranch(options.branch);
    const expectedState = normalizeRunState(options.state);
    const expectedResult = normalizeRunResult(options.result);
    const createdFromMs = options.createdFrom
      ? Date.parse(options.createdFrom)
      : undefined;
    const createdToMs = options.createdTo
      ? Date.parse(options.createdTo)
      : undefined;
    const orderBy = options.orderBy ?? 'createdDate desc';

    const requestOptions = pipelinesApi.createRequestOptions(
      'application/json',
      apiVersion,
    );

    const response = await pipelinesApi.rest.get<{
      value?: Run[];
      continuationToken?: string;
    }>(url.toString(), requestOptions);

    if (response.statusCode === 404 || !response.result) {
      throw new AzureDevOpsResourceNotFoundError(
        `Pipeline ${pipelineId} or project ${projectId} not found`,
      );
    }

    const formatted: unknown = pipelinesApi.formatResponse(
      response.result,
      TypeInfo.Run,
      true,
    );
    const rawRuns: Run[] = isRunArray(formatted) ? formatted : [];

    const filtered = rawRuns.filter((run) => {
      if (branch) {
        const runBranch = getRunBranch(run);
        if (!runBranch || runBranch.toLowerCase() !== branch.toLowerCase()) {
          return false;
        }
      }
      if (expectedState) {
        const runState = normalizeRunState(run.state);
        if (runState !== expectedState) {
          return false;
        }
      }
      if (expectedResult) {
        const runResult = normalizeRunResult(run.result);
        if (runResult !== expectedResult) {
          return false;
        }
      }
      if (createdFromMs !== undefined && Number.isFinite(createdFromMs)) {
        const ms = getRunCreatedMs(run);
        if (ms === undefined || ms < createdFromMs) {
          return false;
        }
      }
      if (createdToMs !== undefined && Number.isFinite(createdToMs)) {
        const ms = getRunCreatedMs(run);
        if (ms === undefined || ms > createdToMs) {
          return false;
        }
      }
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      const aMs = getRunCreatedMs(a) ?? 0;
      const bMs = getRunCreatedMs(b) ?? 0;
      if (aMs !== bMs) {
        return orderBy === 'createdDate asc' ? aMs - bMs : bMs - aMs;
      }
      const aId = a.id ?? 0;
      const bId = b.id ?? 0;
      return orderBy === 'createdDate asc' ? aId - bId : bId - aId;
    });

    const runs = sorted.slice(0, top);

    const continuationToken = extractContinuationToken(
      response.headers,
      response.result,
    );

    return continuationToken ? { runs, continuationToken } : { runs };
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
          `Pipeline or project not found: ${error.message}`,
        );
      }
    }

    throw new AzureDevOpsError(
      `Failed to list pipeline runs: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
