export const DEFAULT_API_VERSION_CACHE_SIZE = 64;

export interface ApiResourceLocationLike {
  readonly id?: string | undefined;
  readonly area?: string | undefined;
  readonly resourceName?: string | undefined;
  readonly routeTemplate?: string | undefined;
  readonly resourceVersion?: number | undefined;
  readonly minVersion?: string | undefined;
  readonly maxVersion?: string | undefined;
  readonly releasedVersion?: string | undefined;
}

export interface ApiVersionMajorMinor {
  readonly major: number;
  readonly minor: number;
}

export interface ParsedApiVersion extends ApiVersionMajorMinor {
  readonly isPreview: boolean;
  readonly previewNum?: number | undefined;
}

export interface ParseOptionsCatalogOptions {
  /**
   * When true (default), `{ value: [] }` returns an empty Map rather than `null`.
   * Set to false when an empty catalog should be treated as unusable.
   */
  readonly allowEmpty?: boolean;
  /**
   * When true, entries without an `id` are retained under synthetic keys
   * (`name:<resourceName>` or `idx:<n>`). Defaults to false.
   */
  readonly includeUnkeyedEntries?: boolean;
}

export interface FindLocationInCatalogOptions {
  /**
   * When true, falls back to the first catalog entry with a parseable `maxVersion`
   * if neither `locationId` nor `resourceName` matches. Defaults to false.
   */
  readonly fallbackToFirstVersioned?: boolean;
}

export type NegotiateCatalogResult =
  | { readonly status: 'negotiated'; readonly apiVersion: string }
  | { readonly status: 'missing-location'; readonly apiVersion: string }
  | { readonly status: 'unavailable'; readonly apiVersion: string };

export interface BoundedAsyncCache<T> {
  getOrLoad(key: string, loader: () => Promise<T>): Promise<T>;
  delete(key: string): void;
  clear(): void;
  readonly size: number;
}

/**
 * Parse an Azure DevOps `api-version` string such as `7.1`, `6.0-preview`, or `6.0-preview.2`.
 * Returns `null` for malformed inputs.
 */
export function parseApiVersion(raw: string): ParsedApiVersion | null {
  const match = /^(\d+)\.(\d+)(?:-preview(?:\.(\d+))?)?$/i.exec(raw.trim());
  if (!match) {
    return null;
  }
  const majorStr = match[1];
  const minorStr = match[2];
  if (majorStr === undefined || minorStr === undefined) {
    return null;
  }
  const major = Number.parseInt(majorStr, 10);
  const minor = Number.parseInt(minorStr, 10);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) {
    return null;
  }
  const isPreview = /-preview/i.test(raw);
  const previewNum = match[3] ? Number.parseInt(match[3], 10) : undefined;
  return { major, minor, isPreview, previewNum };
}

/**
 * Compare two `{ major, minor }` API version tuples.
 */
export function compareApiVersions(
  a: ApiVersionMajorMinor,
  b: ApiVersionMajorMinor,
): number {
  return a.major !== b.major ? a.major - b.major : a.minor - b.minor;
}

/**
 * Negotiate an Azure DevOps `api-version` string against a server-advertised
 * `ApiResourceLocation`, downgrading above server `maxVersion` and adding
 * `-preview.N` (`N >= 1`) when the endpoint is preview-only (`releasedVersion === '0.0'`).
 */
