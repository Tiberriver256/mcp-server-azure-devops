import type {
  FailingSince,
  ResultDetails,
  ShallowReference,
  TestCaseResult,
  TestOutcome,
  TestRun,
} from 'azure-devops-node-api/interfaces/TestInterfaces.js';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import type {
  BuildTestResultBugReference,
  BuildTestResultFailingSince,
  BuildTestResultItem,
  BuildTestResultsResponse,
  BuildTestRunSummary,
  GetBuildTestResultsOptions,
  ResultDetailsName,
  TestOutcomeName,
} from '../types.ts';

export const DEFAULT_MAX_RESULTS = 100;
export const MAX_TOTAL_RESULTS = 1000;
export const MAX_TOP_WITHOUT_DETAILS = 1000;
export const MAX_TOP_WITH_DETAILS = 200;
export const DEFAULT_TOP_RUNS = 50;
export const MAX_TOP_RUNS = 200;

export const DEFAULT_FAILURE_OUTCOMES: readonly TestOutcomeName[] = [
  'Failed',
  'Aborted',
  'Timeout',
  'Error',
];

const TEST_OUTCOME = {
  Unspecified: 0,
  None: 1,
  Passed: 2,
  Failed: 3,
  Inconclusive: 4,
  Timeout: 5,
  Aborted: 6,
  Blocked: 7,
  NotExecuted: 8,
  Warning: 9,
  Error: 10,
  NotApplicable: 11,
  Paused: 12,
  InProgress: 13,
  NotImpacted: 14,
} as const;

const RESULT_DETAILS = {
  None: 0,
  Iterations: 1,
  WorkItems: 2,
  SubResults: 4,
  Point: 8,
} as const;

const TEST_OUTCOME_BY_LOWER_NAME: Readonly<Record<string, TestOutcome>> = {
  unspecified: TEST_OUTCOME.Unspecified,
  none: TEST_OUTCOME.None,
  passed: TEST_OUTCOME.Passed,
  failed: TEST_OUTCOME.Failed,
  inconclusive: TEST_OUTCOME.Inconclusive,
  timeout: TEST_OUTCOME.Timeout,
  aborted: TEST_OUTCOME.Aborted,
  blocked: TEST_OUTCOME.Blocked,
  notexecuted: TEST_OUTCOME.NotExecuted,
  warning: TEST_OUTCOME.Warning,
  error: TEST_OUTCOME.Error,
  notapplicable: TEST_OUTCOME.NotApplicable,
  paused: TEST_OUTCOME.Paused,
  inprogress: TEST_OUTCOME.InProgress,
  notimpacted: TEST_OUTCOME.NotImpacted,
};

const RESULT_DETAILS_BY_LOWER_NAME: Readonly<Record<string, ResultDetails>> = {
  none: RESULT_DETAILS.None,
  iterations: RESULT_DETAILS.Iterations,
  workitems: RESULT_DETAILS.WorkItems,
  subresults: RESULT_DETAILS.SubResults,
  point: RESULT_DETAILS.Point,
};

const FAILURE_STAT_OUTCOMES = new Set([
  'failed',
  'aborted',
  'timeout',
  'error',
]);

const FAILURE_OUTCOME_ENUMS = new Set<TestOutcome>([
  TEST_OUTCOME.Failed,
  TEST_OUTCOME.Aborted,
  TEST_OUTCOME.Timeout,
  TEST_OUTCOME.Error,
]);

export interface ResolvedTestResultsQueryOptions {
  outcomeEnums: TestOutcome[] | undefined;
  detailsEnum: ResultDetails;
  detailsArg: ResultDetails | undefined;
  requestedMaxResults: number;
  skip: number;
  skipArg: number | undefined;
  topRuns: number;
  effectivePerRunTop: number;
}

export interface SummarizedTestRuns {
  validRuns: TestRun[];
  runSummaries: BuildTestRunSummary[];
  summary: BuildTestResultsResponse['summary'];
}

export interface PerRunTestResults {
  run: TestRun;
  results: readonly TestCaseResult[];
  hitPerRunCap: boolean;
}

