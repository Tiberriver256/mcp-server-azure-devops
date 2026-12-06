import {
  buildAreaCacheKey,
  buildAreaOptionsUrl,
  createBoundedAsyncCache,
  negotiateVersionFromLocation,
  parseOptionsCatalog,
  resolveVersionFromCatalog,
} from '../api-version.ts';
import type {
  ApiResourceLocationLike,
  FindLocationInCatalogOptions,
  ParseOptionsCatalogOptions,
} from '../api-version.ts';
import {
  AzureDevOpsRateLimitError,
  AzureDevOpsValidationError,
} from '../errors/index.ts';
import {
  readBoundedResponseBuffer,
  sanitizeUrlForError,
} from './http-client.ts';
import type { HttpRequestOptions, HttpResponse } from './http-client.ts';

const DEFAULT_OPTIONS_TIMEOUT_MS = 10_000;
const DEFAULT_OPTIONS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB bounded OPTIONS catalog

export type ResolveVersionFromCatalogOptions = FindLocationInCatalogOptions;

interface AreaVersionLookupRequest {
  readonly baseUrl: string;
  readonly area: string;
  readonly locationId: string;
  readonly resourceName: string;
  readonly fallbackApiVersion: string;
  readonly missingLocationErrorMessage?: string;
}

export interface AuthHeaderProvider {
  readonly getAuthHeader: () => Promise<string>;
}

export interface FetchAreaVersionRequest extends AreaVersionLookupRequest {
  readonly auth: AuthHeaderProvider;
}

export interface FetchApiVersionNegotiator {
  readonly negotiate: (request: FetchAreaVersionRequest) => Promise<string>;
  readonly clear: () => void;
}

