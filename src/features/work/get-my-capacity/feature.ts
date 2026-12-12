import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { resolveCurrentUserId } from '../../../shared/session/identity-resolver.ts';
import { normalizeTeamMemberCapacity } from '../capacity-core.ts';
import type { TeamMemberCapacity } from '../capacity-core.ts';
import { mapWorkApiError } from '../errors.ts';
import { resolveCurrentIteration } from '../iteration-core.ts';
import type { TeamIterationRef } from '../iteration-core.ts';
import { assertValidIterationId } from '../get-iteration-work-items/feature.ts';

export interface GetMyCapacityOptions {
  readonly projectId: string;
  readonly teamId?: string;
  readonly organizationId?: string;
  readonly iterationId?: string;
}

export interface GetMyCapacityResult {
  projectId: string;
  teamId?: string;
  iterationId: string;
  iterationSource: 'argument' | 'current';
  iteration?: TeamIterationRef;
  userId: string;
  capacity: TeamMemberCapacity;
}

/**
 * Read the authenticated caller's capacity for a team iteration. When
 * `iterationId` is omitted, the team's current iteration is used.
 */
export async function getMyCapacity(
  ctx: ToolContext,
  options: GetMyCapacityOptions,
): Promise<GetMyCapacityResult> {
  const { projectId, teamId, organizationId } = options;
  const requestedIterationId =
    options.iterationId === undefined
      ? undefined
      : assertValidIterationId(options.iterationId);
  const teamContext: TeamContext = { project: projectId, team: teamId };

  try {
    const me = await resolveCurrentUserId(ctx, organizationId);
    const connection = await ctx.getWebApi(organizationId);
    const workApi = await connection.getWorkApi();

    let iterationId = requestedIterationId;
    let iteration: TeamIterationRef | undefined;
    if (iterationId === undefined) {
      iteration = resolveCurrentIteration(
        await workApi.getTeamIterations(teamContext, 'current'),
      );
      if (iteration === undefined) {
        throw new AzureDevOpsResourceNotFoundError(
          `No current iteration is configured for ${teamId ? `team '${teamId}'` : 'the default team'} in project '${projectId}'. Pass iterationId (see list_team_iterations) or assign one with assign_iteration.`,
        );
      }
      iterationId = iteration.id;
    }

    const capacity = await workApi.getCapacityWithIdentityRef(
      teamContext,
      iterationId,
      me.id,
    );
    if (!capacity) {
      throw new AzureDevOpsResourceNotFoundError(
        `No capacity found for user '${me.id}' in iteration '${iterationId}'`,
      );
    }

    return {
      projectId,
      teamId,
      iterationId,
      iterationSource:
        requestedIterationId === undefined ? 'current' : 'argument',
      iteration,
      userId: me.id,
      capacity: normalizeTeamMemberCapacity(capacity),
    };
  } catch (error) {
    mapWorkApiError(error, `getting your capacity in project '${projectId}'`);
  }
}
