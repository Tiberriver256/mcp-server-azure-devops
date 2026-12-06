import type { WebApi } from 'azure-devops-node-api';
import { AzureDevOpsValidationError } from '../../../shared/errors/index.ts';
import type { AzureDevOpsBaseUrls } from '../../../shared/azure-devops-url.ts';
import { resolveAzureDevOpsBaseUrls } from '../../../shared/azure-devops-url.ts';
import { createSessionFromEnv } from '../../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import {
  WIKI_SEARCH_LOCATION_ID,
  negotiateSearchApiVersion,
} from '../api-version.ts';
import type {
  SearchWikiOptions,
  WikiSearchRequest,
  WikiSearchResponse,
} from '../types.ts';

export function buildWikiSearchRequest(params: {
  readonly baseUrls: AzureDevOpsBaseUrls;
  readonly apiVersion: string;
  readonly options: SearchWikiOptions;
  readonly defaultProject?: string;
}): {
  readonly method: 'POST';
  readonly url: string;
  readonly query: { readonly 'api-version': string };
  readonly body: WikiSearchRequest;
} {
  const { baseUrls, apiVersion, options, defaultProject } = params;
  const explicitProjectId = options.projectId?.trim() || undefined;
  const effectiveProjectId =
    explicitProjectId ??
    (baseUrls.type === 'server'
      ? (defaultProject ?? baseUrls.projectFromUrl)
      : undefined);

  if (baseUrls.type === 'server' && !effectiveProjectId) {
    throw new AzureDevOpsValidationError(
      'Project ID is required for Azure DevOps Server wiki search',
    );
  }

  const searchRequest: WikiSearchRequest = {
    searchText: options.searchText,
    $skip: options.skip,
    $top: options.top,
    filters: effectiveProjectId ? { Project: [effectiveProjectId] } : {},
    includeFacets: options.includeFacets,
  };

  if (options.filters?.Project && options.filters.Project.length > 0) {
    searchRequest.filters = {
      ...searchRequest.filters,
      Project: [
        ...(searchRequest.filters?.Project ?? []),
        ...options.filters.Project,
      ],
    };
  }

  const searchUrl = effectiveProjectId
    ? `${baseUrls.searchBaseUrl}/${encodeURIComponent(effectiveProjectId)}/_apis/search/wikisearchresults`
    : `${baseUrls.searchBaseUrl}/_apis/search/wikisearchresults`;

  return {
    method: 'POST',
    url: searchUrl,
    query: { 'api-version': apiVersion },
    body: searchRequest,
  };
}

/**
 * Search for wiki pages in Azure DevOps projects.
 */
export async function searchWiki(
  connectionOrContext: WebApi | ToolContext,
  options: SearchWikiOptions,
): Promise<WikiSearchResponse> {
  const isContext = 'requestAzureDevOps' in connectionOrContext;
  const serverUrl = isContext
    ? connectionOrContext.config.organizationUrl
    : connectionOrContext.serverUrl;
  const session = isContext
    ? connectionOrContext
    : createSessionFromEnv({ organizationUrl: serverUrl });

  const explicitProjectId = options.projectId?.trim() || undefined;
  const baseUrls = resolveAzureDevOpsBaseUrls(serverUrl, {
    organizationId: options.organizationId,
    projectId: explicitProjectId ?? session.config.defaultProject,
  });

  // Validate server projectId requirement before issuing an OPTIONS negotiation call.
  buildWikiSearchRequest({
    baseUrls,
    apiVersion: session.config.apiVersion,
    options,
    defaultProject: session.config.defaultProject,
  });

  const apiVersion = await negotiateSearchApiVersion(
    session,
    baseUrls.searchBaseUrl,
    WIKI_SEARCH_LOCATION_ID,
    'wikiSearchResults',
  );

  const req = buildWikiSearchRequest({
    baseUrls,
    apiVersion,
    options,
    defaultProject: session.config.defaultProject,
  });

  const response = await session.requestAzureDevOps<WikiSearchResponse>({
    ...req,
    context: 'searching wiki',
  });

  return response.data;
}
