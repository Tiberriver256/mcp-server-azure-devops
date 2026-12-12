import type { WebApi } from 'azure-devops-node-api';
import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import { normalizeBacklogLevels } from '../backlog-core.ts';
import type { BacklogLevel } from '../backlog-core.ts';
import { mapWorkApiError } from '../errors.ts';

export interface ListBacklogsOptions {
  readonly projectId: string;
  readonly teamId?: string;
}

export interface ListBacklogsResult {
  projectId: string;
  teamId?: string;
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
  const teamContext: TeamContext = { project: projectId, team: teamId };

  try {
    const workApi = await connection.getWorkApi();
    const backlogs = normalizeBacklogLevels(
      await workApi.getBacklogs(teamContext),
    );
    return { projectId, teamId, count: backlogs.length, backlogs };
  } catch (error) {
    mapWorkApiError(error, `listing backlogs in project '${projectId}'`);
  }
}