export interface AggregateBuildTestResultsInput {
  buildId: number;
  projectId: string;
  totalFetchedRuns: number;
  topRuns: number;
  requestedMaxResults: number;
  runSummaries: BuildTestRunSummary[];
  summary: BuildTestResultsResponse['summary'];
  perRunResults: readonly PerRunTestResults[];
}

function formatDateValue(value: Date | string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  if (typeof value === 'string') {
    return value;
  }
  return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
}

/**
 * Resolve user-supplied `outcomes` option into SDK `TestOutcome[]` values, or
 * `undefined` when `'all'` is requested (omits the `outcomes` filter query param).
 */
export function resolveTestOutcomes(
  outcomes?: 'all' | ReadonlyArray<TestOutcomeName | number | string>,
): TestOutcome[] | undefined {
  if (outcomes === 'all') {
    return undefined;
  }

  const input = outcomes ?? DEFAULT_FAILURE_OUTCOMES;
  if (input.length === 0) {
    throw new AzureDevOpsValidationError(
      'outcomes must contain at least one valid TestOutcome or be set to "all".',
    );
  }

  const resolved: TestOutcome[] = [];
  const seen = new Set<TestOutcome>();

  for (const item of input) {
    let mapped: TestOutcome | undefined;
    if (typeof item === 'number') {
      if (Number.isInteger(item) && item >= 0 && item <= 14) {
        mapped = item;
      }
    } else if (typeof item === 'string') {
      const normalized = item.trim().toLowerCase();
      mapped = TEST_OUTCOME_BY_LOWER_NAME[normalized];
    }

    if (mapped === undefined) {
      throw new AzureDevOpsValidationError(
        `Invalid test outcome "${String(item)}". Valid outcomes are: Unspecified, None, Passed, Failed, Inconclusive, Timeout, Aborted, Blocked, NotExecuted, Warning, Error, NotApplicable, Paused, InProgress, NotImpacted (or numeric codes 0-14), or "all".`,
      );
    }

    if (!seen.has(mapped)) {
      seen.add(mapped);
      resolved.push(mapped);
    }
  }

  return resolved;
}

/**
 * Resolve `detailsToInclude` string into SDK `ResultDetails` enum value.
 */
export function resolveResultDetails(
  detailsToInclude?: ResultDetailsName | string,
): ResultDetails {
  if (detailsToInclude === undefined) {
    return RESULT_DETAILS.None;
  }
  const normalized = detailsToInclude.trim().toLowerCase();
  const mapped = RESULT_DETAILS_BY_LOWER_NAME[normalized];
  if (mapped === undefined) {
    throw new AzureDevOpsValidationError(
      `Invalid detailsToInclude "${detailsToInclude}". Valid values are: None, Iterations, WorkItems, SubResults, Point.`,
    );
  }
  return mapped;
}

/**
 * Compute per-run `$top` cap honoring Azure DevOps REST API hard limits:
 * <= 200 when detailsToInclude is non-None; <= 1000 otherwise.
 */
export function computePerRunTopLimit(
  maxResults: number,
  details: ResultDetails,
): number {
  const apiCap =
    (details as number) !== RESULT_DETAILS.None
      ? MAX_TOP_WITH_DETAILS
      : MAX_TOP_WITHOUT_DETAILS;
  const clampedMaxResults = Math.min(
    Math.max(1, Math.floor(maxResults)),
    MAX_TOTAL_RESULTS,
  );
  return Math.min(clampedMaxResults, apiCap);
}

/**
 * Validate and resolve query parameters for fetching build test results,
 * using a +1 lookahead clamped by the per-run API cap to detect truncation accurately.
 */
