import type { WebApi } from 'azure-devops-node-api';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { COMMIT_SEARCH_API_VERSION } from '../api-version.ts';
import { executeSearch } from '../execute-search.ts';
import type { CommitSearchResponse, SearchCommitsOptions } from '../types.ts';
import { buildCommitSearchRequest } from './commit-search-core.ts';

export { buildCommitSearchRequest };

/**
 * Search Git commit messages across projects and repositories using the Azure
 * DevOps Commit Search REST API (`POST /_apis/search/commitSearchResults`).
 */
export async function searchCommits(
  connectionOrContext: WebApi | ToolContext,
  options: SearchCommitsOptions,
): Promise<CommitSearchResponse> {
  return await executeSearch({
    connectionOrContext,
    options,
    buildRequest: buildCommitSearchRequest,
    locationId: '',
    resourceName: 'commitSearchResults',
    context: 'searching commits',
    resolveFallbackApiVersion: (baseUrls, configuredApiVersion) =>
      baseUrls.type === 'services'
        ? COMMIT_SEARCH_API_VERSION
        : configuredApiVersion,
  });
}
