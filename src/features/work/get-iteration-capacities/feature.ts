import type { WebApi } from 'azure-devops-node-api';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import { normalizeIterationCapacity } from '../capacity-core.ts';
import type { IterationCapacitySummary } from '../capacity-core.ts';
import { mapWorkApiError } from '../errors.ts';
import { assertValidIterationId } from '../get-iteration-work-items/feature.ts';

export interface GetIterationCapacitiesOptions {
  readonly projectId: string;
  readonly iterationId: string;
}

export interface GetIterationCapacitiesResult extends IterationCapacitySummary {
  projectId: string;
}

/**
 * Read aggregated capacity across all teams in a project for one iteration.
 */
export async function getIterationCapacities(
  connection: WebApi,
  options: GetIterationCapacitiesOptions,
): Promise<GetIterationCapacitiesResult> {
  const { projectId } = options;
  const iterationId = assertValidIterationId(options.iterationId);

  try {
    const workApi = await connection.getWorkApi();
    const capacities = await workApi.getTotalIterationCapacities(
      projectId,
      iterationId,
    );
    if (!capacities) {
      throw new AzureDevOpsResourceNotFoundError(
        `Capacities for iteration '${iterationId}' not found in project '${projectId}'`,
      );
    }
    return {
      projectId,
      ...normalizeIterationCapacity(capacities, iterationId),
    };
  } catch (error) {
    mapWorkApiError(
      error,
      `getting iteration capacities for iteration '${iterationId}' in project '${projectId}'`,
    );
  }
}