export function resolveTestResultsQueryOptions(
  options: Pick<
    GetBuildTestResultsOptions,
    'outcomes' | 'detailsToInclude' | 'maxResults' | 'skip' | 'topRuns'
  >,
): ResolvedTestResultsQueryOptions {
  const outcomeEnums = resolveTestOutcomes(options.outcomes);
  const detailsEnum = resolveResultDetails(options.detailsToInclude);

  const requestedMaxResults = options.maxResults ?? DEFAULT_MAX_RESULTS;
  if (
    !Number.isInteger(requestedMaxResults) ||
    requestedMaxResults < 1 ||
    requestedMaxResults > MAX_TOTAL_RESULTS
  ) {
    throw new AzureDevOpsValidationError(
      `maxResults must be an integer between 1 and ${MAX_TOTAL_RESULTS}, received ${String(requestedMaxResults)}.`,
    );
  }

  const skip = options.skip ?? 0;
  if (!Number.isInteger(skip) || skip < 0) {
    throw new AzureDevOpsValidationError(
      `skip must be a non-negative integer, received ${String(skip)}.`,
    );
  }

  const topRuns = Math.min(
    Math.max(1, Math.floor(options.topRuns ?? DEFAULT_TOP_RUNS)),
    MAX_TOP_RUNS,
  );

  // Request up to maxResults + 1 when below the API cap so truncation is detected accurately
  // while strictly staying within the hard API $top ceiling (<= 200 with details, <= 1000 otherwise).
  const effectivePerRunTop = computePerRunTopLimit(
    requestedMaxResults + 1,
    detailsEnum,
  );
  const detailsArg =
    (detailsEnum as number) === RESULT_DETAILS.None ? undefined : detailsEnum;
  const skipArg = skip > 0 ? skip : undefined;

  return {
    outcomeEnums,
    detailsEnum,
    detailsArg,
    requestedMaxResults,
    skip,
    skipArg,
    topRuns,
    effectivePerRunTop,
  };
}

export function computeFailedTestsCount(run: TestRun): number {
  const explicitFailed = (run as TestRun & { failedTests?: unknown })
    .failedTests;
  if (typeof explicitFailed === 'number' && Number.isFinite(explicitFailed)) {
    return explicitFailed;
  }

  if (Array.isArray(run.runStatistics) && run.runStatistics.length > 0) {
    let failedFromStats = 0;
    for (const stat of run.runStatistics) {
      const outcome = stat.outcome?.toLowerCase();
      if (
        outcome &&
        FAILURE_STAT_OUTCOMES.has(outcome) &&
        typeof stat.count === 'number'
      ) {
        failedFromStats += stat.count;
      }
    }
    return failedFromStats;
  }

  if (
    typeof run.unanalyzedTests === 'number' &&
    Number.isFinite(run.unanalyzedTests)
  ) {
    return run.unanalyzedTests;
  }

  const total = run.totalTests ?? 0;
  const passed = run.passedTests ?? 0;
  const incomplete = run.incompleteTests ?? 0;
  const notApplicable = run.notApplicableTests ?? 0;
  return Math.max(0, total - passed - incomplete - notApplicable);
}

function isValidNonNegativeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function hasPositiveOrInvalidRunStatistics(run: TestRun): boolean {
  if (!Array.isArray(run.runStatistics)) {
    return false;
  }
  return run.runStatistics.some(
    (stat) => !stat || !isValidNonNegativeCount(stat.count) || stat.count > 0,
  );
}

/**
 * Conservatively determines whether a test run can be skipped because its
 * summary counts prove zero results matching `outcomeEnums`.
 *
 * Returns `false` whenever counts are missing, non-numeric, partial, or
 * ambiguous for the requested outcomes.
 */
