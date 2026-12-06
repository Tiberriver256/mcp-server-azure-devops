import {
  buildAreaCacheKey,
  buildAreaOptionsUrl,
  createBoundedAsyncCache,
  negotiateVersionFromLocation,
  parseOptionsCatalog,
  resolveVersionFromCatalog,
} from '../../shared/api-version.ts';
import type { ApiResourceLocationLike } from '../../shared/api-version.ts';
import { AzureDevOpsValidationError } from '../../shared/errors/index.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';

export type WikiApiResourceLocation = ApiResourceLocationLike;
export const negotiateWikiVersionFromLocation = negotiateVersionFromLocation;

export const CORE_AREA = 'core';
export const CORE_PROJECTS_LOCATION_ID = '603fe2ac-9723-48b9-88ad-09305aa6c6e1';

export const WIKI_AREA = 'wiki';
export const WIKI_WIKIS_LOCATION_ID = '288d122c-dbd4-451d-aa5f-7dbbba070728';
export const WIKI_PAGES_LOCATION_ID = '25d3fbc7-fe3d-46cb-b5a5-0b6f79caf27b';
export const WIKI_PAGES_BATCH_LOCATION_ID =
  '32e4214e-09a0-4673-a10d-619091005a33';

export const WIKI_PAGES_BATCH_UNSUPPORTED_MESSAGE =
  'Listing wiki pages (wiki/pagesbatch) is not available on this server (Azure DevOps Server 2019 / API version 5.0 does not support _apis/wiki/.../pagesbatch). It requires Azure DevOps Server 2020 (API version 6.0-preview.1) or later, or Azure DevOps Services.';

const OPTIONS_TIMEOUT_MS = 10_000;
const OPTIONS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB bounded OPTIONS catalog

const wikiAreaCache = createBoundedAsyncCache<Map<
  string,
  WikiApiResourceLocation
> | null>();

async function readBoundedJson(
  response: Response,
  maxBytes: number,
): Promise<unknown> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return null;
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
  }
  return await response.json();
}

async function fetchAreaLocations(
  session: ToolContext,
  baseUrl: string,
  area: string,
): Promise<Map<string, WikiApiResourceLocation> | null> {
  const cacheKey = buildAreaCacheKey(baseUrl, area);
  const optionsUrl = buildAreaOptionsUrl(baseUrl, area);

  return await wikiAreaCache.getOrLoad(cacheKey, async () => {
    try {
      const authHeader = await session.getAuthHeader();
      const response = await globalThis.fetch(optionsUrl, {
        method: 'OPTIONS',
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(OPTIONS_TIMEOUT_MS),
      });

      const contentType = (
        response.headers.get('content-type') ?? ''
      ).toLowerCase();
      if (response.status !== 200 || contentType.includes('text/html')) {
        await response.body?.cancel().catch(() => undefined);
        return null;
      }

      const payload: unknown = await readBoundedJson(
        response,
        OPTIONS_MAX_RESPONSE_BYTES,
      );
      return parseOptionsCatalog(payload);
    } catch {
      return null;
    }
  });
}

export interface NegotiateWikiApiVersionOptions {
  readonly area: string;
  readonly locationId: string;
  readonly resourceName: string;
  readonly missingLocationErrorMessage?: string;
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
  const fallback = session.config.apiVersion;
  const locations = await fetchAreaLocations(session, baseUrl, options.area);
  const resolved = resolveVersionFromCatalog(
    locations,
    options.locationId,
    options.resourceName,
    fallback,
  );
  if (
    resolved.status === 'missing-location' &&
    options.missingLocationErrorMessage
  ) {
    throw new AzureDevOpsValidationError(options.missingLocationErrorMessage);
  }
  return resolved.apiVersion;
}

export function clearWikiApiVersionCache(): void {
  wikiAreaCache.clear();
}
