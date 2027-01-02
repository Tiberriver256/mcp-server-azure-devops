import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import {
  resolveCurrentUserId,
  resolveIdentityId,
} from '../../../shared/session/identity-resolver.ts';
import {
  normalizeTeamMemberCapacity,
  validateCapacityPatch,
} from '../capacity-core.ts';
import type {
  CapacityActivityInput,
  CapacityDayOffInput,
  TeamMemberCapacity,
} from '../capacity-core.ts';
import { mapWorkApiError } from '../errors.ts';
import { assertValidIterationId } from '../get-iteration-work-items/feature.ts';

export interface UpdateTeamCapacityOptions {
  readonly projectId: string;
  readonly teamId?: string | undefined;
  readonly organizationId?: string | undefined;
  readonly iterationId: string;
  readonly teamMemberId?: string | undefined;
  readonly activities?: readonly CapacityActivityInput[] | undefined;
  readonly daysOff?: readonly CapacityDayOffInput[] | undefined;
}

export interface UpdateTeamCapacityResult {
  projectId: string;
  teamId?: string | undefined;
  iterationId: string;
  teamMemberId: string;
  capacity: TeamMemberCapacity;
}

/**
 * Replace one team member's activities and/or days off for an iteration. The
 * member defaults to the authenticated caller.
 */
export async function updateTeamCapacity(
  ctx: ToolContext,
  options: UpdateTeamCapacityOptions,
): Promise<UpdateTeamCapacityResult> {
  const { projectId, teamId, organizationId } = options;
  const iterationId = assertValidIterationId(options.iterationId);
  const patch = validateCapacityPatch(options);
  const teamContext: TeamContext = {
    project: projectId,
    ...(teamId !== undefined ? { team: teamId } : {}),
  };

  try {
    const member =
      options.teamMemberId === undefined
        ? await resolveCurrentUserId(ctx, organizationId)
        : await resolveIdentityId(ctx, options.teamMemberId, organizationId);
    const connection = await ctx.getWebApi(organizationId);
    const workApi = await connection.getWorkApi();
    const updated = await workApi.updateCapacityWithIdentityRef(
      patch,
      teamContext,
      iterationId,
      member.id,
    );
    if (!updated) {
      throw new AzureDevOpsResourceNotFoundError(
        `Capacity update for member '${member.id}' in iteration '${iterationId}' returned no result`,
      );
    }
    return {
      projectId,
      teamId,
      iterationId,
      teamMemberId: member.id,
      capacity: normalizeTeamMemberCapacity(updated),
    };
  } catch (error) {
    mapWorkApiError(
      error,
      `updating capacity for iteration '${iterationId}' in project '${projectId}'`,
    );
  }
}