export interface FetchApiVersionNegotiatorOptions {
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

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

export interface VsoAreaVersionRequest extends AreaVersionLookupRequest {
  readonly apiClient: ApiClientWithVsoClient;
}

export interface VsoApiVersionNegotiator {
  readonly negotiate: (request: VsoAreaVersionRequest) => Promise<string>;
  readonly clear: () => void;
}

export interface AzureDevOpsRequestContext {
  requestAzureDevOps<T = unknown>(
    options: HttpRequestOptions & { context: string },
  ): Promise<HttpResponse<T>>;
}

export interface ContextAreaVersionRequest extends AreaVersionLookupRequest {
  readonly ctx: AzureDevOpsRequestContext;
  readonly signal?: AbortSignal;
  readonly context?: string;
}

export interface ContextApiVersionNegotiatorOptions {
  readonly propagateRateLimitError?: boolean;
  readonly catalogOptions?: ParseOptionsCatalogOptions;
  readonly lookupOptions?: ResolveVersionFromCatalogOptions;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

export interface ContextApiVersionNegotiator {
  readonly negotiate: (request: ContextAreaVersionRequest) => Promise<string>;
  readonly clear: () => void;
}

function createCatalogResolver(
  lookupOptions?: ResolveVersionFromCatalogOptions,
) {
  const areaCache = createBoundedAsyncCache<Map<
    string,
    ApiResourceLocationLike
  > | null>();

  return {
    async negotiate(
      request: AreaVersionLookupRequest,
      loadCatalog: (
        optionsUrl: string,
      ) => Promise<Map<string, ApiResourceLocationLike> | null>,
    ): Promise<string> {
      const cacheKey = buildAreaCacheKey(request.baseUrl, request.area);
      const optionsUrl = buildAreaOptionsUrl(request.baseUrl, request.area);
      const locations = await areaCache.getOrLoad(cacheKey, () =>
        loadCatalog(optionsUrl),
      );
      const resolved = resolveVersionFromCatalog(
        locations,
        request.locationId,
        request.resourceName,
        request.fallbackApiVersion,
        lookupOptions,
      );
      if (
        resolved.status === 'missing-location' &&
        request.missingLocationErrorMessage
      ) {
        throw new AzureDevOpsValidationError(
          request.missingLocationErrorMessage,
        );
      }
      return resolved.apiVersion;
    },
    clear(): void {
      areaCache.clear();
    },
  };
}

/**
 * Create a cached HTTP `OPTIONS /_apis/{area}` API version negotiator backed by
 * `globalThis.fetch` and the shared pure negotiation core in `src/shared/api-version.ts`.
 */
export function createFetchApiVersionNegotiator(
  config: FetchApiVersionNegotiatorOptions = {},
): FetchApiVersionNegotiator {
  const timeoutMs = config.timeoutMs ?? DEFAULT_OPTIONS_TIMEOUT_MS;
  const maxResponseBytes =
    config.maxResponseBytes ?? DEFAULT_OPTIONS_MAX_RESPONSE_BYTES;
  const catalog = createCatalogResolver();

  return {
    async negotiate(request: FetchAreaVersionRequest): Promise<string> {
      return await catalog.negotiate(request, async (optionsUrl) => {
        try {
          const authHeader = await request.auth.getAuthHeader();
          const response = await globalThis.fetch(optionsUrl, {
            method: 'OPTIONS',
            headers: {
              Authorization: authHeader,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(timeoutMs),
          });

          const contentType = (
            response.headers.get('content-type') ?? ''
          ).toLowerCase();
          if (response.status !== 200 || contentType.includes('text/html')) {
            await response.body?.cancel().catch(() => undefined);
            return null;
          }

          const buffer = await readBoundedResponseBuffer(
            response,
            maxResponseBytes,
            sanitizeUrlForError(optionsUrl),
          );
          const payload: unknown = JSON.parse(buffer.toString('utf8'));
          return parseOptionsCatalog(payload);
        } catch {
          return null;
        }
      });
    },
    clear(): void {
      catalog.clear();
    },
  };
}

/**
 * Create a cached `OPTIONS /_apis/{area}` API version negotiator backed by
 * `ctx.requestAzureDevOps(...)` and the shared pure negotiation core.
 */
export function createContextApiVersionNegotiator(
  config: ContextApiVersionNegotiatorOptions = {},
): ContextApiVersionNegotiator {
  const timeoutMs = config.timeoutMs ?? DEFAULT_OPTIONS_TIMEOUT_MS;
  const maxResponseBytes =
    config.maxResponseBytes ?? DEFAULT_OPTIONS_MAX_RESPONSE_BYTES;
  const propagateRateLimitError = config.propagateRateLimitError ?? false;
  const catalog = createCatalogResolver(config.lookupOptions);

  return {
    async negotiate(request: ContextAreaVersionRequest): Promise<string> {
      return await catalog.negotiate(request, async (optionsUrl) => {
        try {
          const response = await request.ctx.requestAzureDevOps<unknown>({
            method: 'OPTIONS',
            url: optionsUrl,
            headers: { Accept: 'application/json' },
            timeoutMs,
            maxResponseBytes,
            ...(request.signal !== undefined ? { signal: request.signal } : {}),
            context: request.context ?? `negotiate ${request.area} api-version`,
          });
          if (response.status !== 200) {
            return null;
          }
          return parseOptionsCatalog(response.data, config.catalogOptions);
        } catch (error) {
          if (
            propagateRateLimitError &&
            error instanceof AzureDevOpsRateLimitError
          ) {
            throw error;
          }
          return null;
        }
      });
    },
    clear(): void {
      catalog.clear();
    },
  };
}

/**
 * Create a cached `VsoClient` API version negotiator (`OPTIONS /_apis/{area}` with
 * `beginGetLocation` fallback) over the shared pure negotiation core.
 */
export function createVsoApiVersionNegotiator(): VsoApiVersionNegotiator {
  const catalog = createCatalogResolver();
  const singleLocationCache = createBoundedAsyncCache<
    ApiResourceLocationLike | null | undefined
  >();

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

  return {
    async negotiate(request: VsoAreaVersionRequest): Promise<string> {
      const {
        apiClient,
        baseUrl,
        area,
        locationId,
        fallbackApiVersion,
        missingLocationErrorMessage,
      } = request;

      const vsoClient = apiClient.vsoClient;
      if (!vsoClient) {
        return fallbackApiVersion;
      }

      const restClient = vsoClient.restClient;
      if (restClient && typeof restClient.options === 'function') {
        return await catalog.negotiate(request, async (optionsUrl) => {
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
        return negotiateVersionFromLocation(
          lookup.location,
          fallbackApiVersion,
        );
      }

      return fallbackApiVersion;
    },
    clear(): void {
      catalog.clear();
      singleLocationCache.clear();
    },
  };
}
