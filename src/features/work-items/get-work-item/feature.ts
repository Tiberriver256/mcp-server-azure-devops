import type { WebApi } from 'azure-devops-node-api';
import { WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsError,
} from '../../../shared/errors/index.ts';
import type { SharedMetadataCacheHandle } from '../../../shared/session/azure-devops-session.ts';
import type { WorkItem } from '../types.ts';
import {
  buildFormLayoutCacheKey,
  parseXmlFormLayout,
  projectWorkItemFields,
} from '../form-layout.ts';
import type { ParsedWorkItemFormLayout } from '../form-layout.ts';

export interface GetWorkItemFeatureOptions {
  readonly fields?: readonly string[];
  readonly includeHiddenFields?: boolean;
  readonly sessionCache?: SharedMetadataCacheHandle;
  readonly organizationKey?: string;
}

export interface ProjectedWorkItem extends WorkItem {
  readonly hiddenFieldCount: number;
  readonly hiddenFieldNames: string[];
}

/**
 * Maps string-based expansion options to the WorkItemExpand enum
 */
const expandMap: Record<string, WorkItemExpand> = {
  none: WorkItemExpand.None,
  relations: WorkItemExpand.Relations,
  fields: WorkItemExpand.Fields,
  links: WorkItemExpand.Links,
  all: WorkItemExpand.All,
};

function isParsedFormLayout(value: unknown): value is ParsedWorkItemFormLayout {
  return (
    typeof value === 'object' &&
    value !== null &&
    'visibleFieldNames' in value &&
    'hiddenControlFieldNames' in value &&
    'hasXmlForm' in value
  );
}

/**
 * Get a work item by ID with form-aware field projection.
 *
 * Fetches the work item type's `xmlForm` (cached per session by org, project,
 * and type) to show form-visible fields by default while summarizing hidden
 * internal fields (`hiddenFieldCount`, `hiddenFieldNames`). Degrades gracefully
 * when `getWorkItemType` is unavailable or fails.
 *
 * @param connection The Azure DevOps WebApi connection
 * @param workItemId The ID of the work item
 * @param expand Optional expansion options (defaults to 'all')
 * @param options Optional field projection and session caching controls
 * @returns The work item details with projected fields
 * @throws {AzureDevOpsResourceNotFoundError} If the work item is not found
 */
export async function getWorkItem(
  connection: WebApi,
  workItemId: number,
  expand: string = 'all',
  options: GetWorkItemFeatureOptions = {},
): Promise<ProjectedWorkItem> {
  try {
    const witApi = await connection.getWorkItemTrackingApi();

    const workItem = await witApi.getWorkItem(
      workItemId,
      undefined,
      undefined,
      expandMap[expand.toLowerCase()],
    );

    if (!workItem) {
      throw new AzureDevOpsResourceNotFoundError(
        `Work item '${workItemId}' not found`,
      );
    }

    const rawFields: Record<string, unknown> = workItem.fields ?? {};
    const hasExplicitFieldAllowlist =
      options.fields !== undefined &&
      options.fields.some((f) => f.trim().length > 0);
    const needsFormLayout =
      options.includeHiddenFields !== true && !hasExplicitFieldAllowlist;

    let layout: ParsedWorkItemFormLayout | undefined;

    if (needsFormLayout) {
      const rawProjectName: unknown = rawFields['System.TeamProject'];
      const rawWorkItemType: unknown = rawFields['System.WorkItemType'];
      const projectName =
        typeof rawProjectName === 'string'
          ? rawProjectName.trim()
          : typeof rawProjectName === 'number'
            ? String(rawProjectName)
            : '';
      const workItemType =
        typeof rawWorkItemType === 'string'
          ? rawWorkItemType.trim()
          : typeof rawWorkItemType === 'number'
            ? String(rawWorkItemType)
            : '';

      if (projectName && workItemType) {
        const cacheKey = buildFormLayoutCacheKey(
          options.organizationKey ?? connection.serverUrl ?? 'default',
          projectName,
          workItemType,
        );
        const cached = options.sessionCache?.get(cacheKey);
        if (isParsedFormLayout(cached)) {
          layout = cached;
        } else if (typeof witApi.getWorkItemType === 'function') {
          try {
            const witDef = await witApi.getWorkItemType(
              projectName,
              workItemType,
            );
            if (witDef) {
              layout = parseXmlFormLayout(witDef.xmlForm);
              options.sessionCache?.set(cacheKey, layout);
            }
          } catch {
            // Degrade gracefully when work item type lookup is unavailable or denied.
            layout = undefined;
          }
        }
      }
    }

    const projected = projectWorkItemFields(rawFields, layout, {
      includeHiddenFields: options.includeHiddenFields,
      fields: options.fields,
    });

    return {
      ...workItem,
      fields: projected.fields,
      hiddenFieldCount: projected.hiddenFieldCount,
      hiddenFieldNames: projected.hiddenFieldNames,
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to get work item: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
