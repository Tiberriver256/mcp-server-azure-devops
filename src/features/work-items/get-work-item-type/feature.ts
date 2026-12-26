import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import type { SharedMetadataCacheHandle } from '../../../shared/session/azure-devops-session.ts';
import {
  buildFormLayoutCacheKey,
  extractWorkItemTypeMetadata,
  parseXmlFormLayout,
} from '../form-layout.ts';
import type {
  ParsedWorkItemFormLayout,
  WorkItemTypeMetadata,
} from '../form-layout.ts';

export interface GetWorkItemTypeOptions {
  readonly projectId: string;
  readonly workItemType: string;
  readonly sessionCache?: SharedMetadataCacheHandle;
  readonly organizationKey?: string;
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const errorObj = error as {
    statusCode?: number;
    response?: { status?: number };
  };
  return errorObj.statusCode === 404 || errorObj.response?.status === 404;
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

  try {
    const witApi = await connection.getWorkItemTrackingApi();
    const rawType = await witApi.getWorkItemType(projectId, workItemType);

    if (!rawType) {
      throw new AzureDevOpsResourceNotFoundError(
        `Work item type '${workItemType}' not found in project '${projectId}'`,
      );
    }

    if (options.sessionCache) {
      const cacheKey = buildFormLayoutCacheKey(
        options.organizationKey ?? connection.serverUrl ?? 'default',
        projectId,
        workItemType,
      );
      const layout: ParsedWorkItemFormLayout = parseXmlFormLayout(
        rawType.xmlForm,
      );
      options.sessionCache.set(cacheKey, layout);
    }

    return extractWorkItemTypeMetadata(rawType, workItemType);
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
}
