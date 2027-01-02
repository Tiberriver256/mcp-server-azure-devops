import type { WebApi } from 'azure-devops-node-api';
import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import { mapWorkApiError } from '../errors.ts';
import { assertValidIterationId } from '../get-iteration-work-items/feature.ts';
import { normalizeTeamIteration } from '../iteration-core.ts';
import type { TeamIterationRef } from '../iteration-core.ts';

export interface AssignIterationOptions {
  readonly projectId: string;
  readonly teamId?: string | undefined;
  readonly iterationId: string;
}

export interface AssignIterationResult {
  projectId: string;
  teamId?: string | undefined;
  iterationId: string;
  iteration?: TeamIterationRef | undefined;
}

/**
 * Add an existing project iteration to a team's sprint list.
 */
export async function assignIteration(
  connection: WebApi,
  options: AssignIterationOptions,
): Promise<AssignIterationResult> {
  const { projectId, teamId } = options;
  const iterationId = assertValidIterationId(options.iterationId);
  const teamContext: TeamContext = {
    project: projectId,
    ...(teamId !== undefined ? { team: teamId } : {}),
  };

  try {
    const workApi = await connection.getWorkApi();
    const assigned = await workApi.postTeamIteration(
      { id: iterationId },
      teamContext,
    );
    return {
      projectId,
      teamId,
      iterationId,
      iteration: normalizeTeamIteration(assigned),
    };
  } catch (error) {
    mapWorkApiError(
      error,
      `assigning iteration '${iterationId}' to a team in project '${projectId}'`,
    );
  }
}