export function negotiateVersionFromLocation(
  location: ApiResourceLocationLike,
  requestedVersion: string,
): string {
  const max = parseApiVersion(location.maxVersion ?? '');
  if (!max) {
    return requestedVersion;
  }

  const rawReleased = location.releasedVersion?.trim();
  const released =
    rawReleased && rawReleased !== '0.0' ? parseApiVersion(rawReleased) : null;
  const min = location.minVersion ? parseApiVersion(location.minVersion) : null;
  const rv =
    typeof location.resourceVersion === 'number' &&
    Number.isInteger(location.resourceVersion) &&
    location.resourceVersion > 0
      ? location.resourceVersion
      : 1;

  const latestVersion = (): string =>
    released && compareApiVersions(released, max) >= 0
      ? `${released.major}.${released.minor}`
      : `${max.major}.${max.minor}-preview.${rv}`;

  const req = parseApiVersion(requestedVersion);
  if (!req) {
    return latestVersion();
  }

  if (min && compareApiVersions(req, min) < 0) {
    if (!req.isPreview && released !== null) {
      return `${released.major}.${released.minor}`;
    }
    return latestVersion();
  }

  if (!req.isPreview) {
    if (released !== null) {
      const target = compareApiVersions(req, released) <= 0 ? req : released;
      return `${target.major}.${target.minor}`;
    }
    const target = compareApiVersions(req, max) <= 0 ? req : max;
    return `${target.major}.${target.minor}-preview.${rv}`;
  }

  if (compareApiVersions(req, max) <= 0) {
    const num =
      req.previewNum !== undefined &&
      req.previewNum >= 1 &&
      req.previewNum <= rv
        ? req.previewNum
        : rv;
    return `${req.major}.${req.minor}-preview.${num}`;
  }

  return latestVersion();
}

/**
 * Narrow an untrusted JSON value into an `ApiResourceLocationLike` without unsafe assertions.
 */
export function toApiResourceLocation(
  item: unknown,
): ApiResourceLocationLike | null {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    return null;
  }
  const rec = Object.fromEntries(Object.entries(item));
  return {
    id: typeof rec['id'] === 'string' ? rec['id'] : undefined,
    area: typeof rec['area'] === 'string' ? rec['area'] : undefined,
    resourceName:
      typeof rec['resourceName'] === 'string' ? rec['resourceName'] : undefined,
    routeTemplate:
      typeof rec['routeTemplate'] === 'string'
        ? rec['routeTemplate']
        : undefined,
    resourceVersion:
      typeof rec['resourceVersion'] === 'number' &&
      Number.isFinite(rec['resourceVersion'])
        ? rec['resourceVersion']
        : undefined,
    minVersion:
      typeof rec['minVersion'] === 'string' ? rec['minVersion'] : undefined,
    maxVersion:
      typeof rec['maxVersion'] === 'string' ? rec['maxVersion'] : undefined,
    releasedVersion:
      typeof rec['releasedVersion'] === 'string'
        ? rec['releasedVersion']
        : undefined,
  };
}

/**
 * Parse an Azure DevOps `OPTIONS /_apis/{area}` JSON payload (`{ value: [...] }`)
 * into a lowercase-id-keyed location map.
 */
export function parseOptionsCatalog(
  payload: unknown,
  options?: ParseOptionsCatalogOptions,
): Map<string, ApiResourceLocationLike> | null {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return null;
  }
  const value = 'value' in payload ? payload.value : undefined;
  if (!Array.isArray(value)) {
    return null;
  }

  const allowEmpty = options?.allowEmpty ?? true;
  const includeUnkeyedEntries = options?.includeUnkeyedEntries ?? false;
  const map = new Map<string, ApiResourceLocationLike>();
  let syntheticIdx = 0;

  for (const item of value) {
    const loc = toApiResourceLocation(item);
    if (!loc) {
      continue;
    }
    const id = loc.id?.trim().toLowerCase();
    if (id && id.length > 0) {
      map.set(id, loc);
      continue;
    }
    if (includeUnkeyedEntries) {
      const resourceKey = loc.resourceName?.trim().toLowerCase();
      const syntheticKey =
        resourceKey && resourceKey.length > 0
          ? `name:${resourceKey}`
          : `idx:${syntheticIdx++}`;
      map.set(syntheticKey, loc);
    }
  }

  if (!allowEmpty && map.size === 0) {
    return null;
  }
  return map;
}

