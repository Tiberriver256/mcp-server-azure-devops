import type { WebApi } from 'azure-devops-node-api';
import type {
  GitBranchStats,
  GitRef,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { TypeInfo } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
  extractErrorStatusCode,
} from '../../../shared/errors/index.ts';
import { getVersionedVsoCollection } from '../../../shared/http/vso-rest-client.ts';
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

    type SettledStats =
      | { readonly ok: true; readonly stats: GitBranchStats[] }
      | { readonly ok: false; readonly error: unknown };

    // Speculatively start branch stats alongside the refs query when includeStats is true
    // so non-empty repositories save one serial network round trip, while pre-attaching a
    // settlement handler prevents unhandled rejections if refs are empty or fail.
    const statsPromise: Promise<SettledStats> | undefined =
      options.includeStats === true
        ? Promise.resolve()
            .then(() => gitApi.getBranches(repositoryId, options.projectId))
            .then(
              (stats): SettledStats => ({ ok: true, stats: stats ?? [] }),
              (error: unknown): SettledStats => ({ ok: false, error }),
            )
        : undefined;

    const restResult = await getVersionedVsoCollection<GitRef>({
      client: gitApi,
      apiVersion: GIT_REFS_API_VERSION,
      area: GIT_AREA,
      locationId: GIT_REFS_LOCATION_ID,
      routeValues: {
        project: options.projectId,
        repositoryId,
      },
      queryParams,
      typeInfo: TypeInfo.GitRef,
      transformUrl: resolveRefsRequestUrl,
      onMissingVersioningData: () =>
        new AzureDevOpsError(
          `Unable to resolve Git refs endpoint URL for repository '${repositoryId}'`,
        ),
      onNotFound: () =>
        new AzureDevOpsResourceNotFoundError(
          `Repository '${repositoryId}' not found in project '${options.projectId}'`,
        ),
    });

    let refs: GitRef[];
    let continuationToken: string | undefined;

    if (restResult.handled) {
      refs = restResult.items;
      continuationToken = restResult.continuationToken;
    } else {
      const rawRefs = await gitApi.getRefs(
        repositoryId,
        options.projectId,
        wireFilter,
        undefined,
        options.includeStatuses,
        options.includeMyBranches,
        options.latestStatusesOnly,
        undefined,
        options.filterContains,
      );
      if (!rawRefs) {
        throw new AzureDevOpsResourceNotFoundError(
          `Repository '${repositoryId}' not found in project '${options.projectId}'`,
        );
      }
      refs = rawRefs;
    }

    const initialBranches = mapBranchRefs(refs);
    let branches = initialBranches;
    if (statsPromise && initialBranches.length > 0) {
      const settledStats = await statsPromise;
      if (!settledStats.ok) {
        throw settledStats.error;
      }
      branches = enrichBranchesWithStats(initialBranches, settledStats.stats);
    }

    return {
      branches,
      count: branches.length,
      ...(continuationToken !== undefined ? { continuationToken } : {}),
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

    const statusCode = extractErrorStatusCode(error);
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
