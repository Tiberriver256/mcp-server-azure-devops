import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/azure-devops-errors.ts';
import type {
  SharedMetadataCacheHandle,
  ToolContext,
} from '../../../shared/session/azure-devops-session.ts';
import { parseEdmxMetadata } from '../edmx-parser.ts';
import {
  buildODataBaseUrl,
  validateMetadataEntitySetName,
} from '../odata-guardrails.ts';
import { executeAnalyticsHttpRequest } from '../odata-transport.ts';
import type { GetAnalyticsSchemaInput } from '../schemas.ts';
import { DEFAULT_ODATA_VERSION, SNAPSHOT_ENTITY_SETS } from '../types.ts';
import type {
  AnalyticsEntitySchemaResult,
  AnalyticsSchemaSummaryResult,
  GetAnalyticsSchemaResult,
  ODataVersion,
  ParsedEdmxMetadata,
} from '../types.ts';

export const ANALYTICS_METADATA_CACHE_PREFIX = 'analytics:edmx-metadata:';
export const DEFAULT_ANALYTICS_METADATA_CACHE_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_ANALYTICS_METADATA_CACHE_MAX_ENTRIES = 16;

export interface GetAnalyticsSchemaCacheOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

interface AnalyticsMetadataCacheEntry {
  readonly metadata: ParsedEdmxMetadata;
  readonly expiresAtMs: number;
}

/**
 * Fallback in-flight metadata fetch/parse deduplication map when
 * `ctx.sharedMetadataCache.coalesce` is unavailable. Keyed by the selected
 * cache handle via WeakMap so entries never cross sessions and are
 * automatically garbage-collected when a cache handle is disposed.
 */
const inFlightMetadataBySession = new WeakMap<
  object,
  Map<string, Promise<ParsedEdmxMetadata>>
>();

export function buildAnalyticsMetadataCacheKey(odataBaseUrl: string): string {
  return `${ANALYTICS_METADATA_CACHE_PREFIX}${odataBaseUrl}`;
}

function isAnalyticsMetadataCacheEntry(
  value: unknown,
): value is AnalyticsMetadataCacheEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Partial<AnalyticsMetadataCacheEntry>;
  if (
    typeof entry.expiresAtMs !== 'number' ||
    !Number.isFinite(entry.expiresAtMs)
  ) {
    return false;
  }
  if (typeof entry.metadata !== 'object' || entry.metadata === null) {
    return false;
  }
  const metadata = entry.metadata as Partial<ParsedEdmxMetadata>;
  return (
    Array.isArray(metadata.entitySets) &&
    typeof metadata.entityTypes === 'object' &&
    metadata.entityTypes !== null &&
    typeof metadata.entityTypes.get === 'function'
  );
}

function getOrCreateInFlightMap(
  cache: object,
): Map<string, Promise<ParsedEdmxMetadata>> {
  let inFlightMap = inFlightMetadataBySession.get(cache);
  if (!inFlightMap) {
    inFlightMap = new Map<string, Promise<ParsedEdmxMetadata>>();
    inFlightMetadataBySession.set(cache, inFlightMap);
  }
  return inFlightMap;
}

function setBoundedMetadataCacheEntry(
  sessionCache: Map<string, unknown>,
  cacheKey: string,
  entry: AnalyticsMetadataCacheEntry,
  nowMs: number,
  maxEntries: number,
): void {
  if (maxEntries <= 0 || entry.expiresAtMs <= nowMs) {
    sessionCache.delete(cacheKey);
    return;
  }

  // Delete first so re-insertion refreshes insertion order (newest at the end).
  sessionCache.delete(cacheKey);

  // Prune expired analytics metadata entries and collect remaining keys in insertion order.
  const analyticsKeys: string[] = [];
  for (const [key, value] of sessionCache.entries()) {
    if (!key.startsWith(ANALYTICS_METADATA_CACHE_PREFIX)) {
      continue;
    }
    if (!isAnalyticsMetadataCacheEntry(value) || nowMs >= value.expiresAtMs) {
      sessionCache.delete(key);
    } else {
      analyticsKeys.push(key);
    }
  }

  const excessCount = analyticsKeys.length - (maxEntries - 1);
  for (let i = 0; i < excessCount; i += 1) {
    const keyToDelete = analyticsKeys[i];
    if (keyToDelete !== undefined) {
      sessionCache.delete(keyToDelete);
    }
  }

  sessionCache.set(cacheKey, entry);
}

async function fetchAndParseMetadata(
  ctx: ToolContext,
  odataBaseUrl: string,
  version: ODataVersion,
): Promise<ParsedEdmxMetadata> {
  const metadataUrl = `${odataBaseUrl}/$metadata`;
  const response = await executeAnalyticsHttpRequest<string>(ctx, {
    method: 'GET',
    url: metadataUrl,
    headers: {
      Accept: 'application/xml, text/xml',
    },
    responseType: 'text',
    context: `fetching Analytics OData $metadata (${version})`,
    version,
  });

  return parseEdmxMetadata(response.data);
}