/**
 * Look up a resource location by GUID first, then case-insensitive `resourceName`,
 * and optionally fall back to the first entry with a parseable `maxVersion`.
 */
export function findLocationInCatalog(
  locations: ReadonlyMap<string, ApiResourceLocationLike>,
  locationId: string,
  resourceName: string,
  options?: FindLocationInCatalogOptions,
): ApiResourceLocationLike | undefined {
  const byId = locations.get(locationId.trim().toLowerCase());
  if (byId) {
    return byId;
  }
  const lowerName = resourceName.trim().toLowerCase();
  for (const entry of locations.values()) {
    if (entry.resourceName?.trim().toLowerCase() === lowerName) {
      return entry;
    }
  }
  if (options?.fallbackToFirstVersioned) {
    for (const entry of locations.values()) {
      if (entry.maxVersion && parseApiVersion(entry.maxVersion)) {
        return entry;
      }
    }
  }
  return undefined;
}

/**
 * Pure catalog-to-version resolver combining catalog availability, location lookup,
 * and version negotiation.
 */
export function resolveVersionFromCatalog(
  locations: ReadonlyMap<string, ApiResourceLocationLike> | null,
  locationId: string,
  resourceName: string,
  fallbackApiVersion: string,
  options?: FindLocationInCatalogOptions,
): NegotiateCatalogResult {
  if (locations === null) {
    return { status: 'unavailable', apiVersion: fallbackApiVersion };
  }
  const location = findLocationInCatalog(
    locations,
    locationId,
    resourceName,
    options,
  );
  if (!location) {
    return { status: 'missing-location', apiVersion: fallbackApiVersion };
  }
  return {
    status: 'negotiated',
    apiVersion: negotiateVersionFromLocation(location, fallbackApiVersion),
  };
}

/**
 * Build the `OPTIONS {baseUrl}/_apis/{area}` URL from a base URL and area name.
 */
export function buildAreaOptionsUrl(baseUrl: string, area: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const normalizedArea = area.trim().toLowerCase();
  return `${normalizedBase}/_apis/${encodeURIComponent(normalizedArea)}`;
}

/**
 * Build a case-normalized cache key for `(baseUrl, area)` (and optional extra segment).
 */
export function buildAreaCacheKey(
  baseUrl: string,
  area: string,
  extra?: string,
): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '').toLowerCase();
  const normalizedArea = area.trim().toLowerCase();
  return extra === undefined
    ? `${normalizedBase}|${normalizedArea}`
    : `${normalizedBase}|${normalizedArea}|${extra.trim().toLowerCase()}`;
}

/**
 * Bounded FIFO async cache that deduplicates concurrent in-flight loads and
 * evicts failed or sentinel (`null` by default) results only if the entry has
 * not been replaced by a newer load.
 */
export function createBoundedAsyncCache<T>(
  maxEntries: number = DEFAULT_API_VERSION_CACHE_SIZE,
  shouldEvict: (value: T) => boolean = (value) => value === null,
): BoundedAsyncCache<T> {
  const limit =
    Number.isInteger(maxEntries) && maxEntries > 0
      ? maxEntries
      : DEFAULT_API_VERSION_CACHE_SIZE;
  const cache = new Map<string, Promise<T>>();

  return {
    async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
      const existing = cache.get(key);
      if (existing) {
        return await existing;
      }

      if (cache.size >= limit) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) {
          cache.delete(oldestKey);
        }
      }

      const pending = Promise.resolve()
        .then(loader)
        .then(
          (value) => {
            if (shouldEvict(value) && cache.get(key) === pending) {
              cache.delete(key);
            }
            return value;
          },
          (error: unknown) => {
            if (cache.get(key) === pending) {
              cache.delete(key);
            }
            throw error;
          },
        );

      cache.set(key, pending);
      return await pending;
    },
    delete(key: string): void {
      cache.delete(key);
    },
    clear(): void {
      cache.clear();
    },
    get size(): number {
      return cache.size;
    },
  };
}
