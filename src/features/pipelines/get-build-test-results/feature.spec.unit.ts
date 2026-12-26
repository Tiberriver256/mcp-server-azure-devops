import assert from 'node:assert/strict';
import { beforeEach, describe, mock, test } from 'node:test';
import type { Mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import type {
  TestCaseResult,
  TestRun,
} from 'azure-devops-node-api/interfaces/TestInterfaces.js';
import {
  ResultDetails,
  TestOutcome,
} from 'azure-devops-node-api/interfaces/TestInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import {
  canSkipTestRun,
  computePerRunTopLimit,
  getBuildTestResults,
  resolveResultDetails,
  resolveTestOutcomes,
} from './feature.ts';
import { GetBuildTestResultsSchema } from './schema.ts';

type GetTestRunsFn = (
  project: string,
  buildUri?: string,
  owner?: string,
  tmiRunId?: string,
  planId?: number,
  includeRunDetails?: boolean,
  automated?: boolean,
  skip?: number,
  top?: number,
) => Promise<TestRun[] | null>;

type GetTestResultsFn = (
  project: string,
  runId: number,
  detailsToInclude?: ResultDetails,
  skip?: number,
  top?: number,
  outcomes?: TestOutcome[],
) => Promise<TestCaseResult[] | null>;

void describe('getBuildTestResults unit', () => {
  let mockConnection: WebApi;
  let mockGetTestApi: Mock<() => Promise<unknown>>;
  let mockGetTestRuns: Mock<GetTestRunsFn>;
  let mockGetTestResults: Mock<GetTestResultsFn>;

  beforeEach(() => {
    mockGetTestRuns = mock.fn<GetTestRunsFn>(() =>
      Promise.reject(new Error('Unexpected getTestRuns call')),
    );
    mockGetTestResults = mock.fn<GetTestResultsFn>(() =>
      Promise.reject(new Error('Unexpected getTestResults call')),
    );

    const mockTestApi = {
      getTestRuns: mockGetTestRuns,
      getTestResults: mockGetTestResults,
    };

    mockGetTestApi = mock.fn(() => Promise.resolve(mockTestApi));
    mockConnection = {
      serverUrl: 'https://dev.azure.com/testorg',
      getTestApi: mockGetTestApi,
    } as unknown as WebApi;
  });

  void test('fetches failure-focused results by default with run summary and extracted fields', async () => {
    const run: TestRun = {
      id: 700,
      name: 'Unit Tests',
      state: 'Completed',
      isAutomated: true,
      totalTests: 3,
      passedTests: 1,
      unanalyzedTests: 2,
      incompleteTests: 0,
      notApplicableTests: 0,
      startedDate: new Date('2026-11-25T05:02:00.000Z'),
      completedDate: new Date('2026-11-25T05:05:00.000Z'),
      url: 'https://dev.azure.com/testorg/DemoProject/_apis/test/Runs/700',
    };
    const results: TestCaseResult[] = [
      {
        id: 100000,
        testCaseTitle: 'should handle expired token',
        automatedTestName: 'Auth.TokenSpec.shouldHandleExpiredToken',
        automatedTestStorage: 'auth.spec.ts',
        outcome: 'Failed',
        errorMessage: 'Expected 401 but received 500',
        stackTrace: 'at AuthSpec (src/auth.spec.ts:42:11)',
        durationInMs: 125,
        failingSince: {
          date: new Date('2026-11-24T01:00:00.000Z'),
          build: { id: 499, number: '20261124.9' },
        },
        associatedBugs: [
          {
            id: '42',
            name: 'Bug 42',
            url: 'https://dev.azure.com/testorg/_apis/wit/workItems/42',
          },
        ],
      },
      {
        id: 100002,
        testCaseTitle: 'should timeout gracefully',
        automatedTestName: 'Net.TimeoutSpec.shouldTimeout',
        automatedTestStorage: 'net.spec.ts',
        outcome: 'Aborted',
        errorMessage: 'Test host aborted after 5000ms',
        stackTrace: undefined,
        durationInMs: 5000,
      },
    ];

    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve([run]));
    mockGetTestResults.mock.mockImplementation(() => Promise.resolve(results));

    const response = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
    });

    assert.strictEqual(mockGetTestRuns.mock.callCount(), 1);
    const runsArgs = mockGetTestRuns.mock.calls[0]?.arguments;
    assert.ok(runsArgs);
    assert.strictEqual(runsArgs[0], 'DemoProject');
    assert.strictEqual(runsArgs[1], 'vstfs:///Build/Build/500');
    assert.strictEqual(runsArgs[5], true);

    assert.strictEqual(mockGetTestResults.mock.callCount(), 1);
    const resultsArgs = mockGetTestResults.mock.calls[0]?.arguments;
    assert.ok(resultsArgs);
    assert.strictEqual(resultsArgs[0], 'DemoProject');
    assert.strictEqual(resultsArgs[1], 700);
    assert.strictEqual(resultsArgs[2], undefined);
    assert.strictEqual(resultsArgs[3], undefined);
    assert.strictEqual(resultsArgs[4], 101);
    assert.deepStrictEqual(resultsArgs[5], [
      TestOutcome.Failed,
      TestOutcome.Aborted,
      TestOutcome.Timeout,
      TestOutcome.Error,
    ]);

    assert.strictEqual(response.buildId, 500);
    assert.strictEqual(response.projectId, 'DemoProject');
    assert.deepStrictEqual(response.summary, {
      totalRuns: 1,
      totalTests: 3,
      passedTests: 1,
      failedTests: 2,
      incompleteTests: 0,
      notApplicableTests: 0,
    });
    assert.strictEqual(response.runs.length, 1);
    assert.strictEqual(response.runs[0]?.id, 700);
    assert.strictEqual(response.runs[0]?.failedTests, 2);
    assert.strictEqual(response.results.length, 2);
    assert.strictEqual(
      response.results[0]?.automatedTestName,
      'Auth.TokenSpec.shouldHandleExpiredToken',
    );
    assert.strictEqual(
      response.results[0]?.errorMessage,
      'Expected 401 but received 500',
    );
    assert.strictEqual(
      response.results[0]?.stackTrace,
      'at AuthSpec (src/auth.spec.ts:42:11)',
    );
    assert.deepStrictEqual(response.results[0]?.failingSince, {
      date: '2026-11-24T01:00:00.000Z',
      build: { id: 499, number: '20261124.9' },
    });
    assert.deepStrictEqual(response.results[0]?.associatedBugs, [
      {
        id: '42',
        name: 'Bug 42',
        url: 'https://dev.azure.com/testorg/_apis/wit/workItems/42',
      },
    ]);
    assert.strictEqual(response.truncated, false);
  });

  void test('returns clean empty summary when build has zero test runs', async () => {
    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve([]));

    const response = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 501,
    });

    assert.strictEqual(mockGetTestResults.mock.callCount(), 0);
    assert.deepStrictEqual(response, {
      buildId: 501,
      projectId: 'DemoProject',
      summary: {
        totalRuns: 0,
        totalTests: 0,
        passedTests: 0,
        failedTests: 0,
        incompleteTests: 0,
        notApplicableTests: 0,
      },
      runs: [],
      results: [],
      truncated: false,
    });
  });

  void test('supports explicit outcomes array and outcomes="all"', async () => {
    const run: TestRun = {
      id: 701,
      name: 'Smoke',
      isAutomated: true,
      totalTests: 2,
      passedTests: 2,
      url: 'https://dev.azure.com/testorg/DemoProject/_apis/test/Runs/701',
    };
    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve([run]));
    mockGetTestResults.mock.mockImplementation(() => Promise.resolve([]));

    await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      outcomes: ['Passed', 3],
    });

    assert.deepStrictEqual(mockGetTestResults.mock.calls[0]?.arguments[5], [
      TestOutcome.Passed,
      TestOutcome.Failed,
    ]);

    await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      outcomes: 'all',
    });

    assert.strictEqual(
      mockGetTestResults.mock.calls[1]?.arguments[5],
      undefined,
    );
  });

  void test('clamps per-run $top to <= 200 when detailsToInclude is non-None and <= 1000 otherwise', async () => {
    const run: TestRun = {
      id: 702,
      name: 'Integration',
      isAutomated: true,
      totalTests: 300,
      passedTests: 50,
      unanalyzedTests: 250,
      url: 'https://dev.azure.com/testorg/DemoProject/_apis/test/Runs/702',
    };
    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve([run]));
    mockGetTestResults.mock.mockImplementation(() => Promise.resolve([]));

    await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      detailsToInclude: 'SubResults',
      maxResults: 250,
    });

    const argsWithDetails = mockGetTestResults.mock.calls[0]?.arguments;
    assert.strictEqual(argsWithDetails?.[2], ResultDetails.SubResults);
    assert.strictEqual(argsWithDetails?.[4], 200);

    await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      detailsToInclude: 'None',
      maxResults: 1000,
    });

    const argsWithoutDetails = mockGetTestResults.mock.calls[1]?.arguments;
    assert.strictEqual(argsWithoutDetails?.[2], undefined);
    assert.strictEqual(argsWithoutDetails?.[4], 1000);
  });

  void test('caps total returned results across multiple runs with bounded concurrency and sets truncated=true', async () => {
    const runs: TestRun[] = Array.from({ length: 6 }, (_, i) => ({
      id: 800 + i,
      name: `Run ${i + 1}`,
      isAutomated: true,
      totalTests: 5,
      passedTests: 3,
      runStatistics: [
        { state: 'Completed', outcome: 'Passed', count: 3 },
        { state: 'Completed', outcome: 'Failed', count: 2 },
      ],
      url: `https://dev.azure.com/testorg/DemoProject/_apis/test/Runs/${800 + i}`,
    }));

    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve(runs));

    let inFlight = 0;
    let maxInFlight = 0;
    mockGetTestResults.mock.mockImplementation(async (_project, runId) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5);
      });
      inFlight -= 1;
      return [
        {
          id: runId * 10 + 1,
          testCaseTitle: `Fail A (${runId})`,
          outcome: 'Failed',
        },
        {
          id: runId * 10 + 2,
          testCaseTitle: `Fail B (${runId})`,
          outcome: 'Failed',
        },
      ];
    });

    const response = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      maxResults: 5,
    });

    assert.ok(
      maxInFlight <= 5,
      `Expected concurrency <= 5, got ${maxInFlight}`,
    );
    assert.strictEqual(response.summary.totalRuns, 6);
    assert.strictEqual(response.summary.totalTests, 30);
    assert.strictEqual(response.summary.passedTests, 18);
    assert.strictEqual(response.summary.failedTests, 12);
    assert.strictEqual(response.results.length, 5);
    assert.strictEqual(response.truncated, true);
    // Preserves run order
    assert.strictEqual(response.results[0]?.runId, 800);
    assert.strictEqual(response.results[2]?.runId, 801);
  });

  const makeRun = (
    overrides: Partial<TestRun> & { id: number; name: string },
  ): TestRun => ({
    isAutomated: true,
    url: `https://dev.azure.com/testorg/DemoProject/_apis/test/Runs/${overrides.id}`,
    ...overrides,
  });

  void test('skips zero-match runs based on summary counts while preserving full run summaries and order', async () => {
    const runs: TestRun[] = [
      makeRun({
        id: 900,
        name: 'Empty Run',
        totalTests: 0,
      }),
      makeRun({
        id: 901,
        name: 'All Passed via runStatistics',
        totalTests: 4,
        passedTests: 4,
        runStatistics: [{ state: 'Completed', outcome: 'Passed', count: 4 }],
      }),
      makeRun({
        id: 902,
        name: 'Failing Run 1',
        totalTests: 3,
        passedTests: 2,
        runStatistics: [
          { state: 'Completed', outcome: 'Passed', count: 2 },
          { state: 'Completed', outcome: 'Failed', count: 1 },
        ],
      }),
      makeRun({
        id: 903,
        name: 'All Passed via top-level counts',
        totalTests: 5,
        passedTests: 4,
        notApplicableTests: 1,
      }),
      makeRun({
        id: 904,
        name: 'Explicit Zero Failures',
        totalTests: 3,
        passedTests: 2,
        incompleteTests: 1,
        ...({ failedTests: 0 } as Partial<TestRun>),
      }),
      makeRun({
        id: 905,
        name: 'Failing Run 2',
        totalTests: 2,
        passedTests: 1,
        unanalyzedTests: 1,
      }),
    ];

    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve(runs));
    mockGetTestResults.mock.mockImplementation((_project, runId) =>
      Promise.resolve([
        {
          id: runId * 10 + 1,
          testCaseTitle: `Failure in ${runId}`,
          outcome: 'Failed',
        },
      ]),
    );

    const response = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      outcomes: ['Failed'],
      skip: 1,
    });

    // Only the 2 runs with potential Failed outcomes should be fetched (not all 6)
    assert.strictEqual(mockGetTestResults.mock.callCount(), 2);
    assert.deepStrictEqual(
      mockGetTestResults.mock.calls.map((c) => c.arguments[1]),
      [902, 905],
    );
    assert.deepStrictEqual(
      mockGetTestResults.mock.calls.map((c) => c.arguments[3]),
      [1, 1],
    );

    // Full summaries and runs list must still include all 6 runs
    assert.strictEqual(response.runs.length, 6);
    assert.strictEqual(response.summary.totalRuns, 6);
    assert.strictEqual(response.summary.totalTests, 17);
    assert.strictEqual(response.summary.passedTests, 13);
    assert.strictEqual(response.summary.failedTests, 2);
    assert.deepStrictEqual(
      response.results.map((r) => r.runId),
      [902, 905],
    );

    // With default failure outcomes (Failed, Aborted, Timeout, Error), run 904
    // has 1 unaccounted test (incompleteTests=1) and must not be skipped despite failedTests=0
    mockGetTestResults.mock.resetCalls();
    const defaultOutcomeResponse = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      skip: 1,
    });
    assert.strictEqual(mockGetTestResults.mock.callCount(), 3);
    assert.deepStrictEqual(
      mockGetTestResults.mock.calls.map((c) => c.arguments[1]),
      [902, 904, 905],
    );
    assert.deepStrictEqual(
      defaultOutcomeResponse.results.map((r) => r.runId),
      [902, 904, 905],
    );
    assert.strictEqual(response.truncated, false);
  });

  void test('fetches candidate runs in bounded waves, shrinks per-run $top, and stops once maxResults + 1 is collected', async () => {
    const runs: TestRun[] = Array.from({ length: 12 }, (_, i) =>
      makeRun({
        id: 1000 + i,
        name: `Run ${i + 1}`,
        totalTests: 5,
        passedTests: 3,
        runStatistics: [
          { state: 'Completed', outcome: 'Passed', count: 3 },
          { state: 'Completed', outcome: 'Failed', count: 2 },
        ],
      }),
    );

    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve(runs));

    // Wave 1 (runs 1000..1004): returns 3 total results (1 each for first 3, 0 for next 2)
    // Wave 2 (runs 1005..1009): returns 1 each (total 8 > 5), so Wave 3 (1010..1011) is never fetched
    mockGetTestResults.mock.mockImplementation((_project, runId) => {
      if (runId === 1003 || runId === 1004) {
        return Promise.resolve([]);
      }
      return Promise.resolve([
        {
          id: runId * 10 + 1,
          testCaseTitle: `Fail (${runId})`,
          outcome: 'Failed',
        },
      ]);
    });

    const response = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      maxResults: 5,
    });

    // Only 2 waves (10 calls) instead of all 12 runs
    assert.strictEqual(mockGetTestResults.mock.callCount(), 10);
    // Wave 1 requests $top = 5 + 1 = 6; Wave 2 requests $top = (5 - 3) + 1 = 3
    assert.deepStrictEqual(
      mockGetTestResults.mock.calls.slice(0, 5).map((c) => c.arguments[4]),
      [6, 6, 6, 6, 6],
    );
    assert.deepStrictEqual(
      mockGetTestResults.mock.calls.slice(5, 10).map((c) => c.arguments[4]),
      [3, 3, 3, 3, 3],
    );

    assert.strictEqual(response.runs.length, 12);
    assert.strictEqual(response.summary.totalRuns, 12);
    assert.strictEqual(response.results.length, 5);
    assert.deepStrictEqual(
      response.results.map((r) => r.runId),
      [1000, 1001, 1002, 1005, 1006],
    );
    assert.strictEqual(response.truncated, true);
  });

  void test('probes next wave with $top=1 on exact boundary when truncated is false, and stops early when truncated is true', async () => {
    const runs: TestRun[] = Array.from({ length: 7 }, (_, i) =>
      makeRun({
        id: 1100 + i,
        name: `Boundary Run ${i + 1}`,
        totalTests: 2,
        passedTests: 1,
        unanalyzedTests: 1,
      }),
    );

    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve(runs));

    // Case 1: Wave 1 returns exactly 5 results (1 each), Wave 2 returns [] -> truncated=false
    mockGetTestResults.mock.mockImplementation((_project, runId) => {
      if (runId < 1105) {
        return Promise.resolve([
          {
            id: runId * 10 + 1,
            testCaseTitle: `Fail (${runId})`,
            outcome: 'Failed',
          },
        ]);
      }
      return Promise.resolve([]);
    });

    const exactNoMore = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      maxResults: 5,
    });

    assert.strictEqual(mockGetTestResults.mock.callCount(), 7);
    assert.deepStrictEqual(
      mockGetTestResults.mock.calls.slice(0, 5).map((c) => c.arguments[4]),
      [6, 6, 6, 6, 6],
    );
    assert.deepStrictEqual(
      mockGetTestResults.mock.calls.slice(5, 7).map((c) => c.arguments[4]),
      [1, 1],
    );
    assert.strictEqual(exactNoMore.results.length, 5);
    assert.strictEqual(exactNoMore.truncated, false);

    // Case 2: Wave 1 returns exactly 5 results, Wave 2 returns 1 result on run 1105 -> truncated=true
    mockGetTestResults.mock.resetCalls();
    mockGetTestResults.mock.mockImplementation((_project, runId) => {
      if (runId <= 1105) {
        return Promise.resolve([
          {
            id: runId * 10 + 1,
            testCaseTitle: `Fail (${runId})`,
            outcome: 'Failed',
          },
        ]);
      }
      return Promise.resolve([]);
    });

    const exactHasMore = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      maxResults: 5,
    });

    assert.strictEqual(mockGetTestResults.mock.callCount(), 7);
    assert.deepStrictEqual(
      mockGetTestResults.mock.calls.slice(5, 7).map((c) => c.arguments[4]),
      [1, 1],
    );
    assert.strictEqual(exactHasMore.results.length, 5);
    assert.strictEqual(exactHasMore.truncated, true);

    // Case 3: truncated is already true (runs.length >= topRuns), so Wave 2 is skipped on exact boundary
    mockGetTestResults.mock.resetCalls();
    const alreadyTruncated = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
      maxResults: 5,
      topRuns: 7,
    });

    assert.strictEqual(mockGetTestResults.mock.callCount(), 5);
    assert.strictEqual(alreadyTruncated.results.length, 5);
    assert.strictEqual(alreadyTruncated.truncated, true);
  });

  void test('does not skip runs with missing, partial, or ambiguous statistics', async () => {
    const runs: TestRun[] = [
      makeRun({
        id: 1200,
        name: 'Missing Counts',
      }),
      makeRun({
        id: 1201,
        name: 'Partial runStatistics',
        totalTests: 5,
        runStatistics: [{ state: 'Completed', outcome: 'Passed', count: 3 }],
      }),
      makeRun({
        id: 1202,
        name: 'Unknown Outcome in runStatistics',
        totalTests: 3,
        runStatistics: [
          { state: 'Completed', outcome: 'Passed', count: 2 },
          { state: 'Completed', outcome: 'CustomFutureOutcome', count: 1 },
        ],
      }),
      makeRun({
        id: 1203,
        name: 'Analyzed Failures (unanalyzedTests=0)',
        totalTests: 4,
        passedTests: 2,
        unanalyzedTests: 0,
      }),
      makeRun({
        id: 1204,
        name: 'Incomplete Tests Present',
        totalTests: 4,
        passedTests: 3,
        incompleteTests: 1,
      }),
    ];

    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve(runs));
    mockGetTestResults.mock.mockImplementation((_project, runId) =>
      Promise.resolve([
        {
          id: runId * 10 + 1,
          testCaseTitle: `Fail (${runId})`,
          outcome: 'Failed',
        },
      ]),
    );

    const response = await getBuildTestResults(mockConnection, {
      projectId: 'DemoProject',
      runId: 500,
    });

    assert.strictEqual(mockGetTestResults.mock.callCount(), 5);
    assert.deepStrictEqual(
      response.results.map((r) => r.runId),
      [1200, 1201, 1202, 1203, 1204],
    );
  });

  void test('canSkipTestRun conservatively skips only proven zero-match runs', () => {
    const failureOutcomes = resolveTestOutcomes(undefined);
    const passedOnly = resolveTestOutcomes(['Passed']);
    const notApplicableOnly = resolveTestOutcomes(['NotApplicable']);
    const blockedOnly = resolveTestOutcomes(['Blocked']);

    // totalTests === 0 with no positive runStatistics skips for any filter including 'all'
    assert.strictEqual(
      canSkipTestRun(
        makeRun({ id: 1, name: 'Empty', totalTests: 0 }),
        undefined,
      ),
      true,
    );
    assert.strictEqual(
      canSkipTestRun(
        makeRun({
          id: 2,
          name: 'Contradictory Empty',
          totalTests: 0,
          runStatistics: [{ state: 'Completed', outcome: 'Failed', count: 1 }],
        }),
        failureOutcomes,
      ),
      false,
    );

    // Complete runStatistics with zero matching outcomes
    assert.strictEqual(
      canSkipTestRun(
        makeRun({
          id: 3,
          name: 'Complete Stats No Blocked',
          totalTests: 4,
          runStatistics: [
            { state: 'Completed', outcome: 'Passed', count: 3 },
            { state: 'Completed', outcome: 'Failed', count: 1 },
          ],
        }),
        blockedOnly,
      ),
      true,
    );

    // Complete runStatistics with positive match overrides contradictory top-level count
    assert.strictEqual(
      canSkipTestRun(
        makeRun({
          id: 4,
          name: 'Contradictory Stats',
          totalTests: 2,
          passedTests: 0,
          runStatistics: [{ state: 'Completed', outcome: 'Passed', count: 2 }],
        }),
        passedOnly,
      ),
      false,
    );

    // Explicit top-level counts for Passed-only and NotApplicable-only filters
    assert.strictEqual(
      canSkipTestRun(
        makeRun({ id: 5, name: 'Zero Passed', totalTests: 3, passedTests: 0 }),
        passedOnly,
      ),
      true,
    );
    assert.strictEqual(
      canSkipTestRun(
        makeRun({
          id: 6,
          name: 'Zero NotApplicable',
          totalTests: 3,
          notApplicableTests: 0,
        }),
        notApplicableOnly,
      ),
      true,
    );

    // Non-numeric or missing counts never skip
    assert.strictEqual(
      canSkipTestRun(
        makeRun({
          id: 7,
          name: 'NaN Total',
          totalTests: Number.NaN,
          passedTests: 0,
        }),
        failureOutcomes,
      ),
      false,
    );
    assert.strictEqual(
      canSkipTestRun(
        makeRun({
          id: 8,
          name: 'Non-empty All Outcomes',
          totalTests: 3,
          passedTests: 3,
        }),
        undefined,
      ),
      false,
    );

    // Explicit failedTests === 0 skips only when requesting Failed exclusively;
    // broader failure filters (Aborted, Timeout, Error) must not skip if unaccounted tests exist.
    const failedOnly = resolveTestOutcomes(['Failed']);
    const abortedOnly = resolveTestOutcomes(['Aborted']);
    const failedAndTimeout = resolveTestOutcomes(['Failed', 'Timeout']);
    const runWithUnaccountedOutcome = Object.assign(
      makeRun({
        id: 9,
        name: 'Zero Failed But Aborted Test Possible',
        totalTests: 5,
        passedTests: 4,
      }),
      { failedTests: 0 },
    );
    assert.strictEqual(
      canSkipTestRun(runWithUnaccountedOutcome, failedOnly),
      true,
    );
    assert.strictEqual(
      canSkipTestRun(runWithUnaccountedOutcome, failureOutcomes),
      false,
    );
    assert.strictEqual(
      canSkipTestRun(runWithUnaccountedOutcome, abortedOnly),
      false,
    );
    assert.strictEqual(
      canSkipTestRun(runWithUnaccountedOutcome, failedAndTimeout),
      false,
    );
    assert.strictEqual(
      canSkipTestRun(
        Object.assign(
          makeRun({
            id: 10,
            name: 'All Passed With Explicit Zero Failed',
            totalTests: 5,
            passedTests: 5,
          }),
          { failedTests: 0 },
        ),
        failureOutcomes,
      ),
      true,
    );
  });

  void test('throws AzureDevOpsResourceNotFoundError when getTestRuns returns null (404)', async () => {
    mockGetTestRuns.mock.mockImplementation(() => Promise.resolve(null));

    await assert.rejects(
      () =>
        getBuildTestResults(mockConnection, {
          projectId: 'DemoProject',
          runId: 999999,
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsResourceNotFoundError);
        assert.match(err.message, /999999/);
        return true;
      },
    );
  });

  void test('maps HTTP errors (401, 403, 404, 400, 500) to typed AzureDevOps errors', async () => {
    const cases = [
      {
        statusCode: 401,
        msg: 'Unauthorized',
        cls: AzureDevOpsAuthenticationError,
      },
      { statusCode: 403, msg: 'Forbidden', cls: AzureDevOpsPermissionError },
      {
        statusCode: 404,
        msg: 'Build 999 not found',
        cls: AzureDevOpsResourceNotFoundError,
      },
      { statusCode: 400, msg: 'Bad request', cls: AzureDevOpsValidationError },
      { statusCode: 500, msg: 'Server exploded', cls: AzureDevOpsError },
    ] as const;

    for (const c of cases) {
      const err = Object.assign(new Error(c.msg), { statusCode: c.statusCode });
      mockGetTestRuns.mock.mockImplementation(() => Promise.reject(err));

      await assert.rejects(
        () =>
          getBuildTestResults(mockConnection, {
            projectId: 'DemoProject',
            runId: 500,
          }),
        c.cls,
      );
    }
  });

  void test('validates outcomes, detailsToInclude, and maxResults boundaries via schema and helpers', () => {
    assert.throws(
      () => resolveTestOutcomes(['BogusOutcome']),
      AzureDevOpsValidationError,
    );
    assert.throws(() => resolveTestOutcomes([99]), AzureDevOpsValidationError);
    assert.throws(
      () => resolveResultDetails('UnknownDetail'),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(
      computePerRunTopLimit(250, ResultDetails.SubResults),
      200,
    );
    assert.strictEqual(computePerRunTopLimit(1500, ResultDetails.None), 1000);

    assert.strictEqual(
      GetBuildTestResultsSchema.safeParse({
        runId: 500,
        outcomes: ['BogusOutcome'],
      }).success,
      false,
    );
    assert.strictEqual(
      GetBuildTestResultsSchema.safeParse({
        runId: 500,
        maxResults: 1001,
      }).success,
      false,
    );
    assert.strictEqual(
      GetBuildTestResultsSchema.safeParse({
        pipelineName: 'CI-Main',
        buildNumber: '20261125.1',
        outcomes: ['Passed'],
        detailsToInclude: 'WorkItems',
        maxResults: 50,
      }).success,
      true,
    );
  });
});