async function getOrFetchParsedMetadata(
  ctx: ToolContext,
  odataBaseUrl: string,
  version: ODataVersion,
  cacheOptions?: GetAnalyticsSchemaCacheOptions,
): Promise<ParsedEdmxMetadata> {
  const sharedMetadataCache = ctx.sharedMetadataCache;
  const sessionCache = ctx.sessionCache;
  const cache: SharedMetadataCacheHandle | undefined =
    sharedMetadataCache ?? sessionCache;
  if (!cache) {
    return fetchAndParseMetadata(ctx, odataBaseUrl, version);
  }

  const now = cacheOptions?.now ?? Date.now;
  const ttlMs = cacheOptions?.ttlMs ?? DEFAULT_ANALYTICS_METADATA_CACHE_TTL_MS;
  const maxEntries =
    cacheOptions?.maxEntries ?? DEFAULT_ANALYTICS_METADATA_CACHE_MAX_ENTRIES;
  const cacheKey = buildAnalyticsMetadataCacheKey(odataBaseUrl);

  const rawCached = cache.get(cacheKey);
  if (rawCached !== undefined) {
    if (
      isAnalyticsMetadataCacheEntry(rawCached) &&
      now() < rawCached.expiresAtMs
    ) {
      return rawCached.metadata;
    }
    cache.delete(cacheKey);
  }

  const loadAndCache = async (): Promise<ParsedEdmxMetadata> => {
    const parsed = await fetchAndParseMetadata(ctx, odataBaseUrl, version);
    const completedAtMs = now();
    const entry: AnalyticsMetadataCacheEntry = {
      metadata: parsed,
      expiresAtMs: completedAtMs + ttlMs,
    };
    if (maxEntries <= 0 || entry.expiresAtMs <= completedAtMs) {
      cache.delete(cacheKey);
    } else if (sharedMetadataCache) {
      sharedMetadataCache.set(cacheKey, entry);
    } else if (sessionCache) {
      setBoundedMetadataCacheEntry(
        sessionCache,
        cacheKey,
        entry,
        completedAtMs,
        maxEntries,
      );
    }
    return parsed;
  };

  if (typeof sharedMetadataCache?.coalesce === 'function') {
    return sharedMetadataCache.coalesce(cacheKey, loadAndCache);
  }

  const inFlightMap = getOrCreateInFlightMap(cache);
  const existingInFlight = inFlightMap.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const inFlightPromise = (async (): Promise<ParsedEdmxMetadata> => {
    try {
      return await loadAndCache();
    } finally {
      inFlightMap.delete(cacheKey);
      if (inFlightMap.size === 0) {
        inFlightMetadataBySession.delete(cache);
      }
    }
  })();

  inFlightMap.set(cacheKey, inFlightPromise);
  return inFlightPromise;
}

/**
 * Fetch and parse Azure DevOps Analytics OData `$metadata` EDMX XML.
 * Lists all available entity sets when `entitySet` is omitted, or inspects
 * exact properties, `Custom_*` fields, and navigation properties of one entity set.
 */
export async function getAnalyticsSchema(
  ctx: ToolContext,
  input: GetAnalyticsSchemaInput,
  cacheOptions?: GetAnalyticsSchemaCacheOptions,
): Promise<GetAnalyticsSchemaResult> {
  const scope = input.scope ?? 'project';
  const version = input.version ?? DEFAULT_ODATA_VERSION;
  const requestedEntitySet =
    input.entitySet !== undefined
      ? validateMetadataEntitySetName(input.entitySet)
      : undefined;

  const projectId =
    scope === 'project' ? ctx.resolveProjectId(input.projectId) : undefined;
  const baseUrls = input.organizationId
    ? ctx.resolveBaseUrls({ organizationId: input.organizationId })
    : ctx.baseUrls;

  const odataBaseUrl = buildODataBaseUrl({
    analyticsBaseUrl: baseUrls.analyticsBaseUrl,
    scope,
    projectId,
    version,
  });

  const parsed = await getOrFetchParsedMetadata(
    ctx,
    odataBaseUrl,
    version,
    cacheOptions,
  );

  if (!requestedEntitySet) {
    const entitySets = parsed.entitySets.map((es) => {
      const isSnapshot = SNAPSHOT_ENTITY_SETS.has(es.name);
      return {
        name: es.name,
        entityType: es.entityType,
        isSnapshot,
        requiresAggregation: isSnapshot,
      };
    });

    const summary: AnalyticsSchemaSummaryResult = {
      scope,
      ...(projectId ? { projectId } : {}),
      version,
      entitySetCount: entitySets.length,
      entitySets,
    };
    return summary;
  }

  const targetLower = requestedEntitySet.toLowerCase();
  const matchedSet = parsed.entitySets.find(
    (es) => es.name.toLowerCase() === targetLower,
  );
  if (!matchedSet) {
    const available = parsed.entitySets.map((es) => es.name).join(', ');
    throw new AzureDevOpsResourceNotFoundError(
      `Analytics entitySet '${requestedEntitySet}' was not found in OData ${version} $metadata. Available entity sets: ${available || '(none)'}`,
    );
  }

  const entityType = parsed.entityTypes.get(matchedSet.shortEntityType);
  const properties = entityType
    ? entityType.properties.map((p) => ({ ...p }))
    : [];
  const customProperties = properties
    .filter((p) => p.name.startsWith('Custom_'))
    .map((p) => ({ ...p }));
  const navigationProperties = entityType
    ? entityType.navigationProperties.map((n) => ({ ...n }))
    : [];
  const keys = entityType ? [...entityType.keys] : [];
  const isSnapshot = SNAPSHOT_ENTITY_SETS.has(matchedSet.name);

  const detail: AnalyticsEntitySchemaResult = {
    scope,
    ...(projectId ? { projectId } : {}),
    version,
    entitySet: matchedSet.name,
    entityType: matchedSet.entityType,
    isSnapshot,
    requiresAggregation: isSnapshot,
    keys,
    properties,
    customProperties,
    navigationProperties,
  };
  return detail;
}
