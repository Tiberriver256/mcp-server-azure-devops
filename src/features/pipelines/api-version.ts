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

export type { ApiResourceLocationLike };
export { negotiateVersionFromLocation };

export const PIPELINES_AREA = 'pipelines';
export const PIPELINES_LOCATION_ID = '28e1305e-2afe-47bf-abaf-cbb0e6a91988';
export const PIPELINE_RUNS_LOCATION_ID = '7859261e-d2e9-4a68-b820-a5d84cc5bb3d';

export const BUILD_AREA = 'build';
export const BUILD_TIMELINE_LOCATION_ID =
  '8baac422-4c6e-4de5-8532-db96d92acffa';
export const BUILD_LOGS_LOCATION_ID = '35a80daf-7f30-45fc-86e8-6b813d9c90df';

export const PIPELINES_UNSUPPORTED_ERROR_MESSAGE =
  'Azure DevOps Pipelines YAML API is not available on this server (Azure DevOps Server 2019 / API version 5.0 does not support _apis/pipelines). It requires Azure DevOps Server 2020 (API version 6.0-preview.1) or later, or Azure DevOps Services. For classic builds on Server 2019, use Build-based tools such as pipeline_timeline, get_pipeline_log, or get_build_test_results.';

export interface VsoClientLike {
  beginGetLocation?: (
    area: string,
    locationId: string,
  ) => Promise<ApiResourceLocationLike | undefined>;
  restClient?: {
    options?: <T>(
      requestUrl: string,
    ) => Promise<{ statusCode: number; result: T | null }>;
  };
}

export interface ApiClientWithVsoClient {
  vsoClient?: VsoClientLike;
}

const areaLocationsCache = createBoundedAsyncCache<Map<
  string,
  ApiResourceLocationLike
> | null>();
const singleLocationCache = createBoundedAsyncCache<
  ApiResourceLocationLike | null | undefined
>();

async function getCachedAreaLocations(
  vsoClient: VsoClientLike,
  baseUrl: string,
  area: string,
): Promise<Map<string, ApiResourceLocationLike> | null> {
  const restClient = vsoClient.restClient;
  if (!restClient || typeof restClient.options !== 'function') {
    return null;
  }

  const cacheKey = buildAreaCacheKey(baseUrl, area);
  const optionsUrl = buildAreaOptionsUrl(baseUrl, area);
  return await areaLocationsCache.getOrLoad(cacheKey, async () => {
    try {
      const res = await restClient.options?.(optionsUrl);
      if (!res || res.statusCode !== 200) {
        return null;
      }
      return parseOptionsCatalog(res.result);
    } catch {
      return null;
    }
  });
}

async function getCachedSingleLocation(
  vsoClient: VsoClientLike,
  baseUrl: string,
  area: string,
  locationId: string,
): Promise<
  { ok: true; location: ApiResourceLocationLike | undefined } | { ok: false }
> {
  if (typeof vsoClient.beginGetLocation !== 'function') {
    return { ok: false };
  }

  const cacheKey = buildAreaCacheKey(baseUrl, area, locationId);
  const resolved = await singleLocationCache.getOrLoad(cacheKey, async () => {
    try {
      return await vsoClient.beginGetLocation?.(area, locationId);
    } catch {
      return null;
    }
  });
  return resolved === null ? { ok: false } : { ok: true, location: resolved };
}

export interface NegotiatePipelineApiVersionOptions {
  readonly apiClient: ApiClientWithVsoClient;
  readonly baseUrl: string;
  readonly area: string;
  readonly locationId: string;
  readonly resourceName: string;
  readonly fallbackApiVersion: string;
  readonly missingLocationErrorMessage?: string;
}

/**
 * Negotiate an endpoint-specific `api-version` via `VsoClient` `OPTIONS /_apis/{area}`.
 * - Caches area catalogs per `(baseUrl, area)` so `OPTIONS` runs once per area.
 * - Throws `AzureDevOpsValidationError` when `OPTIONS` succeeds and the endpoint is absent
 *   (e.g., `_apis/pipelines` on Azure DevOps Server 2019).
 * - Gracefully falls back to `fallbackApiVersion` when `vsoClient` is absent (unit-test mocks)
 *   or `OPTIONS` fails transiently.
 */
export async function negotiatePipelineApiVersion(
  options: NegotiatePipelineApiVersionOptions,
): Promise<string> {
  const {
    apiClient,
    baseUrl,
    area,
    locationId,
    resourceName,
    fallbackApiVersion,
    missingLocationErrorMessage,
  } = options;

  const vsoClient = apiClient.vsoClient;
  if (!vsoClient) {
    return fallbackApiVersion;
  }

  if (
    vsoClient.restClient &&
    typeof vsoClient.restClient.options === 'function'
  ) {
    const locations = await getCachedAreaLocations(vsoClient, baseUrl, area);
    const resolved = resolveVersionFromCatalog(
      locations,
      locationId,
      resourceName,
      fallbackApiVersion,
    );
    if (resolved.status === 'missing-location' && missingLocationErrorMessage) {
      throw new AzureDevOpsValidationError(missingLocationErrorMessage);
    }
    return resolved.apiVersion;
  }

  if (typeof vsoClient.beginGetLocation === 'function') {
    const lookup = await getCachedSingleLocation(
      vsoClient,
      baseUrl,
      area,
      locationId,
    );
    if (!lookup.ok) {
      return fallbackApiVersion;
    }
    if (!lookup.location) {
      if (missingLocationErrorMessage) {
        throw new AzureDevOpsValidationError(missingLocationErrorMessage);
      }
      return fallbackApiVersion;
    }
    return negotiateVersionFromLocation(lookup.location, fallbackApiVersion);
  }

  return fallbackApiVersion;
}

/**
 * Detect `VsoClient.getVersioningData` failures caused by `_apis/pipelines` being absent
 * on Azure DevOps Server 2019 (5.0).
 */
export function isUnsupportedPipelinesLocationError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const msg = error.message;
  return (
    /failed to find api location.*area:\s*pipelines/i.test(msg) ||
    msg.toLowerCase().includes(PIPELINES_LOCATION_ID) ||
    msg.toLowerCase().includes(PIPELINE_RUNS_LOCATION_ID)
  );
}

export function clearPipelineApiVersionCache(): void {
  areaLocationsCache.clear();
  singleLocationCache.clear();
}
