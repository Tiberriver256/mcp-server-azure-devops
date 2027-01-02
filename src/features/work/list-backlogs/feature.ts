import type { WebApi } from 'azure-devops-node-api';
import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import { normalizeBacklogLevels } from '../backlog-core.ts';
import type { BacklogLevel } from '../backlog-core.ts';
import { mapWorkApiError } from '../errors.ts';

export interface ListBacklogsOptions {
  readonly projectId: string;
  readonly teamId?: string | undefined;
}

export interface ListBacklogsResult {
  projectId: string;
  teamId?: string | undefined;
  count: number;
  backlogs: BacklogLevel[];
}

/**
 * List the backlog levels (Epic, Feature, Story, Task, and so on) configured
 * for a team, ordered from the highest rank down.
 */
export async function listBacklogs(
  connection: WebApi,
  options: ListBacklogsOptions,
): Promise<ListBacklogsResult> {
  const { projectId, teamId } = options;
  const teamContext: TeamContext = {
    project: projectId,
    ...(teamId !== undefined ? { team: teamId } : {}),
  };

  try {
    const workApi = await connection.getWorkApi();
    const rawBacklogs = await workApi.getBacklogs(teamContext);
    if (!rawBacklogs) {
      throw new AzureDevOpsResourceNotFoundError(
        teamId
          ? `Team '${teamId}' or project '${projectId}' not found`
          : `Project '${projectId}' not found`,
      );
    }
    const backlogs = normalizeBacklogLevels(rawBacklogs);
    return { projectId, teamId, count: backlogs.length, backlogs };
  } catch (error) {
    mapWorkApiError(error, `listing backlogs in project '${projectId}'`);
  }
}
