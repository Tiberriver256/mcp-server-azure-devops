import type { WebApi } from 'azure-devops-node-api';
import { GitVersionType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  compareApiVersions,
  parseApiVersion,
} from '../../../shared/api-version.ts';
import { AzureDevOpsValidationError } from '../../../shared/errors/index.ts';
import { resolveAzureDevOpsBaseUrls } from '../../../shared/azure-devops-url.ts';
import { logError } from '../../../shared/logging.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import { readHttpStreamToString } from '../../../shared/utils/stream.ts';
import {
  createSessionFromEnv,
  throwIfAborted,
} from '../../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import {
  CODE_SEARCH_LOCATION_ID,
  negotiateSearchApiVersion,
} from '../api-version.ts';
import type {
  CodeSearchRequest,
  CodeSearchResponse,
  CodeSearchResult,
  SearchCodeOptions,
} from '../types.ts';

const MAX_ENRICHED_FILE_BYTES = 1024 * 1024; // 1 MiB per file when enriching code search

function isDestroyableStream(value: unknown): value is { destroy: () => void } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'destroy' in value &&
    typeof value.destroy === 'function'
  );
}

function discardReadableStream(stream: NodeJS.ReadableStream): void {
  if (isDestroyableStream(stream)) {
    stream.destroy();
    return;
  }
  if (typeof stream.resume === 'function') {
    stream.resume();
  }
}

export function buildCodeSearchRequest(params: {
  readonly searchBaseUrl: string;
  readonly projectId: string;
  readonly apiVersion: string;
  readonly options: SearchCodeOptions;
}): {
  readonly method: 'POST';
  readonly url: string;
  readonly query: { readonly 'api-version': string };
  readonly body: CodeSearchRequest;
} {
  const { searchBaseUrl, projectId, apiVersion, options } = params;
  const top = options.includeContent
    ? Math.min(options.top || 10, 10)
    : options.top;
  const parsedVersion = parseApiVersion(apiVersion);
  const supportsIncludeSnippet =
    parsedVersion === null ||
    compareApiVersions(parsedVersion, { major: 6, minor: 0 }) >= 0;

  const body: CodeSearchRequest = {
    searchText: options.searchText,
    ...(options.skip !== undefined ? { $skip: options.skip } : {}),
    ...(top !== undefined ? { $top: top } : {}),
    filters: {
      Project: [projectId],
      ...(options.filters?.Repository !== undefined
        ? { Repository: options.filters.Repository }
        : {}),
      ...(options.filters?.Path !== undefined
        ? { Path: options.filters.Path }
        : {}),
      ...(options.filters?.Branch !== undefined
        ? { Branch: options.filters.Branch }
        : {}),
      ...(options.filters?.CodeElement !== undefined
        ? { CodeElement: options.filters.CodeElement }
        : {}),
    },
    includeFacets: true,
    ...(supportsIncludeSnippet && options.includeSnippet !== undefined
      ? { includeSnippet: options.includeSnippet }
      : {}),
  };

  return {
    method: 'POST',
    url: `${searchBaseUrl}/${encodeURIComponent(projectId)}/_apis/search/codesearchresults`,
    query: { 'api-version': apiVersion },
    body,
  };
}

function isToolContext(value: WebApi | ToolContext): value is ToolContext {
  return 'requestAzureDevOps' in value;
}

/**
 * Search for code in Azure DevOps repositories.
 */
export async function searchCode(
  connectionOrContext: WebApi | ToolContext,
  options: SearchCodeOptions,
): Promise<CodeSearchResponse>;
export async function searchCode(
  connection: WebApi,
  options: SearchCodeOptions,
  ctx?: ToolContext,
): Promise<CodeSearchResponse>;
export async function searchCode(
  connectionOrContext: WebApi | ToolContext,
  options: SearchCodeOptions,
  ctx?: ToolContext,
): Promise<CodeSearchResponse> {
  const isContext = isToolContext(connectionOrContext);
  const serverUrl = isContext
    ? connectionOrContext.config.organizationUrl
    : connectionOrContext.serverUrl;
  const session = isContext
    ? connectionOrContext
    : (ctx ?? createSessionFromEnv({ organizationUrl: serverUrl }));

  const projectId = session.resolveOptionalProjectId(options.projectId);
  if (!projectId) {
    throw new AzureDevOpsValidationError(
      'Project ID is required. Either provide a projectId or set the AZURE_DEVOPS_DEFAULT_PROJECT environment variable.',
    );
  }

  const baseUrls = resolveAzureDevOpsBaseUrls(serverUrl, {
    organizationId: options.organizationId,
    projectId,
  });

  const apiVersion = await negotiateSearchApiVersion(
    session,
    baseUrls.searchBaseUrl,
    CODE_SEARCH_LOCATION_ID,
    'codeSearchResults',
  );

  const req = buildCodeSearchRequest({
    searchBaseUrl: baseUrls.searchBaseUrl,
    projectId,
    apiVersion,
    options,
  });
  const searchResponse = await session.requestAzureDevOps<CodeSearchResponse>({
    ...req,
    context: 'searching code',
  });

  const results = searchResponse.data;
  const resultItems = Array.isArray(results?.results) ? results.results : [];

  if (options.includeContent === true && resultItems.length > 0) {
    throwIfAborted(session.signal);
    const connection = isContext
      ? await connectionOrContext.getWebApi(options.organizationId)
      : connectionOrContext;
    await enrichResultsWithContent(connection, resultItems, session.signal);
  }

  return results;
}

async function enrichResultsWithContent(
  connection: WebApi,
  results: CodeSearchResult[],
  signal?: AbortSignal,
): Promise<void> {
  try {
    throwIfAborted(signal);
    const gitApi = await connection.getGitApi();

    await mapWithConcurrency(results, 5, async (result) => {
      throwIfAborted(signal);
      try {
        const commitId = Array.isArray(result.versions)
          ? result.versions[0]?.changeId
          : undefined;
        const contentStream = await gitApi.getItemContent(
          result.repository.id,
          result.path,
          result.project.name,
          undefined,
          undefined,
          undefined,
          undefined,
          false,
          commitId
            ? {
                version: commitId,
                versionType: GitVersionType.Commit,
              }
            : undefined,
          true,
        );
        if (signal?.aborted) {
          if (contentStream) {
            discardReadableStream(contentStream);
          }
          throwIfAborted(signal);
        }

        if (contentStream) {
          result.content = await readHttpStreamToString(
            contentStream,
            MAX_ENRICHED_FILE_BYTES,
          );
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        logError(
          `Failed to fetch content for ${result.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
    throwIfAborted(signal);
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    logError(
      `Failed to enrich results with content: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