export function canSkipTestRun(
  run: TestRun,
  outcomeEnums: readonly TestOutcome[] | undefined,
): boolean {
  if (isValidNonNegativeCount(run.totalTests) && run.totalTests === 0) {
    return !hasPositiveOrInvalidRunStatistics(run);
  }

  if (outcomeEnums === undefined || outcomeEnums.length === 0) {
    return false;
  }

  const requestedOutcomes = new Set<TestOutcome>(outcomeEnums);

  if (Array.isArray(run.runStatistics) && run.runStatistics.length > 0) {
    let allStatsValid = true;
    let statsTotal = 0;

    for (const stat of run.runStatistics) {
      if (
        !stat ||
        typeof stat.outcome !== 'string' ||
        !isValidNonNegativeCount(stat.count)
      ) {
        allStatsValid = false;
        continue;
      }

      const mapped =
        TEST_OUTCOME_BY_LOWER_NAME[stat.outcome.trim().toLowerCase()];
      if (mapped === undefined) {
        allStatsValid = false;
        continue;
      }

      if (requestedOutcomes.has(mapped) && stat.count > 0) {
        return false;
      }

      statsTotal += stat.count;
    }

    if (
      allStatsValid &&
      isValidNonNegativeCount(run.totalTests) &&
      statsTotal === run.totalTests
    ) {
      return true;
    }
  }

  if (
    requestedOutcomes.size === 1 &&
    requestedOutcomes.has(TEST_OUTCOME.Passed)
  ) {
    return isValidNonNegativeCount(run.passedTests) && run.passedTests === 0;
  }

  if (
    requestedOutcomes.size === 1 &&
    requestedOutcomes.has(TEST_OUTCOME.NotApplicable)
  ) {
    return (
      isValidNonNegativeCount(run.notApplicableTests) &&
      run.notApplicableTests === 0
    );
  }

  const isFailureOnlyFilter = [...requestedOutcomes].every((outcome) =>
    FAILURE_OUTCOME_ENUMS.has(outcome),
  );
  if (isFailureOnlyFilter) {
    if (
      requestedOutcomes.size === 1 &&
      requestedOutcomes.has(TEST_OUTCOME.Failed)
    ) {
      const explicitFailed = (run as TestRun & { failedTests?: unknown })
        .failedTests;
      if (explicitFailed !== undefined) {
        return isValidNonNegativeCount(explicitFailed) && explicitFailed === 0;
      }
    }

    if (isValidNonNegativeCount(run.totalTests)) {
      if (
        (run.passedTests !== undefined &&
          !isValidNonNegativeCount(run.passedTests)) ||
        (run.notApplicableTests !== undefined &&
          !isValidNonNegativeCount(run.notApplicableTests))
      ) {
        return false;
      }

      const hasExplicitNonFailureCount =
        run.passedTests !== undefined || run.notApplicableTests !== undefined;
      if (hasExplicitNonFailureCount) {
        const accountedNonFailures =
          (run.passedTests ?? 0) + (run.notApplicableTests ?? 0);
        if (accountedNonFailures >= run.totalTests) {
          return true;
        }
      }
    }
  }

  return false;
}

function summarizeTestRun(run: TestRun): BuildTestRunSummary {
  const summary: BuildTestRunSummary = {
    id: run.id,
    totalTests: run.totalTests ?? 0,
    passedTests: run.passedTests ?? 0,
    failedTests: computeFailedTestsCount(run),
    incompleteTests: run.incompleteTests ?? 0,
    notApplicableTests: run.notApplicableTests ?? 0,
  };

  if (run.name !== undefined) {
    summary.name = run.name;
  }
  if (run.state !== undefined) {
    summary.state = run.state;
  }
  if (typeof run.isAutomated === 'boolean') {
    summary.isAutomated = run.isAutomated;
  }
  const startedDate = formatDateValue(run.startedDate);
  if (startedDate !== undefined) {
    summary.startedDate = startedDate;
  }
  const completedDate = formatDateValue(run.completedDate);
  if (completedDate !== undefined) {
    summary.completedDate = completedDate;
  }
  if (run.url !== undefined) {
    summary.url = run.url;
  }

  return summary;
}

export function summarizeTestRuns(
  runs: ReadonlyArray<TestRun | null | undefined>,
): SummarizedTestRuns {
  const validRuns = runs.filter(
    (run): run is TestRun => typeof run?.id === 'number',
  );
  const runSummaries = validRuns.map(summarizeTestRun);

  const summary = {
    totalRuns: runSummaries.length,
    totalTests: 0,
    passedTests: 0,
    failedTests: 0,
    incompleteTests: 0,
    notApplicableTests: 0,
  };

  for (const runSummary of runSummaries) {
    summary.totalTests += runSummary.totalTests;
    summary.passedTests += runSummary.passedTests;
    summary.failedTests += runSummary.failedTests;
    summary.incompleteTests += runSummary.incompleteTests;
    summary.notApplicableTests += runSummary.notApplicableTests;
  }

  return { validRuns, runSummaries, summary };
}

