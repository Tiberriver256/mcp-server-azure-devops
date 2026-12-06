import type { WebApi } from 'azure-devops-node-api';
import type { GitRef } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { TypeInfo } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { extractContinuationToken } from '../../../shared/http/http-client.ts';
import type { ListBranchesOptions, ListBranchesResponse } from '../types.ts';
import {
  buildListBranchesQuery,
  enrichBranchesWithStats,
  isLegacyRefsApiVersion,
  mapBranchRefs,
  normalizeBranchFilter,
  resolveRefsRequestUrl,
} from './branch-query.ts';

export { isLegacyRefsApiVersion, normalizeBranchFilter };

const GIT_AREA = 'git';
const GIT_REFS_LOCATION_ID = '2d874a60-a811-4f62-9c9f-963a6ea0a55b';
const GIT_REFS_API_VERSION = '7.2-preview.2';

interface GitRefsRestClientLike {
  vsoClient?: {
    getVersioningData: (
      apiVersion: string,
      area: string,
      locationId: string,
      routeValues?: Record<string, unknown>,
      queryParams?: Record<string, unknown>,
    ) => Promise<{ requestUrl: string; apiVersion: string }>;
  };
  createRequestOptions?: (
    contentType: string,
    apiVersion: string,
  ) => Record<string, unknown>;
  rest?: {
    get: <T>(
      url: string,
      options?: Record<string, unknown>,
    ) => Promise<{
      statusCode?: number;
      result: T;
      headers?: Record<string, unknown>;
    }>;
  };
  formatResponse?: (
    data: unknown,
    typeInfo: unknown,
    isCollection: boolean,
  ) => unknown;
}

function isGitRefsRestClient(value: unknown): value is GitRefsRestClientLike {
  return typeof value === 'object' && value !== null;
}

function isArrayOf<T>(value: unknown): value is T[] {
  return Array.isArray(value);
}

function extractStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  const err = error as {
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  if (typeof err.statusCode === 'number') {
    return err.statusCode;
  }
  if (typeof err.response?.status === 'number') {
    return err.response.status;
  }
  return undefined;
}

/**
 * List Git branches in an Azure DevOps repository with prefix/substring filters,
 * `includeMyBranches`, status checks, `$top`/`x-ms-continuationtoken` pagination,
 * Server 2019 RTM (`5.0`) graceful negotiation, and optional `stats/branches` enrichment.
 */
export async function listBranches(
  connection: WebApi,
  options: ListBranchesOptions,
): Promise<ListBranchesResponse> {
  try {
    const { repositoryId, wireFilter, queryParams } =
      buildListBranchesQuery(options);

    const gitApi = await connection.getGitApi();
    const restApi = isGitRefsRestClient(gitApi) ? gitApi : undefined;

    let refs: GitRef[];
    let continuationToken: string | undefined;

    if (
      restApi?.vsoClient?.getVersioningData &&
      restApi.rest?.get &&
      restApi.createRequestOptions
    ) {
      const verData = await restApi.vsoClient.getVersioningData(
        GIT_REFS_API_VERSION,
        GIT_AREA,
        GIT_REFS_LOCATION_ID,
        {
          project: options.projectId,
          repositoryId,
        },
        queryParams,
      );

      if (!verData.requestUrl || !verData.apiVersion) {
        throw new AzureDevOpsError(
          `Unable to resolve Git refs endpoint URL for repository '${repositoryId}'`,
        );
      }

      const requestUrl = resolveRefsRequestUrl(
        verData.requestUrl,
        verData.apiVersion,
      );

      const requestOptions = restApi.createRequestOptions(
        'application/json',
        verData.apiVersion,
      );

      const res = await restApi.rest.get<{ value?: GitRef[] } | GitRef[]>(
        requestUrl,
        requestOptions,
      );

      if (res.statusCode === 404) {
        throw new AzureDevOpsResourceNotFoundError(
          `Repository '${repositoryId}' not found in project '${options.projectId}'`,
        );
      }

      const formatted: unknown = restApi.formatResponse
        ? restApi.formatResponse(res.result, TypeInfo.GitRef, true)
        : Array.isArray(res.result)
          ? res.result
          : (res.result?.value ?? []);

      refs = isArrayOf<GitRef>(formatted) ? formatted : [];
      continuationToken = extractContinuationToken(res.headers);
    } else {
      refs =
        (await gitApi.getRefs(
          repositoryId,
          options.projectId,
          wireFilter,
          undefined,
          options.includeStatuses,
          options.includeMyBranches,
          options.latestStatusesOnly,
          undefined,
          options.filterContains,
        )) ?? [];
    }

    const initialBranches = mapBranchRefs(refs);
    const branches =
      options.includeStats === true && initialBranches.length > 0
        ? enrichBranchesWithStats(
            initialBranches,
            (await gitApi.getBranches(repositoryId, options.projectId)) ?? [],
          )
        : initialBranches;

    return {
      branches,
      count: branches.length,
      ...(continuationToken !== undefined ? { continuationToken } : {}),
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

    const statusCode = extractStatusCode(error);
    const message = error instanceof Error ? error.message : String(error);

    switch (statusCode) {
      case 400:
      case 409:
        throw new AzureDevOpsValidationError(
          `Failed to list branches for repository '${options.repositoryId}': ${message}`,
          { statusCode, message },
          { cause: error },
        );
      case 401:
        throw new AzureDevOpsAuthenticationError(
          `Authentication failed while listing branches for repository '${options.repositoryId}': ${message}`,
          { cause: error },
        );
      case 403:
        throw new AzureDevOpsPermissionError(
          `Permission denied while listing branches for repository '${options.repositoryId}': ${message}. Verify your PAT has Code Read permissions (vso.code).`,
          { cause: error },
        );
      case 404:
        throw new AzureDevOpsResourceNotFoundError(
          `Repository '${options.repositoryId}' or project '${options.projectId}' not found: ${message}`,
          { cause: error },
        );
      default:
        throw new AzureDevOpsError(
          `Failed to list branches for repository '${options.repositoryId}': ${message}`,
          { cause: error },
        );
    }
  }
}
