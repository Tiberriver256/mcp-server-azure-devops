import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import {
  buildPolicyArtifactId,
  mapEvaluationRecord,
  mapStatusRecord,
  parseNumeric,
} from './check-mapper.ts';
import type {
  PipelineReference,
  PullRequestChecksResult,
  PullRequestPolicyCheck,
  PullRequestStatusCheck,
} from './check-mapper.ts';

export { parseNumeric };
export type {
  PipelineReference,
  PullRequestChecksResult,
  PullRequestPolicyCheck,
  PullRequestStatusCheck,
};

export interface PullRequestChecksOptions {
  projectId: string;
  repositoryId: string;
  pullRequestId: number;
}

/**
 * Retrieve status checks and policy evaluations for a pull request.
 */
export async function getPullRequestChecks(
  connection: WebApi,
  options: PullRequestChecksOptions,
): Promise<PullRequestChecksResult> {
  try {
    const [gitApi, policyApi, projectId] = await Promise.all([
      connection.getGitApi(),
      connection.getPolicyApi(),
      resolveProjectId(connection, options.projectId),
    ]);

    const [statusRecords, evaluationRecords] = await Promise.all([
      gitApi.getPullRequestStatuses(
        options.repositoryId,
        options.pullRequestId,
        projectId,
      ),
      policyApi.getPolicyEvaluations(
        projectId,
        buildPolicyArtifactId(projectId, options.pullRequestId),
      ),
    ]);

    if (!statusRecords) {
      throw new AzureDevOpsResourceNotFoundError(
        `Pull request ${options.pullRequestId} or repository '${options.repositoryId}' not found in project '${options.projectId}'`,
      );
    }

    return {
      statuses: statusRecords.map(mapStatusRecord),
      policyEvaluations: (evaluationRecords ?? []).map(mapEvaluationRecord),
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to get pull request checks: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

const projectIdGuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const resolveProjectId = async (
  connection: WebApi,
  projectIdOrName: string,
): Promise<string> => {
  if (projectIdGuidPattern.test(projectIdOrName)) {
    return projectIdOrName;
  }

  const coreApi = await connection.getCoreApi();
  const project = await coreApi.getProject(projectIdOrName);

  if (!project?.id) {
    throw new AzureDevOpsResourceNotFoundError(
      `Project '${projectIdOrName}' not found`,
    );
  }

  return project.id;
};
