import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/azure-devops-errors.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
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

const ANALYTICS_EDMX_CACHE_TTL_MS = 15 * 60 * 1000;
const ANALYTICS_EDMX_CACHE_KEY_PREFIX = 'analytics:edmx:';

interface AnalyticsEdmxCacheEntry {
  readonly parsed?: ParsedEdmxMetadata;
  readonly expiresAtMs: number;
  readonly inFlight?: Promise<ParsedEdmxMetadata>;
}

function isAnalyticsEdmxCacheEntry(
  value: unknown,
): value is AnalyticsEdmxCacheEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<AnalyticsEdmxCacheEntry>;
  return (
    typeof candidate.expiresAtMs === 'number' &&
    (candidate.parsed !== undefined || candidate.inFlight !== undefined)
  );
}

async function fetchAndParseEdmxMetadata(
  ctx: ToolContext,
  metadataUrl: string,
  version: ODataVersion,
): Promise<ParsedEdmxMetadata> {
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

async function loadAnalyticsEdmxMetadata(
  ctx: ToolContext,
  metadataUrl: string,
  version: ODataVersion,
): Promise<ParsedEdmxMetadata> {
  const cache = ctx.sessionCache;
  if (!cache) {
    return fetchAndParseEdmxMetadata(ctx, metadataUrl, version);
  }

  const cacheKey = `${ANALYTICS_EDMX_CACHE_KEY_PREFIX}${metadataUrl}`;
  const cached = cache.get(cacheKey);
  if (isAnalyticsEdmxCacheEntry(cached)) {
    if (cached.parsed !== undefined && Date.now() < cached.expiresAtMs) {
      return cached.parsed;
    }
    if (cached.inFlight !== undefined) {
      return cached.inFlight;
    }
  }

  const inFlight: Promise<ParsedEdmxMetadata> = fetchAndParseEdmxMetadata(
    ctx,
    metadataUrl,
    version,
  ).then(
    (parsed) => {
      const current = cache.get(cacheKey);
      if (isAnalyticsEdmxCacheEntry(current) && current.inFlight === inFlight) {
        cache.set(cacheKey, {
          parsed,
          expiresAtMs: Date.now() + ANALYTICS_EDMX_CACHE_TTL_MS,
        } satisfies AnalyticsEdmxCacheEntry);
      }
      return parsed;
    },
    (error: unknown) => {
      const current = cache.get(cacheKey);
      if (isAnalyticsEdmxCacheEntry(current) && current.inFlight === inFlight) {
        cache.delete(cacheKey);
      }
      throw error;
    },
  );

  cache.set(cacheKey, {
    expiresAtMs: 0,
    inFlight,
  } satisfies AnalyticsEdmxCacheEntry);

  return inFlight;
}

/**
 * Fetch and parse Azure DevOps Analytics OData `$metadata` EDMX XML.
 * Lists all available entity sets when `entitySet` is omitted, or inspects
 * exact properties, `Custom_*` fields, and navigation properties of one entity set.
 */
export async function getAnalyticsSchema(
  ctx: ToolContext,
  input: GetAnalyticsSchemaInput,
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

  const metadataUrl = `${odataBaseUrl}/$metadata`;
  const parsed = await loadAnalyticsEdmxMetadata(ctx, metadataUrl, version);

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
  const properties = entityType?.properties ?? [];
  const customProperties = properties.filter((p) =>
    p.name.startsWith('Custom_'),
  );
  const navigationProperties = entityType?.navigationProperties ?? [];
  const keys = entityType?.keys ?? [];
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
