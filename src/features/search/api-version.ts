import {
  buildAreaCacheKey,
  buildAreaOptionsUrl,
  createBoundedAsyncCache,
  negotiateVersionFromLocation,
  parseOptionsCatalog,
  resolveVersionFromCatalog,
} from '../../shared/api-version.ts';
import type { ApiResourceLocationLike } from '../../shared/api-version.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';

export type SearchApiResourceLocation = ApiResourceLocationLike;
export const negotiateSearchVersionFromLocation = negotiateVersionFromLocation;

export const SEARCH_AREA = 'search';
export const CODE_SEARCH_LOCATION_ID = 'e7f29993-5b82-4fca-9386-f5cfe683d524';
export const WIKI_SEARCH_LOCATION_ID = 'e90e7664-7049-4100-9a86-66b161d81080';
export const WORK_ITEM_SEARCH_LOCATION_ID =
  '73b2c9e2-ff9e-4447-8cda-5f5b21ff7cae';

const OPTIONS_TIMEOUT_MS = 10_000;
const OPTIONS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB bounded OPTIONS catalog

const searchAreaCache = createBoundedAsyncCache<Map<
  string,
  SearchApiResourceLocation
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

async function fetchSearchAreaLocations(
  session: ToolContext,
  searchBaseUrl: string,
): Promise<Map<string, SearchApiResourceLocation> | null> {
  const cacheKey = buildAreaCacheKey(searchBaseUrl, SEARCH_AREA);
  const optionsUrl = buildAreaOptionsUrl(searchBaseUrl, SEARCH_AREA);

  return await searchAreaCache.getOrLoad(cacheKey, async () => {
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

/**
 * Negotiate the `api-version` for an Azure DevOps Search endpoint via cached
 * `OPTIONS {searchBaseUrl}/_apis/search`.
 * Resolves `5.0-preview.1` on Server 2019, `6.0-preview.1` on Server 2020,
 * `7.0` on Server 2022, and `7.1` on Services, falling back to `session.config.apiVersion`
 * if `OPTIONS` is unavailable.
 */
export async function negotiateSearchApiVersion(
  session: ToolContext,
  searchBaseUrl: string,
  locationId: string,
  resourceName: string,
): Promise<string> {
  const fallback = session.config.apiVersion;
  const locations = await fetchSearchAreaLocations(session, searchBaseUrl);
  return resolveVersionFromCatalog(
    locations,
    locationId,
    resourceName,
    fallback,
  ).apiVersion;
}

export function clearSearchApiVersionCache(): void {
  searchAreaCache.clear();
}
