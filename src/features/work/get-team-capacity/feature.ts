import type { WebApi } from 'azure-devops-node-api';
import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import { normalizeTeamCapacity } from '../capacity-core.ts';
import type { TeamCapacitySummary } from '../capacity-core.ts';
import { mapWorkApiError } from '../errors.ts';
import { assertValidIterationId } from '../get-iteration-work-items/feature.ts';

export interface GetTeamCapacityOptions {
  readonly projectId: string;
  readonly teamId?: string | undefined;
  readonly iterationId: string;
}

export interface GetTeamCapacityResult extends TeamCapacitySummary {
  projectId: string;
  teamId?: string | undefined;
}

/**
 * Read every team member's capacity for an iteration, plus total capacity per
 * activity and team days off.
 */
export async function getTeamCapacity(
  connection: WebApi,
  options: GetTeamCapacityOptions,
): Promise<GetTeamCapacityResult> {
  const { projectId, teamId } = options;
  const iterationId = assertValidIterationId(options.iterationId);
  const teamContext: TeamContext = {
    project: projectId,
    ...(teamId !== undefined ? { team: teamId } : {}),
  };

  try {
    const workApi = await connection.getWorkApi();
    const capacity = await workApi.getCapacitiesWithIdentityRefAndTotals(
      teamContext,
      iterationId,
    );
    if (!capacity) {
      throw new AzureDevOpsResourceNotFoundError(
        `Capacity for iteration '${iterationId}' not found in project '${projectId}'`,
      );
    }
    return {
      projectId,
      teamId,
      ...normalizeTeamCapacity(capacity, iterationId),
    };
  } catch (error) {
    mapWorkApiError(
      error,
      `getting team capacity for iteration '${iterationId}' in project '${projectId}'`,
    );
  }
}
