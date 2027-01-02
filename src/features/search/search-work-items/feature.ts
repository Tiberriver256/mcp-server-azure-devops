import type { WebApi } from 'azure-devops-node-api';
import type { AzureDevOpsBaseUrls } from '../../../shared/azure-devops-url.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { WORK_ITEM_SEARCH_LOCATION_ID } from '../api-version.ts';
import { executeSearch, resolveSearchProjectId } from '../execute-search.ts';
import type {
  SearchWorkItemsOptions,
  WorkItemSearchRequest,
  WorkItemSearchResponse,
} from '../types.ts';

export function buildWorkItemSearchRequest(params: {
  readonly baseUrls: AzureDevOpsBaseUrls;
  readonly apiVersion: string;
  readonly options: SearchWorkItemsOptions;
  readonly defaultProject?: string | undefined;
}): {
  readonly method: 'POST';
  readonly url: string;
  readonly query: { readonly 'api-version': string };
  readonly body: WorkItemSearchRequest;
} {
  const { baseUrls, apiVersion, options, defaultProject } = params;
  const effectiveProjectId = resolveSearchProjectId({
    baseUrls,
    projectId: options.projectId,
    defaultProject,
    searchLabel: 'work item',
  });

  const searchRequest: WorkItemSearchRequest = {
    searchText: options.searchText,
    ...(options.skip !== undefined ? { $skip: options.skip } : {}),
    ...(options.top !== undefined ? { $top: options.top } : {}),
    filters: {
      ...(effectiveProjectId
        ? { 'System.TeamProject': [effectiveProjectId] }
        : {}),
      ...(options.filters?.['System.TeamProject'] !== undefined
        ? { 'System.TeamProject': options.filters['System.TeamProject'] }
        : {}),
      ...(options.filters?.['System.WorkItemType'] !== undefined
        ? { 'System.WorkItemType': options.filters['System.WorkItemType'] }
        : {}),
      ...(options.filters?.['System.State'] !== undefined
        ? { 'System.State': options.filters['System.State'] }
        : {}),
      ...(options.filters?.['System.AssignedTo'] !== undefined
        ? { 'System.AssignedTo': options.filters['System.AssignedTo'] }
        : {}),
      ...(options.filters?.['System.AreaPath'] !== undefined
        ? { 'System.AreaPath': options.filters['System.AreaPath'] }
        : {}),
    },
    ...(options.includeFacets !== undefined
      ? { includeFacets: options.includeFacets }
      : {}),
    ...(options.orderBy !== undefined ? { $orderBy: options.orderBy } : {}),
  };

  const searchUrl = effectiveProjectId
    ? `${baseUrls.searchBaseUrl}/${encodeURIComponent(effectiveProjectId)}/_apis/search/workitemsearchresults`
    : `${baseUrls.searchBaseUrl}/_apis/search/workitemsearchresults`;

  return {
    method: 'POST',
    url: searchUrl,
    query: { 'api-version': apiVersion },
    body: searchRequest,
  };
}

/**
 * Search for work items in Azure DevOps projects.
 */
export async function searchWorkItems(
  connectionOrContext: WebApi | ToolContext,
  options: SearchWorkItemsOptions,
): Promise<WorkItemSearchResponse> {
  return await executeSearch({
    connectionOrContext,
    options,
    buildRequest: buildWorkItemSearchRequest,
    locationId: WORK_ITEM_SEARCH_LOCATION_ID,
    resourceName: 'workItemSearchResults',
    context: 'searching work items',
  });
}
