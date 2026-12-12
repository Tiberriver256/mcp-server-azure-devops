import type { IWorkItemTrackingApi } from 'azure-devops-node-api/WorkItemTrackingApi.js';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../shared/errors/index.ts';

export function isNotFoundError(error: unknown): boolean {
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
 * Resolve the project that owns a work item. Returns `projectId` when the
 * caller supplied one, otherwise reads `System.TeamProject` from the work item.
 */
export async function resolveWorkItemProjectId(
  witApi: IWorkItemTrackingApi,
  workItemId: number,
  projectId?: string,
): Promise<string> {
  const explicit = projectId?.trim();
  if (explicit) {
    return explicit;
  }
  try {
    const workItem = await witApi.getWorkItem(workItemId, [
      'System.TeamProject',
    ]);
    const teamProject: unknown = workItem?.fields?.['System.TeamProject'];
    if (typeof teamProject !== 'string' || !teamProject) {
      throw new AzureDevOpsResourceNotFoundError(
        `Work item '${workItemId}' not found`,
      );
    }
    return teamProject;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    if (isNotFoundError(error)) {
      throw new AzureDevOpsResourceNotFoundError(
        `Work item '${workItemId}' not found`,
      );
    }
    throw error;
  }
}
