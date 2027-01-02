import type { WebApi } from 'azure-devops-node-api';
import { TreeStructureGroup } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import { mapWorkApiError } from '../errors.ts';
import {
  buildCreateIterationRequest,
  normalizeCreatedIteration,
} from '../iteration-core.ts';
import type { CreatedIteration } from '../iteration-core.ts';

export interface CreateIterationOptions {
  readonly projectId: string;
  readonly name: string;
  readonly parentPath?: string | undefined;
  readonly startDate?: string | undefined;
  readonly finishDate?: string | undefined;
}

export interface CreateIterationResult {
  projectId: string;
  iteration: CreatedIteration;
}

/**
 * Create a project iteration classification node, optionally under a parent
 * iteration and with start and finish dates.
 */
export async function createIteration(
  connection: WebApi,
  options: CreateIterationOptions,
): Promise<CreateIterationResult> {
  const { projectId } = options;
  const request = buildCreateIterationRequest(options);

  try {
    const witApi = await connection.getWorkItemTrackingApi();
    const node = await witApi.createOrUpdateClassificationNode(
      request.postedNode,
      projectId,
      TreeStructureGroup.Iterations,
      request.parentPath,
    );
    if (!node) {
      throw new AzureDevOpsResourceNotFoundError(
        `Azure DevOps returned no iteration node after creating '${request.postedNode.name}' in project '${projectId}'`,
      );
    }
    return { projectId, iteration: normalizeCreatedIteration(node, request) };
  } catch (error) {
    mapWorkApiError(
      error,
      `creating iteration '${request.postedNode.name}' in project '${projectId}'`,
    );
  }
}
