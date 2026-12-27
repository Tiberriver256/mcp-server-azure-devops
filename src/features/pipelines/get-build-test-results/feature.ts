import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
  extractErrorStatusCode,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import { resolvePipelineProjectId } from '../helpers.ts';
import type {
  BuildTestResultsResponse,
  GetBuildTestResultsOptions,
} from '../types.ts';
import type { PerRunTestResults } from './test-results-aggregator.ts';
import {
  DEFAULT_FAILURE_OUTCOMES,
  DEFAULT_MAX_RESULTS,
  DEFAULT_TOP_RUNS,
  MAX_TOP_RUNS,
  MAX_TOP_WITHOUT_DETAILS,
  MAX_TOP_WITH_DETAILS,
  MAX_TOTAL_RESULTS,
  aggregateBuildTestResults,
  canSkipTestRun,
  computePerRunTopLimit,
  resolveResultDetails,
  resolveTestOutcomes,
  resolveTestResultsQueryOptions,
  summarizeTestRuns,
} from './test-results-aggregator.ts';

export {
  DEFAULT_FAILURE_OUTCOMES,
  DEFAULT_MAX_RESULTS,
  DEFAULT_TOP_RUNS,
  MAX_TOP_RUNS,
  MAX_TOP_WITHOUT_DETAILS,
  MAX_TOP_WITH_DETAILS,
  MAX_TOTAL_RESULTS,
  canSkipTestRun,
  computePerRunTopLimit,
  resolveResultDetails,
  resolveTestOutcomes,
};

const TEST_RESULTS_CONCURRENCY = 5;

/**
 * Retrieve test run summaries and filtered test results for a build/pipeline run
 * using the cross-platform Azure DevOps Test API (compatible with Server 2019 5.0+ and Services).
 */
export async function getBuildTestResults(
  connection: WebApi,
  options: GetBuildTestResultsOptions,
  execution?: ToolExecutionOptions,
): Promise<BuildTestResultsResponse> {
  const projectId = resolvePipelineProjectId(options.projectId);
  const buildId = options.runId;
  const query = resolveTestResultsQueryOptions(options);

  try {
    throwIfAborted(execution?.signal);
    const testApi = await connection.getTestApi();
    throwIfAborted(execution?.signal);
    const buildUri = `vstfs:///Build/Build/${buildId}`;

    const runs = await testApi.getTestRuns(
      projectId,
      buildUri,
      undefined,
      undefined,
      undefined,
      true,
      undefined,
      0,
      query.topRuns,
    );
    throwIfAborted(execution?.signal);

    // typed-rest-client resolves HTTP 404 Not Found to null instead of rejecting
    if (runs === null || runs === undefined) {
      throw new AzureDevOpsResourceNotFoundError(
        `Build ${buildId} not found in project '${projectId}'.`,
      );
    }

    const { validRuns, runSummaries, summary } = summarizeTestRuns(runs);

    if (validRuns.length === 0) {
      return {
        buildId,
        projectId,
        summary,
        runs: [],
        results: [],
        truncated: false,
      };
    }

    const candidateRuns = validRuns.filter(
      (run) => !canSkipTestRun(run, query.outcomeEnums),
    );

    const perRunResults: PerRunTestResults[] = [];
    let collectedCount = 0;
    let truncated = runs.length >= query.topRuns;

    for (
      let start = 0;
      start < candidateRuns.length;
      start += TEST_RESULTS_CONCURRENCY
    ) {
      throwIfAborted(execution?.signal);
      if (
        collectedCount > query.requestedMaxResults ||
        (collectedCount === query.requestedMaxResults && truncated)
      ) {
        break;
      }

      const remainingNeeded = Math.max(
        0,
        query.requestedMaxResults - collectedCount,
      );
      const wavePerRunTop = computePerRunTopLimit(
        remainingNeeded + 1,
        query.detailsEnum,
      );
      const waveRuns = candidateRuns.slice(
        start,
        start + TEST_RESULTS_CONCURRENCY,
      );

      const waveResults = await mapWithConcurrency(
        waveRuns,
        TEST_RESULTS_CONCURRENCY,
        async (run) => {
          throwIfAborted(execution?.signal);
          const fetched = await testApi.getTestResults(
            projectId,
            run.id,
            query.detailsArg,
            query.skipArg,
            wavePerRunTop,
            query.outcomeEnums,
          );
          throwIfAborted(execution?.signal);
          const list = Array.isArray(fetched) ? fetched : [];
          return {
            run,
            results: list,
            hitPerRunCap: list.length >= wavePerRunTop,
          };
        },
      );
      throwIfAborted(execution?.signal);

      for (const entry of waveResults) {
        perRunResults.push(entry);
        collectedCount += entry.results.length;
        if (entry.hitPerRunCap) {
          truncated = true;
        }
      }
    }

    return aggregateBuildTestResults({
      buildId,
      projectId,
      totalFetchedRuns: runs.length,
      topRuns: query.topRuns,
      requestedMaxResults: query.requestedMaxResults,
      runSummaries,
      summary,
      perRunResults,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

    const statusCode = extractErrorStatusCode(error);
    const message = error instanceof Error ? error.message : String(error);

    if (statusCode === 401 || /unauthorized|authentication/i.test(message)) {
      throw new AzureDevOpsAuthenticationError(
        `Failed to authenticate when fetching test results for build ${buildId}: ${message}`,
        { cause: error },
      );
    }

    if (statusCode === 403 || /forbidden|access denied/i.test(message)) {
      throw new AzureDevOpsPermissionError(
        `Permission denied when fetching test results for build ${buildId}: ${message}`,
        { cause: error },
      );
    }

    if (statusCode === 404 || /not found|does not exist/i.test(message)) {
      throw new AzureDevOpsResourceNotFoundError(
        `Build ${buildId} or project '${projectId}' not found: ${message}`,
        { cause: error },
      );
    }

    if (statusCode === 400) {
      throw new AzureDevOpsValidationError(
        `Invalid request while fetching test results for build ${buildId}: ${message}`,
        undefined,
        { cause: error },
      );
    }

    throw new AzureDevOpsError(
      `Failed to get test results for build ${buildId}: ${message}`,
      { cause: error },
    );
  }
}
