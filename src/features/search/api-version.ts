import type { ApiResourceLocationLike } from '../../shared/api-version.ts';
import { createFetchApiVersionNegotiator } from '../../shared/http/api-version-client.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';

export type SearchApiResourceLocation = ApiResourceLocationLike;

export const SEARCH_AREA = 'search';
export const CODE_SEARCH_LOCATION_ID = 'e7f29993-5b82-4fca-9386-f5cfe683d524';
export const WIKI_SEARCH_LOCATION_ID = 'e90e7664-7049-4100-9a86-66b161d81080';
export const WORK_ITEM_SEARCH_LOCATION_ID =
  '73b2c9e2-ff9e-4447-8cda-5f5b21ff7cae';
export const COMMIT_SEARCH_API_VERSION = '7.2-preview.1';

const searchNegotiator = createFetchApiVersionNegotiator();

/**
 * Negotiate the `api-version` for an Azure DevOps Search endpoint via cached
 * `OPTIONS {searchBaseUrl}/_apis/search`.
 * Resolves `5.0-preview.1` on Server 2019, `6.0-preview.1` on Server 2020,
 * `7.0` on Server 2022, and `7.1` on Services, falling back to `fallbackApiVersion`
 * or `session.config.apiVersion` if `OPTIONS` is unavailable.
 */
export async function negotiateSearchApiVersion(
  session: ToolContext,
  searchBaseUrl: string,
  locationId: string,
  resourceName: string,
  fallbackApiVersion?: string,
): Promise<string> {
  return await searchNegotiator.negotiate({
    auth: session,
    baseUrl: searchBaseUrl,
    area: SEARCH_AREA,
    locationId,
    resourceName,
    fallbackApiVersion: fallbackApiVersion ?? session.config.apiVersion,
  });
}

export function clearSearchApiVersionCache(): void {
  searchNegotiator.clear();
}
