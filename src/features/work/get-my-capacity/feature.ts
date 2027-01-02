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
  readonly teamId?: string | undefined;
  readonly organizationId?: string | undefined;
  readonly iterationId?: string | undefined;
}

export interface GetMyCapacityResult {
  projectId: string;
  teamId?: string | undefined;
  iterationId: string;
  iterationSource: 'argument' | 'current';
  iteration?: TeamIterationRef | undefined;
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
  const teamContext: TeamContext = {
    project: projectId,
    ...(teamId !== undefined ? { team: teamId } : {}),
  };

  try {
    const [me, { workApi, iterationId, iteration }] = await Promise.all([
      resolveCurrentUserId(ctx, organizationId),
      (async () => {
        const connection = await ctx.getWebApi(organizationId);
        const api = await connection.getWorkApi();

        if (requestedIterationId !== undefined) {
          return {
            workApi: api,
            iterationId: requestedIterationId,
            iteration: undefined as TeamIterationRef | undefined,
          };
        }

        const current = resolveCurrentIteration(
          await api.getTeamIterations(teamContext, 'current'),
        );
        if (current === undefined) {
          throw new AzureDevOpsResourceNotFoundError(
            `No current iteration is configured for ${teamId ? `team '${teamId}'` : 'the default team'} in project '${projectId}'. Pass iterationId (see list_team_iterations) or assign one with assign_iteration.`,
          );
        }
        return {
          workApi: api,
          iterationId: current.id,
          iteration: current,
        };
      })(),
    ]);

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
