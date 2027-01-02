import type { ApiResourceLocationLike } from '../../shared/api-version.ts';
import { createFetchApiVersionNegotiator } from '../../shared/http/api-version-client.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';

export type WikiApiResourceLocation = ApiResourceLocationLike;

export const CORE_AREA = 'core';
export const CORE_PROJECTS_LOCATION_ID = '603fe2ac-9723-48b9-88ad-09305aa6c6e1';

export const WIKI_AREA = 'wiki';
export const WIKI_WIKIS_LOCATION_ID = '288d122c-dbd4-451d-aa5f-7dbbba070728';
export const WIKI_PAGES_LOCATION_ID = '25d3fbc7-fe3d-46cb-b5a5-0b6f79caf27b';
export const WIKI_PAGES_BATCH_LOCATION_ID =
  '32e4214e-09a0-4673-a10d-619091005a33';

export const WIKI_PAGES_BATCH_UNSUPPORTED_MESSAGE =
  'Listing wiki pages (wiki/pagesbatch) is not available on this server (Azure DevOps Server 2019 / API version 5.0 does not support _apis/wiki/.../pagesbatch). It requires Azure DevOps Server 2020 (API version 6.0-preview.1) or later, or Azure DevOps Services.';

const wikiNegotiator = createFetchApiVersionNegotiator();

export interface NegotiateWikiApiVersionOptions {
  readonly area: string;
  readonly locationId: string;
  readonly resourceName: string;
  readonly missingLocationErrorMessage?: string | undefined;
}

/**
 * Negotiate an endpoint-specific `api-version` via cached `OPTIONS {baseUrl}/_apis/{area}`.
 * - Resolves `5.0` / `6.0` / `7.0` / `7.1` for GA endpoints (`wikis`, `pages`, `projects`)
 *   and `6.0-preview.1` / `7.0` / `7.1` for `pagesbatch`.
 * - Throws `AzureDevOpsValidationError` when `OPTIONS` returns a valid catalog without
 *   the requested location and `missingLocationErrorMessage` is provided (e.g., `pagesbatch` on Server 2019).
 * - Gracefully falls back to `session.config.apiVersion` if `OPTIONS` is unavailable.
 */
export async function negotiateWikiApiVersion(
  session: ToolContext,
  baseUrl: string,
  options: NegotiateWikiApiVersionOptions,
): Promise<string> {
  return await wikiNegotiator.negotiate({
    auth: session,
    baseUrl,
    area: options.area,
    locationId: options.locationId,
    resourceName: options.resourceName,
    fallbackApiVersion: session.config.apiVersion,
    ...(options.missingLocationErrorMessage !== undefined
      ? { missingLocationErrorMessage: options.missingLocationErrorMessage }
      : {}),
  });
}

export function clearWikiApiVersionCache(): void {
  wikiNegotiator.clear();
}
