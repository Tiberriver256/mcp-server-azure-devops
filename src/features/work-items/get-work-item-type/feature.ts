import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
  isNotFoundError,
} from '../../../shared/errors/index.ts';
import { coalesceInFlight } from '../../../shared/session/azure-devops-session.ts';
import type { SharedMetadataCacheHandle } from '../../../shared/session/azure-devops-session.ts';
import {
  buildFormLayoutCacheKey,
  buildWorkItemTypeMetadataCacheKey,
  extractWorkItemTypeMetadata,
  parseXmlFormLayout,
} from '../form-layout.ts';
import type {
  ParsedWorkItemFormLayout,
  WorkItemTypeFieldMetadata,
  WorkItemTypeMetadata,
} from '../form-layout.ts';

export const DEFAULT_WORK_ITEM_TYPE_METADATA_CACHE_TTL_MS = 5 * 60 * 1000;

const inFlightWorkItemTypeByCache = new WeakMap<
  object,
  Map<string, Promise<WorkItemTypeMetadata>>
>();

function coalesceWorkItemTypeMetadata(
  cache: SharedMetadataCacheHandle,
  cacheKey: string,
  loader: () => Promise<WorkItemTypeMetadata>,
): Promise<WorkItemTypeMetadata> {
  if (typeof cache.coalesce === 'function') {
    return cache.coalesce(cacheKey, loader);
  }
  let inFlightMap = inFlightWorkItemTypeByCache.get(cache);
  if (!inFlightMap) {
    inFlightMap = new Map<string, Promise<WorkItemTypeMetadata>>();
    inFlightWorkItemTypeByCache.set(cache, inFlightMap);
  }
  return coalesceInFlight(inFlightMap, cacheKey, loader);
}

interface CachedWorkItemTypeMetadataEntry {
  readonly metadata: WorkItemTypeMetadata;
  readonly expiresAtMs: number;
}

export interface GetWorkItemTypeOptions {
  readonly projectId: string;
  readonly workItemType: string;
  readonly sessionCache?: SharedMetadataCacheHandle | undefined;
  readonly organizationKey?: string | undefined;
  readonly cacheTtlMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

function isStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

function isWorkItemTypeFieldMetadata(
  value: unknown,
): value is WorkItemTypeFieldMetadata {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const field = value as Partial<WorkItemTypeFieldMetadata>;
  return (
    typeof field.referenceName === 'string' &&
    typeof field.name === 'string' &&
    typeof field.alwaysRequired === 'boolean' &&
    typeof field.visibleOnForm === 'boolean' &&
    (field.helpText === undefined || typeof field.helpText === 'string') &&
    (field.allowedValues === undefined || isStringArray(field.allowedValues))
  );
}

function isWorkItemTypeMetadata(value: unknown): value is WorkItemTypeMetadata {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const metadata = value as Partial<WorkItemTypeMetadata>;
  return (
    typeof metadata.name === 'string' &&
    (metadata.referenceName === undefined ||
      typeof metadata.referenceName === 'string') &&
    (metadata.description === undefined ||
      typeof metadata.description === 'string') &&
    isStringArray(metadata.visibleFields) &&
    isStringArray(metadata.requiredFields) &&
    isStringArray(metadata.hiddenFields) &&
    Array.isArray(metadata.fields) &&
    metadata.fields.every(isWorkItemTypeFieldMetadata)
  );
}

function isCachedWorkItemTypeMetadataEntry(
  value: unknown,
): value is CachedWorkItemTypeMetadataEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Partial<CachedWorkItemTypeMetadataEntry>;
  return (
    typeof entry.expiresAtMs === 'number' &&
    Number.isFinite(entry.expiresAtMs) &&
    isWorkItemTypeMetadata(entry.metadata)
  );
}

function cloneDefaultValue(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return structuredClone(value);
}

