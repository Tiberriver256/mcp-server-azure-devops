import type { WebApi } from 'azure-devops-node-api';
import type { TeamContext } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import {
  normalizeReorderResults,
  validateReorderRequest,
} from '../backlog-core.ts';
import type { ReorderedWorkItem } from '../backlog-core.ts';
import { mapWorkApiError } from '../errors.ts';
import { assertValidIterationId } from '../get-iteration-work-items/feature.ts';

export interface ReorderBacklogWorkItemsOptions {
  readonly projectId: string;
  readonly teamId?: string | undefined;
  readonly ids: readonly number[];
  readonly previousId?: number | undefined;
  readonly nextId?: number | undefined;
  readonly iterationPath?: string | undefined;
  readonly iterationId?: string | undefined;
}

export interface ReorderBacklogWorkItemsResult {
  projectId: string;
  teamId?: string | undefined;
  scope: 'backlog' | 'iteration';
  iterationId?: string | undefined;
  count: number;
  results: ReorderedWorkItem[];
}

/**
 * Move work items within a team backlog, or within a sprint backlog when
 * `iterationId` is supplied.
 */
export async function reorderBacklogWorkItems(
  connection: WebApi,
  options: ReorderBacklogWorkItemsOptions,
): Promise<ReorderBacklogWorkItemsResult> {
  const { projectId, teamId } = options;
  const iterationId =
    options.iterationId === undefined
      ? undefined
      : assertValidIterationId(options.iterationId);
  const operation = validateReorderRequest(options);
  const teamContext: TeamContext = {
    project: projectId,
    ...(teamId !== undefined ? { team: teamId } : {}),
  };

  try {
    const workApi = await connection.getWorkApi();
    const raw =
      iterationId === undefined
        ? await workApi.reorderBacklogWorkItems(operation, teamContext)
        : await workApi.reorderIterationWorkItems(
            operation,
            teamContext,
            iterationId,
          );
    const results = normalizeReorderResults(raw);
    return {
      projectId,
      teamId,
      scope: iterationId === undefined ? 'backlog' : 'iteration',
      iterationId,
      count: results.length,
      results,
    };
  } catch (error) {
    mapWorkApiError(
      error,
      `reordering ${operation.ids.length} work item(s) in project '${projectId}'`,
    );
  }
}
