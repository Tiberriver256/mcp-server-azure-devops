import type { WebApi } from 'azure-devops-node-api';
import type { AzureDevOpsBaseUrls } from '../../../shared/azure-devops-url.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { WIKI_SEARCH_LOCATION_ID } from '../api-version.ts';
import { executeSearch, resolveSearchProjectId } from '../execute-search.ts';
import type {
  SearchWikiOptions,
  WikiSearchRequest,
  WikiSearchResponse,
} from '../types.ts';

export function buildWikiSearchRequest(params: {
  readonly baseUrls: AzureDevOpsBaseUrls;
  readonly apiVersion: string;
  readonly options: SearchWikiOptions;
  readonly defaultProject?: string | undefined;
}): {
  readonly method: 'POST';
  readonly url: string;
  readonly query: { readonly 'api-version': string };
  readonly body: WikiSearchRequest;
} {
  const { baseUrls, apiVersion, options, defaultProject } = params;
  const effectiveProjectId = resolveSearchProjectId({
    baseUrls,
    projectId: options.projectId,
    defaultProject,
    searchLabel: 'wiki',
  });

  const searchRequest: WikiSearchRequest = {
    searchText: options.searchText,
    ...(options.skip !== undefined ? { $skip: options.skip } : {}),
    ...(options.top !== undefined ? { $top: options.top } : {}),
    filters: effectiveProjectId ? { Project: [effectiveProjectId] } : {},
    ...(options.includeFacets !== undefined
      ? { includeFacets: options.includeFacets }
      : {}),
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
  return await executeSearch({
    connectionOrContext,
    options,
    buildRequest: buildWikiSearchRequest,
    locationId: WIKI_SEARCH_LOCATION_ID,
    resourceName: 'wikiSearchResults',
    context: 'searching wiki',
  });
}
