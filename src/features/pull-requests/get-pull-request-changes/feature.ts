import type { WebApi } from 'azure-devops-node-api';
import type { GitPullRequestIterationChanges } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type { PolicyEvaluationRecord } from 'azure-devops-node-api/interfaces/PolicyInterfaces.js';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { buildGitChangesDiffs } from '../../../shared/utils/git-diff.ts';

export interface PullRequestChangesOptions {
  projectId: string;
  repositoryId: string;
  pullRequestId: number;
}

export interface PullRequestChangesResponse {
  changes: GitPullRequestIterationChanges;
  evaluations: PolicyEvaluationRecord[];
  files: Array<{ path: string; patch: string }>;
  sourceRefName?: string;
  targetRefName?: string;
}

/**
 * Retrieve changes and policy evaluation status for a pull request with
 * bounded concurrency, size caps, and binary guards.
 */
export async function getPullRequestChanges(
  connection: WebApi,
  options: PullRequestChangesOptions,
  execution?: ToolExecutionOptions,
): Promise<PullRequestChangesResponse> {
  try {
    throwIfAborted(execution?.signal);
    const gitApi = await connection.getGitApi();
    throwIfAborted(execution?.signal);
    const [pullRequest, iterations] = await Promise.all([
      gitApi.getPullRequest(
        options.repositoryId,
        options.pullRequestId,
        options.projectId,
      ),
      gitApi.getPullRequestIterations(
        options.repositoryId,
        options.pullRequestId,
        options.projectId,
      ),
    ]);
    throwIfAborted(execution?.signal);
    if (!pullRequest || !iterations) {
      throw new AzureDevOpsResourceNotFoundError(
        `Pull request ${options.pullRequestId} or repository '${options.repositoryId}' not found in project '${options.projectId}'`,
      );
    }
    if (iterations.length === 0) {
      throw new AzureDevOpsError('No iterations found for pull request');
    }
    const latest = iterations[iterations.length - 1];
    if (latest?.id === undefined) {
      throw new AzureDevOpsError(
        'Latest pull request iteration is missing an ID',
      );
    }
    const latestIterationId = latest.id;

    // Policy evaluations require the project GUID in vstfs:///CodeReview/CodeReviewId/{projectGuid}/{prId}
    const projectGuid =
      pullRequest?.repository?.project?.id ?? options.projectId;
    const artifactId = `vstfs:///CodeReview/CodeReviewId/${projectGuid}/${options.pullRequestId}`;

    // Overlap iteration changes + blob diffing with policy evaluations to remove a serial RTT stage
    const changesAndDiffsPromise = (async () => {
      const changes = await gitApi.getPullRequestIterationChanges(
        options.repositoryId,
        options.pullRequestId,
        latestIterationId,
        options.projectId,
      );
      throwIfAborted(execution?.signal);
      const safeChanges: GitPullRequestIterationChanges = changes ?? {
        changeEntries: [],
      };
      const changeEntries = safeChanges.changeEntries ?? [];
      const files = await buildGitChangesDiffs(
        gitApi,
        options.repositoryId,
        options.projectId,
        changeEntries,
        execution?.signal !== undefined
          ? { signal: execution.signal }
          : undefined,
      );
      return { safeChanges, files };
    })();

    const evaluationsPromise = (async () => {
      const policyApi = await connection.getPolicyApi();
      throwIfAborted(execution?.signal);
      const evaluations = await policyApi.getPolicyEvaluations(
        options.projectId,
        artifactId,
      );
      return evaluations ?? [];
    })();

    const [{ safeChanges, files }, safeEvaluations] = await Promise.all([
      changesAndDiffsPromise,
      evaluationsPromise,
    ]);
    throwIfAborted(execution?.signal);

    return {
      changes: safeChanges,
      evaluations: safeEvaluations,
      files,
      ...(pullRequest.sourceRefName !== undefined
        ? { sourceRefName: pullRequest.sourceRefName }
        : {}),
      ...(pullRequest.targetRefName !== undefined
        ? { targetRefName: pullRequest.targetRefName }
        : {}),
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to get pull request changes: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