function cloneWorkItemTypeMetadata(
  metadata: WorkItemTypeMetadata,
): WorkItemTypeMetadata {
  return {
    name: metadata.name,
    ...(metadata.referenceName !== undefined
      ? { referenceName: metadata.referenceName }
      : {}),
    ...(metadata.description !== undefined
      ? { description: metadata.description }
      : {}),
    visibleFields: [...metadata.visibleFields],
    requiredFields: [...metadata.requiredFields],
    hiddenFields: [...metadata.hiddenFields],
    fields: metadata.fields.map((field) => ({
      referenceName: field.referenceName,
      name: field.name,
      alwaysRequired: field.alwaysRequired,
      visibleOnForm: field.visibleOnForm,
      ...(field.helpText !== undefined ? { helpText: field.helpText } : {}),
      ...(field.defaultValue !== undefined
        ? { defaultValue: cloneDefaultValue(field.defaultValue) }
        : {}),
      ...(field.allowedValues !== undefined
        ? { allowedValues: [...field.allowedValues] }
        : {}),
    })),
  };
}

/**
 * Retrieve work item type metadata and parsed form layout (`xmlForm`) from
 * `GET /{project}/_apis/wit/workitemtypes/{type}` (works on Azure DevOps
 * Services and Server 2019–2022 with `Work Items (Read)` only).
 */
export async function getWorkItemType(
  connection: WebApi,
  options: GetWorkItemTypeOptions,
): Promise<WorkItemTypeMetadata> {
  const projectId = options.projectId.trim();
  const workItemType = options.workItemType.trim();

  if (!projectId) {
    throw new AzureDevOpsValidationError('projectId is required');
  }
  if (!workItemType) {
    throw new AzureDevOpsValidationError('workItemType is required');
  }

  const now = options.now ?? Date.now;
  const ttlMs =
    typeof options.cacheTtlMs === 'number' &&
    Number.isFinite(options.cacheTtlMs)
      ? options.cacheTtlMs
      : DEFAULT_WORK_ITEM_TYPE_METADATA_CACHE_TTL_MS;
  const organizationKey =
    options.organizationKey ?? connection.serverUrl ?? 'default';
  const metadataCacheKey = options.sessionCache
    ? buildWorkItemTypeMetadataCacheKey(
        organizationKey,
        projectId,
        workItemType,
      )
    : undefined;

  if (options.sessionCache && metadataCacheKey) {
    const cached = options.sessionCache.get(metadataCacheKey);
    if (cached !== undefined) {
      if (
        isCachedWorkItemTypeMetadataEntry(cached) &&
        now() < cached.expiresAtMs
      ) {
        return cloneWorkItemTypeMetadata(cached.metadata);
      }
      options.sessionCache.delete(metadataCacheKey);
    }
  }

  const loadAndCache = async (): Promise<WorkItemTypeMetadata> => {
    try {
      const witApi = await connection.getWorkItemTrackingApi();
      const rawType = await witApi.getWorkItemType(projectId, workItemType);

      if (!rawType) {
        throw new AzureDevOpsResourceNotFoundError(
          `Work item type '${workItemType}' not found in project '${projectId}'`,
        );
      }

      const layout: ParsedWorkItemFormLayout = parseXmlFormLayout(
        rawType.xmlForm,
      );
      const metadata = extractWorkItemTypeMetadata(
        rawType,
        workItemType,
        layout,
      );

      if (options.sessionCache) {
        const layoutCacheKey = buildFormLayoutCacheKey(
          organizationKey,
          projectId,
          workItemType,
        );
        options.sessionCache.set(layoutCacheKey, layout);
        if (metadataCacheKey && ttlMs > 0) {
          options.sessionCache.set(metadataCacheKey, {
            metadata: cloneWorkItemTypeMetadata(metadata),
            expiresAtMs: now() + ttlMs,
          });
        }
      }

      return metadata;
    } catch (error) {
      if (error instanceof AzureDevOpsError) {
        throw error;
      }
      if (isNotFoundError(error)) {
        throw new AzureDevOpsResourceNotFoundError(
          `Work item type '${workItemType}' not found in project '${projectId}'`,
        );
      }
      throw new AzureDevOpsError(
        `Failed to get work item type '${workItemType}': ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  if (options.sessionCache && metadataCacheKey) {
    const resolved = await coalesceWorkItemTypeMetadata(
      options.sessionCache,
      metadataCacheKey,
      loadAndCache,
    );
    return cloneWorkItemTypeMetadata(resolved);
  }

  return await loadAndCache();
}