function mapFailingSince(
  failingSince: FailingSince | undefined,
): BuildTestResultFailingSince | undefined {
  if (!failingSince) {
    return undefined;
  }

  const mapped: BuildTestResultFailingSince = {};
  const date = formatDateValue(failingSince.date);
  if (date !== undefined) {
    mapped.date = date;
  }
  if (failingSince.build) {
    mapped.build = {
      ...(failingSince.build.id !== undefined
        ? { id: failingSince.build.id }
        : {}),
      ...(failingSince.build.number !== undefined
        ? { number: failingSince.build.number }
        : {}),
    };
  }
  if (failingSince.release) {
    mapped.release = {
      ...(failingSince.release.id !== undefined
        ? { id: failingSince.release.id }
        : {}),
      ...(failingSince.release.name !== undefined
        ? { name: failingSince.release.name }
        : {}),
    };
  }

  return Object.keys(mapped).length > 0 ? mapped : undefined;
}

function mapAssociatedBugs(
  bugs: ShallowReference[] | undefined,
): BuildTestResultBugReference[] | undefined {
  if (!Array.isArray(bugs) || bugs.length === 0) {
    return undefined;
  }
  return bugs.map((bug) => ({
    ...(bug.id !== undefined ? { id: bug.id } : {}),
    ...(bug.name !== undefined ? { name: bug.name } : {}),
    ...(bug.url !== undefined ? { url: bug.url } : {}),
  }));
}

export function extractTestResultItem(
  result: TestCaseResult,
  run: TestRun,
): BuildTestResultItem {
  const item: BuildTestResultItem = {
    runId: run.id,
  };

  if (result.id !== undefined) {
    item.id = result.id;
  }
  const runName = run.name ?? result.testRun?.name;
  if (runName !== undefined) {
    item.runName = runName;
  }
  if (result.testCaseTitle !== undefined && result.testCaseTitle !== null) {
    item.testCaseTitle = result.testCaseTitle;
  }
  if (
    result.automatedTestName !== undefined &&
    result.automatedTestName !== null
  ) {
    item.automatedTestName = result.automatedTestName;
  }
  if (
    result.automatedTestStorage !== undefined &&
    result.automatedTestStorage !== null
  ) {
    item.automatedTestStorage = result.automatedTestStorage;
  }
  if (result.outcome !== undefined && result.outcome !== null) {
    item.outcome = result.outcome;
  }
  if (result.errorMessage !== undefined && result.errorMessage !== null) {
    item.errorMessage = result.errorMessage;
  }
  if (result.stackTrace !== undefined && result.stackTrace !== null) {
    item.stackTrace = result.stackTrace;
  }
  if (typeof result.durationInMs === 'number') {
    item.durationInMs = result.durationInMs;
  }

  const failingSince = mapFailingSince(result.failingSince);
  if (failingSince !== undefined) {
    item.failingSince = failingSince;
  }

  const associatedBugs = mapAssociatedBugs(result.associatedBugs);
  if (associatedBugs !== undefined) {
    item.associatedBugs = associatedBugs;
  }

  return item;
}

export function aggregateBuildTestResults(
  input: AggregateBuildTestResultsInput,
): BuildTestResultsResponse {
  const {
    buildId,
    projectId,
    totalFetchedRuns,
    topRuns,
    requestedMaxResults,
    runSummaries,
    summary,
    perRunResults,
  } = input;

  const allItems: BuildTestResultItem[] = [];
  let truncated = totalFetchedRuns >= topRuns;

  for (const entry of perRunResults) {
    if (entry.hitPerRunCap) {
      truncated = true;
    }
    for (const result of entry.results) {
      if (allItems.length >= requestedMaxResults) {
        truncated = true;
        break;
      }
      allItems.push(extractTestResultItem(result, entry.run));
    }
    if (allItems.length >= requestedMaxResults && truncated) {
      break;
    }
  }

  return {
    buildId,
    projectId,
    summary,
    runs: runSummaries,
    results: allItems,
    truncated,
  };
}
