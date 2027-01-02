import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import type {
  GitBranchStats,
  GitItem,
  GitPullRequestStatus,
  GitRef,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  GitObjectType,
  GitStatusState,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type { PolicyEvaluationRecord } from 'azure-devops-node-api/interfaces/PolicyInterfaces.js';
import { PolicyEvaluationStatus } from 'azure-devops-node-api/interfaces/PolicyInterfaces.js';
import type { FileContainerItem } from 'azure-devops-node-api/interfaces/FileContainerInterfaces.js';
import {
  ContainerItemStatus,
  ContainerItemType,
} from 'azure-devops-node-api/interfaces/FileContainerInterfaces.js';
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
} from '../shared/errors/index.ts';
import {
  buildPolicyArtifactId,
  extractPipelineReferenceFromObject,
  mapEvaluationRecord,
  mapStatusRecord,
  mergePipelineReferences,
  parseIdFromUri,
  parseNumeric,
  parsePipelineReferenceFromUrl,
} from './pull-requests/get-pull-request-checks/check-mapper.ts';
import type { PipelineReference } from './pull-requests/get-pull-request-checks/check-mapper.ts';
import {
  MAX_TOP_WITHOUT_DETAILS,
  MAX_TOP_WITH_DETAILS,
  MAX_TOTAL_RESULTS,
  aggregateBuildTestResults,
  computeFailedTestsCount,
  computePerRunTopLimit,
  extractTestResultItem,
  resolveResultDetails,
  resolveTestOutcomes,
  resolveTestResultsQueryOptions,
  summarizeTestRuns,
} from './pipelines/get-build-test-results/test-results-aggregator.ts';
import {
  buildContainerPathCandidates,
  extractContainerInfo,
  makeRelativePath,
  mapBuildArtifact,
  mapContainerItems,
  mapZipArtifactEntries,
  mergeArtifactItemResults,
  normalizeArtifactPath,
  selectZipEntry,
} from './pipelines/artifact-mapping.ts';
import type {
  ArtifactItemsBatch,
  ArtifactZipEntry,
} from './pipelines/artifact-mapping.ts';
import type {
  PipelineRunArtifact,
  ResultDetailsName,
  TestOutcomeName,
} from './pipelines/types.ts';
import {
  buildListBranchesQuery,
  enrichBranchesWithStats,
  isLegacyRefsApiVersion,
  mapBranchRefs,
  normalizeBranchFilter,
  resolveRefsRequestUrl,
  stripLegacyPaginationParams,
} from './repositories/list-branches/branch-query.ts';
import {
  appendFormattedTree,
  buildFullRepositoryTree,
  compareGitItems,
  createTreeStructure,
  formatRepositoryTree,
  processTreeLevel,
} from './repositories/get-all-repositories-tree/tree-builder.ts';
import {
  collectReviewerEntries,
  finalizeReviewerMutationResults,
} from './pull-requests/manage-pull-request-reviewers/feature.ts';
import type {
  ReviewerInput,
  ReviewerMutationResult,
} from './pull-requests/types.ts';
import {
  buildCreateTestCasePatch,
  wrapSuiteAttachFailure,
} from './test-plans/test-cases/feature.ts';
import { formatTestStepsXml } from './test-plans/helpers.ts';
import { compileAnalyticsMetricPreset } from './analytics/get-analytics-metrics/metric-presets.ts';
import { validateAnalyticsQuery } from './analytics/odata-guardrails.ts';
import type { GetAnalyticsMetricsInput } from './analytics/schemas.ts';
import {
  applyStagedChange,
  finalizeStagedChanges,
  getRequiredHeadFetch,
  normalizeRepoPathKey,
  parseCommitChange,
  planCommitHeadFetches,
  stageCommitChanges,
} from './repositories/create-commit/commit-staging.ts';
import type {
  HeadFileSnapshot,
  PlannedCommitChange,
  StagedFileState,
} from './repositories/create-commit/commit-staging.ts';
import type { FileChange } from './repositories/types.ts';
import { mapWorkApiError } from './work/errors.ts';
import {
  buildRequestUrl,
  extractETag,
  extractHeader,
  extractRawETag,
  isSameOrigin,
  parseRetryAfterValue,
  sanitizeUrlForError,
} from '../shared/http/http-primitives.ts';
import {
  compileHostOriginPolicy,
  normalizeClientIp,
  normalizeTrustedProxies,
  parseIpAddress,
  resolveClientRateLimitKeyFromParts,
  timingSafeTokenEqual,
  validateHostAndOriginHeaders,
  validateHttpServerSecurityConfig,
  verifyHttpBearerAuthHeaders,
} from '../transport/http-security-policy.ts';

const segArb = fc.stringMatching(/^[a-zA-Z0-9._-]{1,12}$/);
const dirSegArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,10}$/);
const positiveIntArb = fc.integer({ min: 1, max: 1_000_000 });

const pipelineRefArb: fc.Arbitrary<PipelineReference | undefined> = fc.option(
  fc
    .record(
      {
        pipelineId: fc.option(positiveIntArb, { nil: undefined }),
        definitionId: fc.option(positiveIntArb, { nil: undefined }),
        runId: fc.option(positiveIntArb, { nil: undefined }),
        buildId: fc.option(positiveIntArb, { nil: undefined }),
        displayName: fc.option(segArb, { nil: undefined }),
        targetUrl: fc.option(
          segArb.map((s) => `https://dev.azure.com/org/${s}`),
          { nil: undefined },
        ),
      },
      { requiredKeys: [] },
    )
    .map((rec): PipelineReference => ({
      ...(rec.pipelineId !== undefined ? { pipelineId: rec.pipelineId } : {}),
      ...(rec.definitionId !== undefined
        ? { definitionId: rec.definitionId }
        : {}),
      ...(rec.runId !== undefined ? { runId: rec.runId } : {}),
      ...(rec.buildId !== undefined ? { buildId: rec.buildId } : {}),
      ...(rec.displayName !== undefined
        ? { displayName: rec.displayName }
        : {}),
      ...(rec.targetUrl !== undefined ? { targetUrl: rec.targetUrl } : {}),
    })),
  { nil: undefined },
);

void describe('pure core 1: pull-requests check-mapper properties', () => {
  void it('buildPolicyArtifactId formats exact VSTFS CodeReviewId URI and parseIdFromUri recovers trailing integer', async () => {
    await fc.assert(
      fc.property(segArb, positiveIntArb, (projectId, prId) => {
        const uri = buildPolicyArtifactId(projectId, prId);
        assert.strictEqual(
          uri,
          `vstfs:///CodeReview/CodeReviewId/${projectId}/${prId}`,
        );
        assert.strictEqual(parseIdFromUri(uri), prId);
      }),
      { numRuns: 100 },
    );
  });

  void it('parseNumeric handles finite numbers & numeric strings and rejects NaN/Infinity/blank', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: -1_000_000, max: 1_000_000 }), (n) => {
        assert.strictEqual(parseNumeric(n), n);
        assert.strictEqual(parseNumeric(`  ${n}  `), n);
      }),
      { numRuns: 100 },
    );

    for (const bad of [Number.NaN, Infinity, -Infinity, '', '   ', null, {}]) {
      assert.strictEqual(parseNumeric(bad), undefined);
    }
  });

  void it('parsePipelineReferenceFromUrl enforces query precedence, pathname branches, and malformed URL fallback', async () => {
    await fc.assert(
      fc.property(
        positiveIntArb,
        positiveIntArb,
        positiveIntArb,
        positiveIntArb,
        positiveIntArb,
        (pipelineId, defId, buildDefId, runId, buildId) => {
          const urlWithBoth = `https://dev.azure.com/org/proj/_build/results?pipelineId=${pipelineId}&definitionId=${defId}&buildDefinitionId=${buildDefId}&runId=${runId}&buildId=${buildId}`;
          const parsedBoth = parsePipelineReferenceFromUrl(urlWithBoth);
          assert.strictEqual(parsedBoth?.pipelineId, pipelineId);
          assert.strictEqual(parsedBoth?.definitionId, defId);
          assert.strictEqual(parsedBoth?.runId, runId);
          assert.strictEqual(parsedBoth?.buildId, buildId);
          assert.strictEqual(parsedBoth?.targetUrl, urlWithBoth);

          const urlFallbacks = `https://dev.azure.com/org/proj/_build/results?buildDefinitionId=${buildDefId}&buildId=${buildId}`;
          const parsedFallback = parsePipelineReferenceFromUrl(urlFallbacks);
          assert.strictEqual(parsedFallback?.definitionId, buildDefId);
          assert.strictEqual(parsedFallback?.buildId, buildId);
          assert.strictEqual(parsedFallback?.runId, buildId);

          // Pathname branch: /pipelines/:id/runs/:runId
          const pipeRunUrl = `https://dev.azure.com/org/proj/_apis/pipelines/${pipelineId}/runs/${runId}`;
          const parsedPipeRun = parsePipelineReferenceFromUrl(pipeRunUrl);
          assert.strictEqual(parsedPipeRun?.pipelineId, pipelineId);
          assert.strictEqual(parsedPipeRun?.runId, runId);
          assert.strictEqual(parsedPipeRun?.targetUrl, pipeRunUrl);

          // Pathname branch: /build/definition/:id
          const buildDefUrl = `https://dev.azure.com/org/proj/_apis/build/definition/${defId}`;
          const parsedBuildDef = parsePipelineReferenceFromUrl(buildDefUrl);
          assert.strictEqual(parsedBuildDef?.definitionId, defId);

          // Pathname branch: /Build/Build/:id
          const buildUriUrl = `https://dev.azure.com/org/proj/Build/Build/${buildId}`;
          const parsedBuildUri = parsePipelineReferenceFromUrl(buildUriUrl);
          assert.strictEqual(parsedBuildUri?.buildId, buildId);
          assert.strictEqual(parsedBuildUri?.runId, buildId);
        },
      ),
      { numRuns: 100 },
    );

    assert.strictEqual(parsePipelineReferenceFromUrl(undefined), undefined);
    assert.strictEqual(parsePipelineReferenceFromUrl(''), undefined);
    for (const malformed of [
      'not-a-valid-url',
      '://missing-scheme',
      'http://[invalid',
    ]) {
      assert.deepStrictEqual(parsePipelineReferenceFromUrl(malformed), {
        targetUrl: malformed,
      });
    }
  });

  void it('extractPipelineReferenceFromObject enforces direct field precedence over nested and URL fallbacks', async () => {
    await fc.assert(
      fc.property(
        positiveIntArb,
        positiveIntArb,
        positiveIntArb,
        positiveIntArb,
        segArb,
        segArb,
        (a, b, c, d, primaryName, fallbackName) => {
          // Top-level explicit fields beat nested objects, aliases, URIs, and URL params
          const full = extractPipelineReferenceFromObject({
            pipelineId: a,
            pipeline: { id: a + 1 },
            definitionId: b,
            buildDefinitionId: b + 1,
            pipelineDefinitionId: b + 2,
            definition: { id: b + 3 },
            runId: c,
            buildId: d,
            stageRunId: c + 1,
            jobRunId: c + 2,
            planId: c + 3,
            build: { id: d + 1 },
            buildUri: `vstfs:///Build/Build/${d + 2}`,
            displayName: primaryName,
            name: fallbackName,
            targetUrl: `https://dev.azure.com/org/proj/_apis/pipelines/${a + 9}/runs/${c + 9}`,
            url: 'https://dev.azure.com/org/proj/ignored-url',
            href: 'https://dev.azure.com/org/proj/ignored-href',
          });
          assert.strictEqual(full?.pipelineId, a);
          assert.strictEqual(full?.definitionId, b);
          assert.strictEqual(full?.runId, c);
          assert.strictEqual(full?.buildId, d);
          assert.strictEqual(full?.displayName, primaryName);
          assert.strictEqual(
            full?.targetUrl,
            `https://dev.azure.com/org/proj/_apis/pipelines/${a + 9}/runs/${c + 9}`,
          );

          // Fallbacks: pipeline.id, pipelineDefinitionId, stageRunId, uri, name, href
          const fallback = extractPipelineReferenceFromObject({
            pipeline: { id: a },
            pipelineDefinitionId: b,
            stageRunId: c,
            uri: `vstfs:///Build/Build/${d}`,
            name: fallbackName,
            href: `https://dev.azure.com/org/proj/_build/results?definitionId=${b + 5}`,
          });
          assert.strictEqual(fallback?.pipelineId, a);
          assert.strictEqual(fallback?.definitionId, b);
          assert.strictEqual(fallback?.runId, c);
          assert.strictEqual(fallback?.buildId, d);
          assert.strictEqual(fallback?.displayName, fallbackName);
          assert.strictEqual(
            fallback?.targetUrl,
            `https://dev.azure.com/org/proj/_build/results?definitionId=${b + 5}`,
          );

          // buildId fills runId when runId/stageRunId/jobRunId/planId are absent
          const buildOnly = extractPipelineReferenceFromObject({
            build: { id: d },
            definition: { id: b },
          });
          assert.strictEqual(buildOnly?.buildId, d);
          assert.strictEqual(buildOnly?.runId, d);
          assert.strictEqual(buildOnly?.definitionId, b);
        },
      ),
      { numRuns: 100 },
    );

    assert.strictEqual(extractPipelineReferenceFromObject(null), undefined);
    assert.strictEqual(extractPipelineReferenceFromObject('raw'), undefined);
    assert.strictEqual(extractPipelineReferenceFromObject({}), undefined);
  });

  void it('mergePipelineReferences is associative with left-most defined precedence', async () => {
    await fc.assert(
      fc.property(pipelineRefArb, pipelineRefArb, pipelineRefArb, (a, b, c) => {
        const left = mergePipelineReferences(mergePipelineReferences(a, b), c);
        const right = mergePipelineReferences(a, mergePipelineReferences(b, c));
        const flat = mergePipelineReferences(a, b, c);
        assert.deepStrictEqual(left, flat);
        assert.deepStrictEqual(right, flat);
      }),
      { numRuns: 150 },
    );
  });

  void it('mapStatusRecord preserves targetUrl > context > properties precedence and maps every SDK GitStatusState to its camelCase name', async () => {
    const expectedGitStatusNames: ReadonlyArray<
      readonly [GitStatusState, string]
    > = [
      [GitStatusState.NotSet, 'notSet'],
      [GitStatusState.Pending, 'pending'],
      [GitStatusState.Succeeded, 'succeeded'],
      [GitStatusState.Failed, 'failed'],
      [GitStatusState.Error, 'error'],
      [GitStatusState.NotApplicable, 'notApplicable'],
      [GitStatusState.PartiallySucceeded, 'partiallySucceeded'],
    ];
    const sdkNumericStateCount = Object.values(GitStatusState).filter(
      (v) => typeof v === 'number',
    ).length;
    assert.strictEqual(expectedGitStatusNames.length, sdkNumericStateCount);

    await fc.assert(
      fc.property(
        fc.constantFrom(...expectedGitStatusNames),
        positiveIntArb,
        positiveIntArb,
        positiveIntArb,
        (
          [stateCode, expectedStateName],
          urlBuildId,
          ctxBuildId,
          propBuildId,
        ) => {
          const status: GitPullRequestStatus = {
            id: 1,
            state: stateCode,
            targetUrl: `https://dev.azure.com/org/proj/_build/results?buildId=${urlBuildId}`,
            context: {
              name: 'CI',
              genre: 'ci',
              buildId: ctxBuildId,
              definitionId: ctxBuildId + 1,
            } as unknown as NonNullable<GitPullRequestStatus['context']>,
            properties: {
              buildId: propBuildId,
              definitionId: propBuildId + 1,
              pipelineId: propBuildId + 2,
            },
          };

          const mapped = mapStatusRecord(status);
          assert.strictEqual(mapped.state, expectedStateName);
          assert.strictEqual(mapped.pipeline?.buildId, urlBuildId);
          assert.strictEqual(mapped.pipeline?.definitionId, ctxBuildId + 1);
          assert.strictEqual(mapped.pipeline?.pipelineId, propBuildId + 2);
        },
      ),
      { numRuns: 100 },
    );

    assert.strictEqual(mapStatusRecord({ id: 2 }).state, 'unknown');
    assert.strictEqual(
      mapStatusRecord({ id: 3, state: 999 as GitStatusState }).state,
      'unknown',
    );
  });

  void it('mapEvaluationRecord preserves settings > context > URL precedence and maps every SDK PolicyEvaluationStatus to its camelCase name', async () => {
    const expectedPolicyStatusNames: ReadonlyArray<
      readonly [PolicyEvaluationStatus, string]
    > = [
      [PolicyEvaluationStatus.Queued, 'queued'],
      [PolicyEvaluationStatus.Running, 'running'],
      [PolicyEvaluationStatus.Approved, 'approved'],
      [PolicyEvaluationStatus.Rejected, 'rejected'],
      [PolicyEvaluationStatus.NotApplicable, 'notApplicable'],
      [PolicyEvaluationStatus.Broken, 'broken'],
    ];
    const sdkNumericPolicyCount = Object.values(PolicyEvaluationStatus).filter(
      (v) => typeof v === 'number',
    ).length;
    assert.strictEqual(expectedPolicyStatusNames.length, sdkNumericPolicyCount);

    await fc.assert(
      fc.property(
        fc.constantFrom(...expectedPolicyStatusNames),
        positiveIntArb,
        positiveIntArb,
        positiveIntArb,
        (
          [statusCode, expectedStatusName],
          settingsDefId,
          ctxDefId,
          ctxBuildId,
        ) => {
          const evaluation: PolicyEvaluationRecord = {
            evaluationId: 'eval-1',
            status: statusCode,
            configuration: {
              id: 7,
              isBlocking: true,
              isEnabled: true,
              settings: {
                buildDefinitionId: settingsDefId,
                displayName: 'Settings Name',
              },
            },
            context: {
              definitionId: ctxDefId,
              buildId: ctxBuildId,
              targetUrl: `https://dev.azure.com/org/proj/_build/results?definitionId=${ctxDefId + 99}&buildId=${ctxBuildId + 99}`,
            },
          };

          const mapped = mapEvaluationRecord(evaluation);
          assert.strictEqual(mapped.status, expectedStatusName);
          assert.strictEqual(mapped.pipeline?.definitionId, settingsDefId);
          assert.strictEqual(mapped.pipeline?.buildId, ctxBuildId);
          assert.strictEqual(mapped.displayName, 'Settings Name');
        },
      ),
      { numRuns: 100 },
    );

    assert.strictEqual(
      mapEvaluationRecord({ evaluationId: 'eval-missing' }).status,
      'unknown',
    );
    assert.strictEqual(
      mapEvaluationRecord({
        evaluationId: 'eval-out-of-range',
        status: 999 as PolicyEvaluationStatus,
      }).status,
      'unknown',
    );
  });
});

void describe('pure core 2: pipelines test-results-aggregator properties', () => {
  const outcomePairs: ReadonlyArray<readonly [TestOutcomeName, TestOutcome]> = [
    ['Unspecified', TestOutcome.Unspecified],
    ['None', TestOutcome.None],
    ['Passed', TestOutcome.Passed],
    ['Failed', TestOutcome.Failed],
    ['Inconclusive', TestOutcome.Inconclusive],
    ['Timeout', TestOutcome.Timeout],
    ['Aborted', TestOutcome.Aborted],
    ['Blocked', TestOutcome.Blocked],
    ['NotExecuted', TestOutcome.NotExecuted],
    ['Warning', TestOutcome.Warning],
    ['Error', TestOutcome.Error],
    ['NotApplicable', TestOutcome.NotApplicable],
    ['Paused', TestOutcome.Paused],
    ['InProgress', TestOutcome.InProgress],
    ['NotImpacted', TestOutcome.NotImpacted],
  ];

  const detailsPairs: ReadonlyArray<
    readonly [ResultDetailsName, ResultDetails]
  > = [
    ['None', ResultDetails.None],
    ['Iterations', ResultDetails.Iterations],
    ['WorkItems', ResultDetails.WorkItems],
    ['SubResults', ResultDetails.SubResults],
    ['Point', ResultDetails.Point],
  ];

  void it('resolveTestOutcomes deduplicates preserving first-seen order and matches SDK TestOutcome values', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...outcomePairs), {
          minLength: 1,
          maxLength: 12,
        }),
        (chosen) => {
          const mixedInput = chosen.map(([name, num], idx) =>
            idx % 2 === 0 ? `  ${name.toUpperCase()}  ` : num,
          );
          const resolved = resolveTestOutcomes(mixedInput);
          assert.ok(Array.isArray(resolved));

          const expectedUnique: TestOutcome[] = [];
          for (const [, num] of chosen) {
            if (!expectedUnique.includes(num)) {
              expectedUnique.push(num);
            }
          }
          assert.deepStrictEqual(resolved, expectedUnique);
        },
      ),
      { numRuns: 120 },
    );

    assert.strictEqual(resolveTestOutcomes('all'), undefined);
    assert.throws(() => resolveTestOutcomes([]), AzureDevOpsValidationError);
  });

  void it('resolveTestResultsQueryOptions computes effectivePerRunTop independently, obeys API ceilings, and rejects invalid options', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_TOTAL_RESULTS }),
        fc.constantFrom(...detailsPairs),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: -5, max: 500 }),
        (maxResults, [detailsName, detailsEnum], skip, topRuns) => {
          const resolved = resolveTestResultsQueryOptions({
            maxResults,
            detailsToInclude: detailsName,
            skip,
            topRuns,
          });
          assert.strictEqual(resolveResultDetails(detailsName), detailsEnum);
          assert.strictEqual(resolved.detailsEnum, detailsEnum);
          assert.strictEqual(
            resolved.detailsArg,
            detailsEnum === ResultDetails.None ? undefined : detailsEnum,
          );
          assert.strictEqual(resolved.skipArg, skip > 0 ? skip : undefined);

          // Independent oracle (does NOT invoke SUT computePerRunTopLimit)
          const apiCap =
            detailsEnum === ResultDetails.None
              ? MAX_TOP_WITHOUT_DETAILS
              : MAX_TOP_WITH_DETAILS;
          const expectedEffectivePerRunTop = Math.min(
            maxResults + 1,
            MAX_TOTAL_RESULTS,
            apiCap,
          );
          assert.strictEqual(
            resolved.effectivePerRunTop,
            expectedEffectivePerRunTop,
          );
          assert.strictEqual(
            computePerRunTopLimit(maxResults, detailsEnum),
            Math.min(maxResults, MAX_TOTAL_RESULTS, apiCap),
          );
          assert.strictEqual(
            resolved.topRuns,
            Math.min(Math.max(1, Math.floor(topRuns)), 200),
          );
        },
      ),
      { numRuns: 150 },
    );

    // Invalid maxResults: <= 0, > MAX_TOTAL_RESULTS, non-integer, NaN
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -1000, max: 0 }),
          fc.integer({ min: MAX_TOTAL_RESULTS + 1, max: 100_000 }),
          fc.double({
            min: 1.1,
            max: MAX_TOTAL_RESULTS - 0.1,
            noInteger: true,
            noNaN: true,
          }),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY),
        ),
        (badMaxResults) => {
          assert.throws(
            () => resolveTestResultsQueryOptions({ maxResults: badMaxResults }),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: 100 },
    );

    // Invalid skip: negative or non-integer
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -1000, max: -1 }),
          fc.double({ min: 0.1, max: 100.9, noInteger: true, noNaN: true }),
          fc.constant(Number.NaN),
        ),
        (badSkip) => {
          assert.throws(
            () => resolveTestResultsQueryOptions({ skip: badSkip }),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: 80 },
    );
  });

  void it('computeFailedTestsCount strictly enforces 4-tier precedence, Aborted/Error stats, and zero floor when passed > total', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        (
          explicitFailed,
          statFailed,
          statTimeout,
          statAborted,
          statError,
          unanalyzed,
          total,
        ) => {
          const baseRun: TestRun = {
            id: 1,
            name: 'Base Run',
            isAutomated: true,
            url: 'https://dev.azure.com/org/proj/_apis/test/Runs/1',
            totalTests: total + 10,
            passedTests: 5,
            incompleteTests: 2,
            notApplicableTests: 1,
          };

          // Tier 4: fallback subtraction
          assert.strictEqual(
            computeFailedTestsCount(baseRun),
            Math.max(0, total + 10 - 5 - 2 - 1),
          );

          // Tier 4 floor when passedTests > totalTests
          const overPassed: TestRun = {
            ...baseRun,
            totalTests: total,
            passedTests: total + 1 + statFailed,
          };
          assert.strictEqual(computeFailedTestsCount(overPassed), 0);

          // Tier 3: unanalyzedTests overrides subtraction
          const tier3: TestRun = { ...baseRun, unanalyzedTests: unanalyzed };
          assert.strictEqual(computeFailedTestsCount(tier3), unanalyzed);

          // Tier 2: runStatistics (including Aborted and Error) overrides unanalyzedTests
          const tier2: TestRun = {
            ...tier3,
            runStatistics: [
              { state: 'Completed', outcome: 'Passed', count: 99 },
              { state: 'Completed', outcome: 'Failed', count: statFailed },
              { state: 'Completed', outcome: 'Timeout', count: statTimeout },
              { state: 'Completed', outcome: 'Aborted', count: statAborted },
              { state: 'Completed', outcome: 'Error', count: statError },
              { state: 'Completed', outcome: 'NotExecuted', count: 17 },
            ],
          };
          assert.strictEqual(
            computeFailedTestsCount(tier2),
            statFailed + statTimeout + statAborted + statError,
          );

          // Tier 1: explicit failedTests overrides runStatistics
          const tier1 = {
            ...tier2,
            failedTests: explicitFailed,
          } as TestRun;
          assert.strictEqual(computeFailedTestsCount(tier1), explicitFailed);
        },
      ),
      { numRuns: 120 },
    );
  });

  void it('summarizeTestRuns and aggregateBuildTestResults obey declarative truncation invariant, item ordering, and null/nested edge cases', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 50_000 }),
            totalTests: fc.integer({ min: 0, max: 100 }),
            passedTests: fc.integer({ min: 0, max: 120 }),
            resultCount: fc.integer({ min: 0, max: 15 }),
            hitPerRunCap: fc.boolean(),
          }),
          { minLength: 0, maxLength: 6 },
        ),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 1, max: 10 }),
        (runSpecs, requestedMaxResults, topRuns) => {
          const validInputRuns: TestRun[] = runSpecs.map((spec) => ({
            id: spec.id,
            name: `Run-${spec.id}`,
            isAutomated: true,
            url: `https://dev.azure.com/org/proj/_apis/test/Runs/${spec.id}`,
            totalTests: spec.totalTests,
            passedTests: spec.passedTests,
            incompleteTests: 0,
            notApplicableTests: 0,
          }));
          // Interleave null, undefined, and id-less runs to prove summarizeTestRuns filters them out
          const rawRunsWithGaps: Array<TestRun | null | undefined> = [
            null,
            undefined,
            {
              name: 'NoIdRun',
              isAutomated: false,
              url: 'https://dev.azure.com/org/proj/_apis/test/Runs/none',
            } as TestRun,
            ...validInputRuns,
          ];

          const { validRuns, runSummaries, summary } =
            summarizeTestRuns(rawRunsWithGaps);
          assert.strictEqual(validRuns.length, validInputRuns.length);
          assert.strictEqual(summary.totalRuns, validInputRuns.length);
          assert.strictEqual(
            summary.totalTests,
            runSummaries.reduce((acc, r) => acc + r.totalTests, 0),
          );
          assert.strictEqual(
            summary.failedTests,
            runSummaries.reduce((acc, r) => acc + r.failedTests, 0),
          );

          const perRunResults = validRuns.map((run, idx) => {
            const spec = runSpecs[idx];
            assert.ok(spec);
            const results: TestCaseResult[] = Array.from(
              { length: spec.resultCount },
              (_, i) => ({
                id: i + 1,
                testCaseTitle: `Run${run.id}-Test${i}`,
                outcome: 'Failed',
              }),
            );
            return {
              run,
              results,
              hitPerRunCap: spec.hitPerRunCap,
            };
          });

          const aggregated = aggregateBuildTestResults({
            buildId: 42,
            projectId: 'Demo',
            totalFetchedRuns: validInputRuns.length,
            topRuns,
            requestedMaxResults,
            runSummaries,
            summary,
            perRunResults,
          });

          const totalResultsAcrossRuns = runSpecs.reduce(
            (acc, s) => acc + s.resultCount,
            0,
          );
          const expectedLength = Math.min(
            requestedMaxResults,
            totalResultsAcrossRuns,
          );
          assert.strictEqual(aggregated.results.length, expectedLength);

          // Exact item ordering matches flattened per-run results prefix
          const expectedOrder = perRunResults
            .flatMap((entry) =>
              entry.results.map((r) => ({
                runId: entry.run.id,
                id: r.id,
                testCaseTitle: r.testCaseTitle,
              })),
            )
            .slice(0, expectedLength);
          assert.deepStrictEqual(
            aggregated.results.map((r) => ({
              runId: r.runId,
              id: r.id,
              testCaseTitle: r.testCaseTitle,
            })),
            expectedOrder,
          );

          // Declarative truncation invariant (zero copied imperative loop)
          const expectedTruncated =
            validInputRuns.length >= topRuns ||
            totalResultsAcrossRuns > requestedMaxResults ||
            perRunResults.some((e) => e.hitPerRunCap);
          assert.strictEqual(aggregated.truncated, expectedTruncated);
        },
      ),
      { numRuns: 120 },
    );

    // extractTestResultItem nested failingSince & associatedBugs
    const sampleRun: TestRun = {
      id: 77,
      name: 'UnitRun',
      isAutomated: true,
      url: 'https://dev.azure.com/org/proj/_apis/test/Runs/77',
    };
    const sinceDate = new Date('2026-03-15T12:00:00.000Z');
    const rich = extractTestResultItem(
      {
        id: 101,
        testCaseTitle: 'Checkout fails',
        durationInMs: 42,
        failingSince: {
          date: sinceDate,
          build: { id: 500, number: '20260315.1' },
          release: { id: 12, name: 'Release-12' },
        },
        associatedBugs: [
          {
            id: '9001',
            name: 'Bug 9001',
            url: 'https://dev.azure.com/org/_apis/wit/workItems/9001',
          },
        ],
      },
      sampleRun,
    );
    assert.deepStrictEqual(rich.failingSince, {
      date: '2026-03-15T12:00:00.000Z',
      build: { id: 500, number: '20260315.1' },
      release: { id: 12, name: 'Release-12' },
    });
    assert.deepStrictEqual(rich.associatedBugs, [
      {
        id: '9001',
        name: 'Bug 9001',
        url: 'https://dev.azure.com/org/_apis/wit/workItems/9001',
      },
    ]);

    // Invalid-date failingSince & empty associatedBugs are omitted cleanly
    const sparse = extractTestResultItem(
      {
        id: 102,
        failingSince: { date: new Date(Number.NaN) },
        associatedBugs: [],
      },
      sampleRun,
    );
    assert.strictEqual(sparse.failingSince, undefined);
    assert.strictEqual(sparse.associatedBugs, undefined);
  });
});

void describe('pure core 3: pipelines artifact-mapping properties', () => {
  void it('extractContainerInfo and mapBuildArtifact parse containerId and optional rootPath', async () => {
    await fc.assert(
      fc.property(
        positiveIntArb,
        fc.array(segArb, { minLength: 0, maxLength: 3 }),
        segArb,
        (containerId, pathParts, artifactName) => {
          const data =
            pathParts.length > 0
              ? `#/${containerId}/${pathParts.join('/')}`
              : `#/${containerId}`;
          const info = extractContainerInfo({ data });
          assert.strictEqual(info.containerId, containerId);
          assert.strictEqual(
            info.rootPath,
            pathParts.length > 0 ? pathParts.join('/') : undefined,
          );

          const mapped = mapBuildArtifact({
            name: artifactName,
            resource: { data, type: 'Container' },
          });
          assert.strictEqual(mapped.name, artifactName);
          assert.strictEqual(mapped.containerId, containerId);
          assert.strictEqual(mapped.rootPath, info.rootPath);
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('makeRelativePath strips longest matching prefix regardless of prefix array order', async () => {
    await fc.assert(
      fc.property(
        segArb,
        segArb,
        fc.array(segArb, { minLength: 1, maxLength: 3 }),
        (outer, inner, tail) => {
          const shortPrefix = outer;
          const longPrefix = `${outer}/${inner}`;
          const full = `${longPrefix}/${tail.join('/')}`;

          const a = makeRelativePath(full, [shortPrefix, longPrefix]);
          const b = makeRelativePath(full, [longPrefix, shortPrefix]);
          assert.strictEqual(a, tail.join('/'));
          assert.strictEqual(b, a);
          assert.strictEqual(a.startsWith('/'), false);
        },
      ),
      { numRuns: 120 },
    );
  });

  void it('mapContainerItems deduplicates, sorts with localeCompare, and enforces maxItems cap', async () => {
    await fc.assert(
      fc.property(
        segArb,
        fc.array(
          fc.record({
            parts: fc.array(segArb, { minLength: 1, maxLength: 3 }),
            isFolder: fc.boolean(),
            fileLength: fc.integer({ min: 0, max: 10_000 }),
          }),
          { minLength: 0, maxLength: 25 },
        ),
        fc.integer({ min: 1, max: 10 }),
        (artifactName, specs, maxItems) => {
          const artifact: PipelineRunArtifact = {
            name: artifactName,
            rootPath: artifactName,
          };
          const containerItems: FileContainerItem[] = specs.map((s) => ({
            containerId: 1,
            path: `${artifactName}/${s.parts.join('/')}`,
            itemType: s.isFolder
              ? ContainerItemType.Folder
              : ContainerItemType.File,
            status: ContainerItemStatus.Created,
            fileLength: s.fileLength,
          }));

          const result = mapContainerItems(containerItems, artifact, maxItems);
          assert.ok(result.items.length <= maxItems);

          const uniqueInputPaths = new Set(specs.map((s) => s.parts.join('/')));
          assert.strictEqual(
            result.truncated,
            uniqueInputPaths.size >= maxItems,
          );

          for (let i = 1; i < result.items.length; i += 1) {
            const prev = result.items[i - 1];
            const curr = result.items[i];
            assert.ok(prev && curr && prev.path.localeCompare(curr.path) < 0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('mapZipArtifactEntries synthesizes implicit parent folders for prefix-free file paths, sorts, and caps at maxItems', async () => {
    // Prefix-free file paths: directory segments contain no '.', final leaf ends with '.bin'
    const prefixFreeFilePartsArb = fc
      .tuple(
        fc.array(dirSegArb, { minLength: 1, maxLength: 3 }),
        dirSegArb.map((leaf) => `${leaf}.bin`),
      )
      .map(([dirs, leaf]) => [...dirs, leaf]);

    await fc.assert(
      fc.property(
        dirSegArb,
        fc.uniqueArray(prefixFreeFilePartsArb, {
          selector: (parts) => parts.join('/'),
          minLength: 1,
          maxLength: 15,
        }),
        fc.integer({ min: 1, max: 30 }),
        (artifactName, filePaths, maxItems) => {
          const artifact: PipelineRunArtifact = { name: artifactName };
          const entries: ArtifactZipEntry[] = filePaths.map((parts, idx) => ({
            name: `${artifactName}/${parts.join('/')}`,
            isDirectory: false,
            uncompressedSize: idx * 10,
          }));

          const result = mapZipArtifactEntries(entries, artifact, maxItems);
          assert.ok(result.items.length <= maxItems);

          for (let i = 1; i < result.items.length; i += 1) {
            const prev = result.items[i - 1];
            const curr = result.items[i];
            assert.ok(prev && curr && prev.path.localeCompare(curr.path) < 0);
          }

          if (!result.truncated) {
            const byPath = new Map(
              result.items.map((item) => [item.path, item]),
            );
            for (const parts of filePaths) {
              assert.strictEqual(byPath.get(parts.join('/'))?.itemType, 'file');
              for (let i = 1; i < parts.length; i += 1) {
                const parent = parts.slice(0, i).join('/');
                assert.strictEqual(byPath.get(parent)?.itemType, 'folder');
              }
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('mapZipArtifactEntries resolves conflicting file/directory path precedence deterministically', () => {
    const artifact: PipelineRunArtifact = { name: 'drop' };

    // Explicit directory before file -> file overwrites with size
    const dirThenFile = mapZipArtifactEntries(
      [
        { name: 'drop/dup/', isDirectory: true },
        { name: 'drop/dup', isDirectory: false, uncompressedSize: 42 },
      ],
      artifact,
      20,
    );
    assert.deepStrictEqual(dirThenFile.items, [
      { path: 'dup', itemType: 'file', size: 42 },
    ]);

    // File before explicit directory -> existing file is preserved
    const fileThenDir = mapZipArtifactEntries(
      [
        { name: 'drop/dup', isDirectory: false, uncompressedSize: 42 },
        { name: 'drop/dup/', isDirectory: true },
      ],
      artifact,
      20,
    );
    assert.deepStrictEqual(fileThenDir.items, [
      { path: 'dup', itemType: 'file', size: 42 },
    ]);

    // File before nested child -> implicit parent check preserves existing file entry
    const fileThenChild = mapZipArtifactEntries(
      [
        { name: 'drop/a', isDirectory: false, uncompressedSize: 7 },
        { name: 'drop/a/child.txt', isDirectory: false, uncompressedSize: 9 },
      ],
      artifact,
      20,
    );
    assert.deepStrictEqual(fileThenChild.items, [
      { path: 'a', itemType: 'file', size: 7 },
      { path: 'a/child.txt', itemType: 'file', size: 9 },
    ]);

    // Nested child before file -> file entry overwrites implicit parent folder
    const childThenFile = mapZipArtifactEntries(
      [
        { name: 'drop/a/child.txt', isDirectory: false, uncompressedSize: 9 },
        { name: 'drop/a', isDirectory: false, uncompressedSize: 7 },
      ],
      artifact,
      20,
    );
    assert.deepStrictEqual(childThenFile.items, [
      { path: 'a', itemType: 'file', size: 7 },
      { path: 'a/child.txt', itemType: 'file', size: 9 },
    ]);
  });

  void it('mergeArtifactItemResults deduplicates across batches, sorts, and tracks truncation', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            items: fc.array(
              fc
                .record({
                  path: segArb,
                  itemType: fc.constantFrom<'file' | 'folder'>(
                    'file',
                    'folder',
                  ),
                  size: fc.option(fc.integer({ min: 0, max: 1000 }), {
                    nil: undefined,
                  }),
                })
                .map((item) => ({
                  path: item.path,
                  itemType: item.itemType,
                  ...(item.size !== undefined ? { size: item.size } : {}),
                })),
              { maxLength: 8 },
            ),
            truncated: fc.boolean(),
          }),
          { minLength: 0, maxLength: 4 },
        ),
        fc.integer({ min: 1, max: 12 }),
        (batches: ArtifactItemsBatch[], maxItems) => {
          const base: PipelineRunArtifact = { name: 'drop' };
          const merged = mergeArtifactItemResults(base, batches, maxItems);

          const nonEmptyItems = batches.flatMap((b) => b.items ?? []);
          if (nonEmptyItems.length === 0) {
            assert.strictEqual(merged, base);
            return;
          }

          assert.ok(merged.items !== undefined);
          assert.ok(merged.items.length <= maxItems);

          const uniquePaths = new Set(nonEmptyItems.map((i) => i.path));
          const anyBatchTruncated = batches.some(
            (b) => (b.items?.length ?? 0) > 0 && Boolean(b.truncated),
          );
          const expectedTruncated =
            anyBatchTruncated || uniquePaths.size > maxItems || undefined;
          assert.strictEqual(merged.itemsTruncated, expectedTruncated);

          const mergedItems = merged.items;
          for (let i = 1; i < mergedItems.length; i += 1) {
            const prev = mergedItems[i - 1];
            const curr = mergedItems[i];
            if (!prev || !curr) {
              assert.fail('Expected merged artifact item at index');
            }
            assert.ok(prev.path.localeCompare(curr.path) < 0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('Wave A pure core: normalizeArtifactPath, buildContainerPathCandidates, and selectZipEntry invariants', async () => {
    await fc.assert(
      fc.property(
        dirSegArb,
        fc.option(dirSegArb, { nil: undefined }),
        fc.array(dirSegArb, { minLength: 1, maxLength: 3 }),
        fc.constantFrom('/', '\\', '//'),
        (artifactName, rootPath, relParts, sep) => {
          const relPath = relParts.join('/');
          const rawInput = `${sep}${artifactName}${sep}${relParts.join(sep)}${sep}`;
          const normalized = normalizeArtifactPath(rawInput);
          assert.deepStrictEqual(normalized, {
            artifactName,
            relativePath: relPath,
          });

          const candidates = buildContainerPathCandidates(
            artifactName,
            rootPath,
            `/${relPath}`,
          );
          assert.strictEqual(new Set(candidates).size, candidates.length);
          const expectedPrimary = rootPath
            ? `${rootPath}/${relPath}`
            : `${artifactName}/${relPath}`;
          assert.strictEqual(candidates[0], expectedPrimary);
          assert.strictEqual(candidates[candidates.length - 1], relPath);
          assert.ok(candidates.includes(`${artifactName}/${relPath}`));
          if (rootPath) {
            assert.ok(candidates.includes(`${rootPath}/${relPath}`));
          }

          // selectZipEntry ignores directory entries and selects matching file entry across prefixed paths
          const fileEntry: ArtifactZipEntry = {
            name: `${artifactName}/${relPath}`,
            isDirectory: false,
            uncompressedSize: 123,
          };
          const dirEntry: ArtifactZipEntry = {
            name: `${artifactName}/${relPath}/`,
            isDirectory: true,
          };
          const selected = selectZipEntry(
            { entries: [dirEntry, fileEntry] },
            `/${relPath}`,
            artifactName,
            rootPath,
          );
          assert.strictEqual(selected, fileEntry);

          // Fallback shortest suffix match when nested under arbitrary prefix
          const deepEntry: ArtifactZipEntry = {
            name: `outer/deeper/${relPath}`,
            isDirectory: false,
          };
          const shallowEntry: ArtifactZipEntry = {
            name: `short/${relPath}`,
            isDirectory: false,
          };
          const suffixPicked = selectZipEntry(
            { entries: [deepEntry, shallowEntry] },
            relPath,
            'unrelated-artifact',
          );
          assert.strictEqual(suffixPicked, shallowEntry);

          assert.strictEqual(
            selectZipEntry({ entries: [] }, relPath, artifactName, rootPath),
            null,
          );
        },
      ),
      { numRuns: 100 },
    );

    for (const badPath of ['', '   ', '/', '\\\\', 'only-artifact-name']) {
      assert.throws(
        () => normalizeArtifactPath(badPath),
        AzureDevOpsResourceNotFoundError,
      );
    }
  });
});

void describe('pure core 4: repositories list-branches branch-query properties', () => {
  const nestedBranchNameArb = fc
    .array(segArb, { minLength: 1, maxLength: 3 })
    .map((parts) => parts.join('/'));

  void it('normalizeBranchFilter is idempotent across nested slash branches and never produces double heads/ or refs/heads/ prefixes', async () => {
    await fc.assert(
      fc.property(
        fc.option(
          fc.oneof(
            nestedBranchNameArb,
            nestedBranchNameArb.map((s) => `heads/${s}`),
            nestedBranchNameArb.map((s) => `refs/heads/${s}`),
            nestedBranchNameArb.map((s) => `  REFS/HEADS/${s}  `),
            fc.constant('   '),
          ),
          { nil: undefined },
        ),
        (raw) => {
          const once = normalizeBranchFilter(raw);
          assert.strictEqual(once.startsWith('heads/'), true);
          assert.strictEqual(once.startsWith('heads/heads/'), false);
          assert.strictEqual(once.startsWith('heads/refs/'), false);
          assert.strictEqual(normalizeBranchFilter(once), once);
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('isLegacyRefsApiVersion & resolveRefsRequestUrl strip $top and continuationToken iff major < 6, handle -preview.N and malformed URLs', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 3 }),
        fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
        fc.integer({ min: 1, max: 100 }),
        nestedBranchNameArb,
        segArb,
        (major, minor, previewNum, top, filterVal, token) => {
          const apiVersion =
            previewNum !== undefined
              ? `${major}.${minor}-preview.${previewNum}`
              : `${major}.${minor}`;
          const legacy = major < 6;
          assert.strictEqual(isLegacyRefsApiVersion(apiVersion), legacy);

          const rawUrl = `https://dev.azure.com/org/proj/_apis/git/repositories/r/refs?filter=${encodeURIComponent(filterVal)}&%24top=${top}&continuationToken=${encodeURIComponent(token)}`;
          const resolved = resolveRefsRequestUrl(rawUrl, apiVersion);
          const parsed = new URL(resolved);

          assert.strictEqual(parsed.searchParams.get('filter'), filterVal);
          if (legacy) {
            assert.strictEqual(parsed.searchParams.has('$top'), false);
            assert.strictEqual(
              parsed.searchParams.has('continuationToken'),
              false,
            );
            assert.strictEqual(resolved, stripLegacyPaginationParams(rawUrl));
          } else {
            assert.strictEqual(resolved, rawUrl);
            assert.strictEqual(parsed.searchParams.get('$top'), String(top));
            assert.strictEqual(
              parsed.searchParams.get('continuationToken'),
              token,
            );
          }
        },
      ),
      { numRuns: 120 },
    );

    assert.strictEqual(isLegacyRefsApiVersion(undefined), false);
    assert.strictEqual(isLegacyRefsApiVersion('not-a-version'), false);
    // Malformed URLs pass through safely without throwing
    assert.strictEqual(
      resolveRefsRequestUrl('://malformed-url', '5.0'),
      '://malformed-url',
    );
    assert.strictEqual(stripLegacyPaginationParams('not a url'), 'not a url');
  });

  void it('buildListBranchesQuery validates repositoryId, top, whitespace filter with includeMyBranches, and latestStatusesOnly', async () => {
    await fc.assert(
      fc.property(
        segArb,
        fc.option(
          fc.oneof(nestedBranchNameArb, fc.constant('   '), fc.constant('')),
          { nil: undefined },
        ),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.option(fc.integer({ min: 1, max: 1000 }), { nil: undefined }),
        (
          repositoryId,
          filter,
          includeMyBranches,
          includeStatuses,
          latestStatusesOnly,
          top,
        ) => {
          const opts = {
            projectId: 'Demo',
            repositoryId: `  ${repositoryId}  `,
            filter,
            includeMyBranches,
            includeStatuses,
            latestStatusesOnly,
            top,
          };

          const hasNonBlankFilter =
            typeof filter === 'string' && filter.trim().length > 0;
          const invalidCombo =
            (includeMyBranches && hasNonBlankFilter) ||
            (latestStatusesOnly && !includeStatuses);

          if (invalidCombo) {
            assert.throws(
              () => buildListBranchesQuery(opts),
              AzureDevOpsValidationError,
            );
          } else {
            const plan = buildListBranchesQuery(opts);
            assert.strictEqual(plan.repositoryId, repositoryId);
            if (includeMyBranches) {
              assert.strictEqual(plan.wireFilter, undefined);
              assert.strictEqual('filter' in plan.queryParams, false);
            } else {
              assert.strictEqual(
                plan.wireFilter,
                normalizeBranchFilter(filter),
              );
              assert.strictEqual(plan.queryParams['filter'], plan.wireFilter);
            }
          }
        },
      ),
      { numRuns: 150 },
    );

    // Blank repositoryId throws
    for (const blankRepo of ['', '   ', '\t\n']) {
      assert.throws(
        () =>
          buildListBranchesQuery({
            projectId: 'Demo',
            repositoryId: blankRepo,
          }),
        AzureDevOpsValidationError,
      );
    }

    // Out-of-range or non-integer top throws
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -100, max: 0 }),
          fc.integer({ min: 1001, max: 10_000 }),
          fc.double({ min: 1.5, max: 500.5, noInteger: true, noNaN: true }),
          fc.constant(Number.NaN),
        ),
        (badTop) => {
          assert.throws(
            () =>
              buildListBranchesQuery({
                projectId: 'Demo',
                repositoryId: 'repo',
                top: badTop,
              }),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: 80 },
    );
  });

  void it('mapBranchRefs and enrichBranchesWithStats handle nested slash names and partial/missing stats', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(nestedBranchNameArb, { minLength: 1, maxLength: 8 }),
        fc.array(segArb, { maxLength: 4 }),
        fc.boolean(),
        (branchNames, tagNames, prefixStatsWithRefsHeads) => {
          const refs: GitRef[] = [
            ...branchNames.map((name) => ({
              name: `refs/heads/${name}`,
              objectId: `sha-${name}`,
              isLocked: false,
            })),
            ...tagNames.map((tag) => ({
              name: `refs/tags/${tag}`,
              objectId: `tag-${tag}`,
            })),
          ];

          // Only provide stats for even-indexed branches (partial stats coverage)
          const partialStats: GitBranchStats[] = branchNames
            .filter((_, idx) => idx % 2 === 0)
            .map((name, idx) => ({
              name: prefixStatsWithRefsHeads ? `refs/heads/${name}` : name,
              aheadCount: idx + 1,
              behindCount: idx * 2,
              isBaseVersion: idx === 0,
            }));

          const refsSnapshot = structuredClone(refs);
          const mappedOnly = mapBranchRefs(refs);
          assert.strictEqual(mappedOnly.length, branchNames.length);
          assert.deepStrictEqual(
            mappedOnly.map((b) => b.name),
            branchNames,
          );

          // Missing stats returns shallow copy without stats fields
          const withoutStats = enrichBranchesWithStats(mappedOnly, undefined);
          assert.deepStrictEqual(withoutStats, mappedOnly);
          assert.notStrictEqual(withoutStats, mappedOnly);

          // Partial stats enriches matching branches and leaves unmatched branches intact
          const enriched = enrichBranchesWithStats(
            mapBranchRefs(refs),
            partialStats,
          );
          assert.deepStrictEqual(refs, refsSnapshot);
          assert.strictEqual(enriched.length, branchNames.length);

          for (let i = 0; i < branchNames.length; i += 1) {
            const branch = enriched[i];
            const branchName = branchNames[i];
            assert.ok(branch && branchName !== undefined);
            assert.strictEqual(branch.name, branchName);
            assert.strictEqual(branch.refName, `refs/heads/${branchName}`);
            if (i % 2 === 0) {
              const statIdx = i / 2;
              assert.strictEqual(branch.aheadCount, statIdx + 1);
              assert.strictEqual(branch.behindCount, statIdx * 2);
              assert.strictEqual(branch.isBaseVersion, statIdx === 0);
            } else {
              assert.strictEqual(branch.aheadCount, undefined);
              assert.strictEqual(branch.behindCount, undefined);
              assert.strictEqual(branch.isBaseVersion, undefined);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

void describe('pure core 5: repositories tree-builder properties', () => {
  void it('compareGitItems places all folders strictly before files and orders identically typed paths with localeCompare', async () => {
    const gitItemArb: fc.Arbitrary<GitItem> = fc.record({
      path: segArb.map((s) => `/${s}`),
      isFolder: fc.boolean(),
    });

    await fc.assert(
      fc.property(gitItemArb, gitItemArb, (a, b) => {
        assert.strictEqual(compareGitItems(a, a), 0);
        assert.strictEqual(compareGitItems(b, b), 0);

        const cmpAB = compareGitItems(a, b);
        const cmpBA = compareGitItems(b, a);
        assert.strictEqual(Math.sign(cmpAB) + Math.sign(cmpBA), 0);

        if (a.isFolder && !b.isFolder) {
          assert.ok(cmpAB < 0);
        } else if (!a.isFolder && b.isFolder) {
          assert.ok(cmpAB > 0);
        }
      }),
      { numRuns: 150 },
    );
  });

  void it('buildFullRepositoryTree, createTreeStructure, and formatRepositoryTree preserve concrete hierarchy and ASCII lines', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            segments: fc.array(segArb, { minLength: 1, maxLength: 3 }),
            isFolder: fc.boolean(),
            isBad: fc.boolean(),
          }),
          {
            selector: (x) => `/${x.segments.join('/')}`,
            minLength: 1,
            maxLength: 15,
          },
        ),
        (specs) => {
          const input: GitItem[] = [
            { path: '/', isFolder: true, gitObjectType: GitObjectType.Tree },
            ...specs.map((s) => ({
              path: `/${s.segments.join('/')}`,
              isFolder: s.isFolder,
              gitObjectType: s.isBad
                ? GitObjectType.Bad
                : s.isFolder
                  ? GitObjectType.Tree
                  : GitObjectType.Blob,
            })),
          ];
          const snapshot = structuredClone(input);

          const matcher = (name: string) => /^[aA]/.test(name);
          const built = buildFullRepositoryTree(input, matcher);

          assert.deepStrictEqual(input, snapshot);
          assert.strictEqual(
            built.stats.directories + built.stats.files,
            built.items.length,
          );

          const expectedFolders = specs.filter((s) => !s.isBad && s.isFolder);
          assert.strictEqual(built.stats.directories, expectedFolders.length);

          for (const item of built.items) {
            if (!item.isFolder) {
              assert.strictEqual(matcher(item.name), true);
            }
            const expectedLevel = item.path.slice(1).split('/').length;
            assert.strictEqual(item.level, expectedLevel);
          }

          // Tree node hierarchy: total reachable nodes equals built.items.length
          const tree = createTreeStructure(built.items);
          const countNodes = (node: {
            children: readonly (typeof tree)[];
          }): number =>
            node.children.reduce(
              (acc, child) => acc + 1 + countNodes(child),
              0,
            );
          assert.strictEqual(countNodes(tree), built.items.length);

          // Formatted lines match 1:1 with tree nodes
          const lines: string[] = [];
          appendFormattedTree(tree, '  ', lines);
          assert.strictEqual(lines.length, built.items.length);

          const formatted = formatRepositoryTree(
            'demo',
            built.items,
            built.stats,
          );
          if (built.items.length === 0) {
            assert.strictEqual(
              formatted,
              'demo/\n  (Repository is empty or default branch not found)\n0 directories, 0 files\n',
            );
          } else {
            assert.strictEqual(
              formatted,
              `demo/\n${lines.join('\n')}\n${built.stats.directories} directories, ${built.stats.files} files\n`,
            );
          }
        },
      ),
      { numRuns: 100 },
    );

    // Concrete deterministic hierarchy & exact ASCII connector verification
    const concrete = buildFullRepositoryTree([
      { path: '/', isFolder: true, gitObjectType: GitObjectType.Tree },
      { path: '/src', isFolder: true, gitObjectType: GitObjectType.Tree },
      {
        path: '/src/app.ts',
        isFolder: false,
        gitObjectType: GitObjectType.Blob,
      },
      {
        path: '/src/utils',
        isFolder: true,
        gitObjectType: GitObjectType.Tree,
      },
      {
        path: '/src/utils/id.ts',
        isFolder: false,
        gitObjectType: GitObjectType.Blob,
      },
      {
        path: '/README.md',
        isFolder: false,
        gitObjectType: GitObjectType.Blob,
      },
    ]);
    const tree = createTreeStructure(concrete.items);
    assert.deepStrictEqual(
      tree.children.map((c) => c.path),
      ['/src', '/README.md'],
    );
    const srcNode = tree.children[0];
    assert.ok(srcNode);
    assert.deepStrictEqual(
      srcNode.children.map((c) => c.path),
      ['/src/utils', '/src/app.ts'],
    );
    const utilsNode = srcNode.children[0];
    assert.ok(utilsNode);
    assert.deepStrictEqual(
      utilsNode.children.map((c) => c.path),
      ['/src/utils/id.ts'],
    );
    assert.strictEqual(
      formatRepositoryTree('my-repo', concrete.items, concrete.stats),
      [
        'my-repo/',
        '  |-- src/',
        '  |   |-- utils/',
        '  |   |   `-- id.ts',
        '  |   `-- app.ts',
        '  `-- README.md',
        '2 directories, 3 files',
        '',
      ].join('\n'),
    );
    assert.strictEqual(
      formatRepositoryTree(
        'my-repo',
        [],
        { directories: 0, files: 0 },
        'Access denied',
      ),
      'my-repo/\n  (Access denied)\n0 directories, 0 files\n',
    );
  });

  void it('processTreeLevel enforces fileMatcher on files only, excludes Bad items and excludedPath, and tracks exact stats & expansion', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            name: segArb,
            isFolder: fc.boolean(),
            isBad: fc.boolean(),
          }),
          { selector: (x) => x.name, minLength: 1, maxLength: 10 },
        ),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 1, max: 5 }),
        (entries, currentDepth, maxDepth) => {
          const items: GitItem[] = [
            {
              path: '/root',
              isFolder: true,
              gitObjectType: GitObjectType.Tree,
            },
            ...entries.map((e) => ({
              path: `/root/${e.name}`,
              isFolder: e.isFolder,
              gitObjectType: e.isBad
                ? GitObjectType.Bad
                : e.isFolder
                  ? GitObjectType.Tree
                  : GitObjectType.Blob,
            })),
          ];

          const matcher = (name: string) => /^[a-mA-M]/.test(name);
          const level = processTreeLevel(
            items,
            currentDepth,
            maxDepth,
            matcher,
            '/root',
          );
          assert.strictEqual(
            level.items.some((i) => i.path === '/root'),
            false,
          );

          const expectedFolders = entries.filter((e) => !e.isBad && e.isFolder);
          const expectedFiles = entries.filter(
            (e) => !e.isBad && !e.isFolder && matcher(e.name),
          );

          assert.strictEqual(level.stats.directories, expectedFolders.length);
          assert.strictEqual(level.stats.files, expectedFiles.length);
          assert.strictEqual(
            level.items.length,
            expectedFolders.length + expectedFiles.length,
          );
          assert.ok(level.items.every((i) => i.level === currentDepth));
          for (const item of level.items) {
            if (!item.isFolder) {
              assert.strictEqual(matcher(item.name), true);
            }
          }

          if (currentDepth < maxDepth) {
            assert.strictEqual(
              level.folderPathsToExpand.length,
              expectedFolders.length,
            );
          } else {
            assert.strictEqual(level.folderPathsToExpand.length, 0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

void describe('in-place export 6: manage-pull-request-reviewers properties', () => {
  void it('collectReviewerEntries drops whitespace-only entries, honors id > reviewer and explicit whitespace id, preserves order across reviewers + legacy reviewerId, and scopes isRequired overrides', async () => {
    const blankArb = fc.constantFrom('', '   ', '\t', ' \n ');
    const blankReviewerInputArb: fc.Arbitrary<ReviewerInput> = fc.oneof(
      blankArb,
      fc.record({
        id: fc.option(blankArb, { nil: undefined }),
        reviewer: fc.option(blankArb, { nil: undefined }),
        isRequired: fc.option(fc.boolean(), { nil: undefined }),
      }),
    );

    // (a) Whitespace-only inputs always produce []
    await fc.assert(
      fc.property(
        fc.array(blankReviewerInputArb, { maxLength: 8 }),
        fc.option(blankArb, { nil: undefined }),
        fc.option(fc.boolean(), { nil: undefined }),
        (blankReviewers, blankReviewerId, topRequired) => {
          assert.deepStrictEqual(
            collectReviewerEntries({
              reviewers: blankReviewers,
              reviewerId: blankReviewerId,
              isRequired: topRequired,
            }),
            [],
          );
        },
      ),
      { numRuns: 100 },
    );

    // (b) & (c) id beats reviewer when both present; explicit whitespace id suppresses reviewer fallback; undefined id uses reviewer
    await fc.assert(
      fc.property(
        segArb,
        segArb,
        blankArb,
        fc.option(fc.boolean(), { nil: undefined }),
        fc.option(fc.boolean(), { nil: undefined }),
        (idVal, reviewerVal, blankId, entryRequired, topRequired) => {
          const bothPresent = collectReviewerEntries({
            reviewers: [
              {
                id: `  ${idVal}  `,
                reviewer: `  ${reviewerVal}  `,
                isRequired: entryRequired,
              },
            ],
            isRequired: topRequired,
          });
          assert.deepStrictEqual(bothPresent, [
            { input: idVal, isRequired: entryRequired },
          ]);

          const whitespaceIdWithReviewer = collectReviewerEntries({
            reviewers: [
              {
                id: blankId,
                reviewer: `  ${reviewerVal}  `,
                isRequired: entryRequired,
              },
            ],
            isRequired: topRequired,
          });
          assert.deepStrictEqual(whitespaceIdWithReviewer, []);

          const undefinedIdWithReviewer = collectReviewerEntries({
            reviewers: [
              {
                reviewer: `  ${reviewerVal}  `,
                isRequired: entryRequired,
              },
            ],
            isRequired: topRequired,
          });
          assert.deepStrictEqual(undefinedIdWithReviewer, [
            { input: reviewerVal, isRequired: entryRequired },
          ]);
        },
      ),
      { numRuns: 120 },
    );

    // (d) & (e) Ordering preserved across reviewers array + legacy reviewerId; entry-level isRequired vs top-level fallback
    await fc.assert(
      fc.property(
        segArb,
        segArb,
        segArb,
        segArb,
        fc.boolean(),
        fc.option(fc.boolean(), { nil: undefined }),
        (
          strRev,
          objIdRev,
          objNameRev,
          legacyRev,
          entryRequired,
          topRequired,
        ) => {
          const collected = collectReviewerEntries({
            reviewers: [
              '   ',
              ` ${strRev} `,
              { id: '   ', reviewer: 'ignored-because-blank-id' },
              { id: ` ${objIdRev} `, isRequired: entryRequired },
              { reviewer: ` ${objNameRev} ` },
              '\t',
            ],
            reviewerId: `  ${legacyRev}  `,
            isRequired: topRequired,
          });

          assert.deepStrictEqual(
            collected.map((entry) => entry.input),
            [strRev, objIdRev, objNameRev, legacyRev],
          );
          for (const entry of collected) {
            assert.strictEqual(entry.input, entry.input.trim());
            assert.ok(entry.input.length > 0);
          }
          // String entry does not inherit top-level isRequired
          assert.strictEqual(collected[0]?.isRequired, undefined);
          // Explicit entry-level isRequired overrides top-level isRequired
          assert.strictEqual(collected[1]?.isRequired, entryRequired);
          // Object entry without isRequired stays undefined (does not inherit top-level)
          assert.strictEqual(collected[2]?.isRequired, undefined);
          // Legacy reviewerId inherits top-level isRequired
          assert.strictEqual(collected[3]?.isRequired, topRequired);
        },
      ),
      { numRuns: 120 },
    );
  });

  void it('finalizeReviewerMutationResults partitions results, rethrows single all-fail error, and aggregates multi-fail errors', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom<'add' | 'update' | 'remove'>('add', 'update', 'remove'),
        fc.array(
          fc.record({
            input: segArb,
            status: fc.constantFrom<'succeeded' | 'failed'>(
              'succeeded',
              'failed',
            ),
            error: segArb,
          }),
          { minLength: 1, maxLength: 8 },
        ),
        (action, specs) => {
          const results: ReviewerMutationResult[] = specs.map((s) =>
            s.status === 'succeeded'
              ? { input: s.input, id: s.input, status: 'succeeded' }
              : { input: s.input, status: 'failed', error: s.error },
          );
          const rawErrors = specs
            .filter((s) => s.status === 'failed')
            .map((s) => new AzureDevOpsResourceNotFoundError(s.error));

          const succeededCount = results.filter(
            (r) => r.status === 'succeeded',
          ).length;
          const failedCount = results.length - succeededCount;

          if (succeededCount === 0 && failedCount > 0) {
            if (rawErrors.length === 1) {
              assert.throws(
                () =>
                  finalizeReviewerMutationResults({
                    action,
                    pullRequestId: 7,
                    repositoryId: 'repo',
                    results,
                    rawErrors,
                  }),
                (err: unknown) => err === rawErrors[0],
              );
            } else {
              assert.throws(
                () =>
                  finalizeReviewerMutationResults({
                    action,
                    pullRequestId: 7,
                    repositoryId: 'repo',
                    results,
                    rawErrors,
                  }),
                AzureDevOpsError,
              );
            }
          } else {
            const finalized = finalizeReviewerMutationResults({
              action,
              pullRequestId: 7,
              repositoryId: 'repo',
              results,
              rawErrors,
            });
            assert.strictEqual(finalized.succeeded.length, succeededCount);
            assert.strictEqual(finalized.failed.length, failedCount);
            assert.strictEqual(finalized.hasErrors, failedCount > 0);
            assert.strictEqual(finalized.results.length, results.length);
          }
        },
      ),
      { numRuns: 120 },
    );
  });
});

void describe('in-place export 7: test-plans test-cases properties', () => {
  void it('buildCreateTestCasePatch enforces invariants and emits all optional field/steps/relation patch ops', async () => {
    const stepArb = fc.record({
      action: fc.string({ minLength: 1, maxLength: 24 }),
      expectedResult: fc.option(fc.string({ maxLength: 24 }), {
        nil: undefined,
      }),
    });

    await fc.assert(
      fc.property(
        segArb,
        fc.option(fc.oneof(fc.constant(''), segArb), { nil: undefined }),
        fc.option(fc.array(stepArb, { minLength: 0, maxLength: 3 }), {
          nil: undefined,
        }),
        fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
        fc.option(segArb, { nil: undefined }),
        fc.option(segArb, { nil: undefined }),
        fc.option(segArb, { nil: undefined }),
        fc.option(fc.integer({ min: 1, max: 100 }), { nil: undefined }),
        fc.option(fc.integer({ min: 1, max: 100 }), { nil: undefined }),
        fc.option(fc.array(positiveIntArb, { minLength: 0, maxLength: 3 }), {
          nil: undefined,
        }),
        fc.option(positiveIntArb, { nil: undefined }),
        fc.option(fc.array(segArb, { minLength: 0, maxLength: 4 }), {
          nil: undefined,
        }),
        fc.option(fc.integer({ min: 0, max: 4 }), { nil: undefined }),
        (
          title,
          description,
          steps,
          priority,
          areaPath,
          iterationPath,
          assignedTo,
          planId,
          suiteId,
          configurationIds,
          requirementId,
          tags,
          trailingSlashes,
        ) => {
          const opts = {
            title: `  ${title}  `,
            description,
            steps,
            priority,
            areaPath,
            iterationPath,
            assignedTo,
            planId,
            suiteId,
            configurationIds,
            requirementId,
            tags,
          };
          const serverUrl =
            trailingSlashes === undefined
              ? undefined
              : `https://dev.azure.com/org${'/'.repeat(trailingSlashes)}`;
          const hasPlan = planId !== undefined;
          const hasSuite = suiteId !== undefined;
          const invalid =
            hasPlan !== hasSuite ||
            (configurationIds !== undefined && (!hasPlan || !hasSuite));

          if (invalid) {
            assert.throws(
              () => buildCreateTestCasePatch(opts, serverUrl),
              AzureDevOpsValidationError,
            );
            return;
          }

          const patch = buildCreateTestCasePatch(opts, serverUrl);
          assert.deepStrictEqual(patch[0], {
            op: 'add',
            path: '/fields/System.Title',
            value: title,
          });

          const byPath = new Map(patch.map((p) => [p.path, p.value]));

          // description including "" is emitted iff !== undefined
          if (description !== undefined) {
            assert.strictEqual(
              byPath.get('/fields/System.Description'),
              description,
            );
          } else {
            assert.strictEqual(byPath.has('/fields/System.Description'), false);
          }

          // steps XML emitted iff non-empty array
          if (steps && steps.length > 0) {
            assert.strictEqual(
              byPath.get('/fields/Microsoft.VSTS.TCM.Steps'),
              formatTestStepsXml(steps),
            );
          } else {
            assert.strictEqual(
              byPath.has('/fields/Microsoft.VSTS.TCM.Steps'),
              false,
            );
          }

          // priority, areaPath, iterationPath, assignedTo
          assert.strictEqual(
            byPath.get('/fields/Microsoft.VSTS.Common.Priority'),
            priority,
          );
          assert.strictEqual(byPath.get('/fields/System.AreaPath'), areaPath);
          assert.strictEqual(
            byPath.get('/fields/System.IterationPath'),
            iterationPath,
          );
          assert.strictEqual(
            byPath.get('/fields/System.AssignedTo'),
            assignedTo,
          );

          // tags emitted iff non-empty
          if (tags && tags.length > 0) {
            assert.strictEqual(
              byPath.get('/fields/System.Tags'),
              tags.join('; '),
            );
          } else {
            assert.strictEqual(byPath.has('/fields/System.Tags'), false);
          }

          // relation URL handles serverUrl: undefined
          if (requirementId !== undefined) {
            const expectedBase =
              serverUrl === undefined ? '' : 'https://dev.azure.com/org';
            assert.deepStrictEqual(byPath.get('/relations/-'), {
              rel: 'Microsoft.VSTS.Common.TestedBy-Reverse',
              url: `${expectedBase}/_apis/wit/workItems/${requirementId}`,
            });
          } else {
            assert.strictEqual(byPath.has('/relations/-'), false);
          }
        },
      ),
      { numRuns: 150 },
    );

    assert.throws(
      () => buildCreateTestCasePatch({ title: '   ' }),
      AzureDevOpsValidationError,
    );
  });

  void it('wrapSuiteAttachFailure preserves error subclass and wraps non-Error throwables into AzureDevOpsError', async () => {
    const errorFactories = [
      {
        ctor: AzureDevOpsValidationError,
        make: (m: string) => new AzureDevOpsValidationError(m),
      },
      {
        ctor: AzureDevOpsAuthenticationError,
        make: (m: string) => new AzureDevOpsAuthenticationError(m),
      },
      {
        ctor: AzureDevOpsPermissionError,
        make: (m: string) => new AzureDevOpsPermissionError(m),
      },
      {
        ctor: AzureDevOpsResourceNotFoundError,
        make: (m: string) => new AzureDevOpsResourceNotFoundError(m),
      },
      {
        ctor: AzureDevOpsError,
        make: (m: string) => new Error(m),
      },
    ] as const;

    await fc.assert(
      fc.property(
        positiveIntArb,
        positiveIntArb,
        positiveIntArb,
        fc.constantFrom(...errorFactories),
        segArb,
        (workItemId, planId, suiteId, factory, detail) => {
          const wrapped = wrapSuiteAttachFailure(
            workItemId,
            planId,
            suiteId,
            factory.make(detail),
          );
          assert.strictEqual(wrapped.constructor, factory.ctor);
          assert.ok(
            wrapped.message.includes(`Test Case work item ${workItemId}`),
          );
          assert.ok(
            wrapped.message.includes(`plan ${planId}, suite ${suiteId}`),
          );
          assert.ok(wrapped.message.includes(detail));
          assert.ok(wrapped.message.includes('add_test_cases_to_suite'));
        },
      ),
      { numRuns: 100 },
    );

    // Non-Error throwables (strings, numbers, objects, null)
    for (const nonError of ['plain-failure', 503, { reason: 'boom' }, null]) {
      const wrapped = wrapSuiteAttachFailure(11, 22, 33, nonError);
      assert.strictEqual(wrapped.constructor, AzureDevOpsError);
      assert.ok(wrapped.message.includes(String(nonError)));
      assert.ok(wrapped.message.includes('Test Case work item 11'));
    }
  });
});

void describe('Wave A pure core 8: analytics metric-presets properties', () => {
  const metricNames = [
    'pipeline_pass_rate',
    'pipeline_duration_percentiles',
    'flaky_tests',
    'failed_tests',
    'work_item_cycle_time',
    'work_item_counts',
  ] as const;

  void it('compileAnalyticsMetricPreset is deterministic, formats UTC bounds independently, passes validateAnalyticsQuery across optional filter subsets, and executes filterRow & enrichRow', async () => {
    const labelArb = fc.string({
      unit: fc.constantFrom('a', 'B', '1', "'", ' ', '/', '-'),
      minLength: 1,
      maxLength: 16,
    });
    const pad2 = (n: number): string => String(n).padStart(2, '0');

    await fc.assert(
      fc.property(
        fc.constantFrom(...metricNames),
        fc.integer({ min: 1_577_836_800_000, max: 1_924_905_600_000 }),
        fc.option(fc.integer({ min: 1, max: 90 }), { nil: undefined }),
        fc.option(fc.constant('2026-01-01T00:00:00Z'), { nil: undefined }),
        fc.option(fc.constant('2026-03-01T23:59:59Z'), { nil: undefined }),
        fc.option(labelArb, { nil: undefined }),
        fc.option(labelArb, { nil: undefined }),
        fc.option(fc.constantFrom<'Build' | 'Release'>('Build', 'Release'), {
          nil: undefined,
        }),
        fc.option(labelArb, { nil: undefined }),
        fc.option(labelArb, { nil: undefined }),
        fc.option(labelArb, { nil: undefined }),
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        (
          metric,
          nowMs,
          days,
          startDate,
          endDate,
          pipelineName,
          branchName,
          workflow,
          workItemType,
          areaPath,
          iterationPath,
          denom,
          rawNum,
        ) => {
          const now = new Date(nowMs);
          const input: GetAnalyticsMetricsInput = {
            metric,
            scope: 'project',
            version: 'v3.0-preview',
            days,
            startDate,
            endDate,
            pipelineName,
            branchName,
            workflow,
            workItemType,
            areaPath,
            iterationPath,
          };

          const compiledA = compileAnalyticsMetricPreset(input, now);
          const compiledB = compileAnalyticsMetricPreset(
            input,
            new Date(nowMs),
          );
          assert.strictEqual(compiledA.entitySet, compiledB.entitySet);
          assert.strictEqual(compiledA.apply, compiledB.apply);
          assert.strictEqual(compiledA.orderby, compiledB.orderby);

          // Every compiled preset query MUST satisfy all Analytics OData guardrails
          const validated = validateAnalyticsQuery({
            entitySet: compiledA.entitySet,
            apply: compiledA.apply,
            orderby: compiledA.orderby,
          });
          assert.strictEqual(validated.entitySet, compiledA.entitySet);
          assert.strictEqual(validated.apply, compiledA.apply);

          // Independent UTC date oracle using Date.prototype.getUTC*
          if (days !== undefined) {
            const lookback = new Date(nowMs - days * 86_400_000);
            const expectedDateSk =
              lookback.getUTCFullYear() * 10_000 +
              (lookback.getUTCMonth() + 1) * 100 +
              lookback.getUTCDate();
            const expectedIsoUtc =
              `${lookback.getUTCFullYear()}-${pad2(lookback.getUTCMonth() + 1)}-${pad2(lookback.getUTCDate())}` +
              `T${pad2(lookback.getUTCHours())}:${pad2(lookback.getUTCMinutes())}:${pad2(lookback.getUTCSeconds())}Z`;
            assert.ok(expectedDateSk >= 19700101 && expectedDateSk <= 21000101);
            // Milliseconds must be truncated from ISO DateTimeOffset
            assert.strictEqual(
              compiledA.apply.includes(
                `.${String(lookback.getUTCMilliseconds()).padStart(3, '0')}Z`,
              ),
              false,
            );
            if (metric === 'work_item_counts') {
              assert.ok(
                compiledA.apply.includes(`ChangedDate ge ${expectedIsoUtc}`),
              );
            } else {
              assert.ok(compiledA.apply.includes(String(expectedDateSk)));
            }
          }

          // OData single-quote escaping on applicable string filters
          const isWorkItemMetric =
            metric === 'work_item_cycle_time' || metric === 'work_item_counts';
          const isTestMetric =
            metric === 'flaky_tests' || metric === 'failed_tests';
          const applicableStrings = isWorkItemMetric
            ? [workItemType, areaPath, iterationPath]
            : isTestMetric
              ? [pipelineName, branchName, workflow]
              : [pipelineName, branchName];
          for (const rawFilter of applicableStrings) {
            if (rawFilter !== undefined) {
              const escaped = `'${rawFilter.replace(/'/g, "''")}'`;
              assert.ok(compiledA.apply.includes(escaped));
            }
          }

          // When no applicable filters are present, only work_item_cycle_time keeps its mandatory StateCategory filter
          const hasAnyApplicableFilter =
            days !== undefined ||
            startDate !== undefined ||
            endDate !== undefined ||
            applicableStrings.some((v) => v !== undefined);
          if (!hasAnyApplicableFilter) {
            if (metric === 'work_item_cycle_time') {
              assert.ok(
                compiledA.apply.startsWith(
                  "filter(StateCategory eq 'Completed')/groupby(",
                ),
              );
            } else {
              assert.ok(compiledA.apply.startsWith('groupby('));
            }
          }

          // Exercise filterRow on flaky_tests and failed_tests
          if (compiledA.filterRow) {
            const countKey =
              metric === 'flaky_tests' ? 'FlakyCount' : 'FailedCount';
            assert.strictEqual(compiledA.filterRow({ [countKey]: 0 }), false);
            assert.strictEqual(compiledA.filterRow({ [countKey]: -5 }), false);
            assert.strictEqual(compiledA.filterRow({}), false);
            assert.strictEqual(
              compiledA.filterRow({ [countKey]: Number.NaN }),
              false,
            );
            assert.strictEqual(
              compiledA.filterRow({ [countKey]: denom }),
              true,
            );
          }

          // Exercise enrichRow for both zero and positive denominators
          if (compiledA.enrichRow) {
            const num = Math.min(rawNum, denom);
            const expectedPct = Math.round((num / denom) * 10_000) / 100;

            const zeroDenom = compiledA.enrichRow({
              TotalRuns: 0,
              SucceededRuns: num,
              TotalResults: 0,
              FlakyCount: num,
              FailedCount: num,
            });
            const posDenom = compiledA.enrichRow({
              TotalRuns: denom,
              SucceededRuns: num,
              TotalResults: denom,
              FlakyCount: num,
              FailedCount: num,
            });

            const rateKey =
              metric === 'pipeline_pass_rate'
                ? 'PassRatePercent'
                : metric === 'flaky_tests'
                  ? 'FlakyRatePercent'
                  : 'FailRatePercent';
            assert.strictEqual(zeroDenom[rateKey], 0);
            assert.strictEqual(posDenom[rateKey], expectedPct);
            assert.ok(
              typeof posDenom[rateKey] === 'number' &&
                posDenom[rateKey] >= 0 &&
                posDenom[rateKey] <= 100,
            );
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

void describe('Wave A pure core 9: create-commit commit-staging properties', () => {
  void it('stageCommitChanges composes multi-edit search/replace cleanly and cancels add+delete pairs', async () => {
    await fc.assert(
      fc.property(
        dirSegArb,
        fc.stringMatching(/^[a-zA-Z0-9 _-]{3,16}$/),
        fc.stringMatching(/^[a-zA-Z0-9 _$&-]{3,16}$/),
        (fileName, middleToken, finalToken) => {
          const middle = `MID_${middleToken}`;
          const finalVal = `FIN_${finalToken}`;
          const path = `src/${fileName}.ts`;
          const headFiles = new Map<string, HeadFileSnapshot>([
            [path, { content: 'const v = "START";\n', exists: true }],
          ]);

          // Sequential multi-edit composition on the same file (including literal $& without regex substitution)
          const planned = stageCommitChanges(
            [
              { path: `/${path}`, search: 'START', replace: middle },
              { path, search: middle, replace: finalVal },
            ],
            headFiles,
          );
          assert.deepStrictEqual(planned, [
            {
              kind: 'edit',
              path: `/${path}`,
              content: `const v = "${finalVal}";\n`,
            },
          ]);

          // Add a new file then delete it in the same commit -> cancels out completely
          const addPatch = [
            '--- /dev/null',
            `+++ b/tmp/${fileName}.txt`,
            '@@ -0,0 +1,1 @@',
            `+${middle}`,
            '',
          ].join('\n');
          const delPatch = [
            `--- a/tmp/${fileName}.txt`,
            '+++ /dev/null',
            '@@ -1,1 +0,0 @@',
            `-${middle}`,
            '',
          ].join('\n');

          assert.throws(
            () =>
              stageCommitChanges(
                [{ patch: addPatch }, { patch: delPatch }],
                headFiles,
              ),
            AzureDevOpsError,
          );

          // Add+delete cancellation alongside another real edit omits the cancelled file
          const mixed = stageCommitChanges(
            [
              { patch: addPatch },
              { path, search: 'START', replace: middle },
              { patch: delPatch },
            ],
            headFiles,
          );
          assert.deepStrictEqual(mixed, [
            {
              kind: 'edit',
              path,
              content: `const v = "${middle}";\n`,
            },
          ]);
        },
      ),
      { numRuns: 80 },
    );
  });

  void it('randomized stateful command sequences over stageCommitChanges, applyStagedChange, and getRequiredHeadFetch satisfy all 6 staging invariants', async () => {
    const makeAddPatch = (relPath: string, line: string): string =>
      [
        '--- /dev/null',
        `+++ b/${relPath}`,
        '@@ -0,0 +1,1 @@',
        `+${line}`,
        '',
      ].join('\n');

    const makeEditPatch = (
      relPath: string,
      oldLine: string,
      newLine: string,
    ): string =>
      [
        `--- a/${relPath}`,
        `+++ b/${relPath}`,
        '@@ -1,1 +1,1 @@',
        `-${oldLine}`,
        `+${newLine}`,
        '',
      ].join('\n');

    const makeDeletePatch = (relPath: string, oldLine: string): string =>
      [
        `--- a/${relPath}`,
        '+++ /dev/null',
        '@@ -1,1 +0,0 @@',
        `-${oldLine}`,
        '',
      ].join('\n');

    const snapshotMap = (
      map: ReadonlyMap<string, StagedFileState>,
    ): Array<readonly [string, StagedFileState]> =>
      [...map.entries()].map(([k, v]) => [k, { ...v }] as const);

    type ModelEntry =
      | { readonly status: 'unstaged' }
      | {
          readonly status: 'live';
          readonly path: string;
          readonly existsAtHead: boolean;
          readonly line: string;
        }
      | {
          readonly status: 'deleted';
          readonly path: string;
          readonly existsAtHead: boolean;
        };

    type OpKind = 'add' | 'edit' | 'search-replace' | 'delete';

    const commandArb = fc.record({
      fileIdx: fc.integer({ min: 0, max: 2 }),
      op: fc.constantFrom<OpKind>('add', 'edit', 'search-replace', 'delete'),
      leadingSlash: fc.boolean(),
      token: dirSegArb,
    });

    await fc.assert(
      fc.property(
        fc.tuple(fc.boolean(), fc.boolean(), fc.boolean()),
        fc.tuple(dirSegArb, dirSegArb, dirSegArb),
        fc.array(commandArb, { minLength: 4, maxLength: 14 }),
        (headPresence, initTokens, commands) => {
          const relPaths = ['src/f0.txt', 'src/f1.txt', 'src/f2.txt'] as const;
          const headFiles = new Map<string, HeadFileSnapshot>();
          const headLineByKey = new Map<string, string>();
          for (let i = 0; i < relPaths.length; i += 1) {
            const relPath = relPaths[i];
            if (relPath !== undefined && headPresence[i]) {
              const line = `HEAD_${i}_${initTokens[i]}`;
              headFiles.set(relPath, {
                content: `${line}\n`,
                exists: true,
              });
              headLineByKey.set(relPath, line);
            }
          }

          let staged: ReadonlyMap<string, StagedFileState> = new Map();
          const model = new Map<string, ModelEntry>(
            relPaths.map((p) => [p, { status: 'unstaged' }]),
          );
          const modelOrder: string[] = [];
          const validChanges: FileChange[] = [];

          for (let step = 0; step < commands.length; step += 1) {
            const cmd = commands[step];
            assert.ok(cmd);
            const relPath = relPaths[cmd.fileIdx];
            assert.ok(relPath !== undefined);
            const wirePath = cmd.leadingSlash ? `/${relPath}` : relPath;
            const newLine = `S${step}_${cmd.token}`;
            const curModel = model.get(relPath) ?? { status: 'unstaged' };
            const headLine = headLineByKey.get(relPath);
            const activeLine =
              curModel.status === 'live'
                ? curModel.line
                : (headLine ?? 'MISSING_SENTINEL');

            let fileChange: FileChange;
            if (cmd.op === 'add') {
              fileChange = {
                path: cmd.leadingSlash ? wirePath : undefined,
                patch: makeAddPatch(relPath, newLine),
              };
            } else if (cmd.op === 'edit') {
              fileChange = {
                path: cmd.leadingSlash ? wirePath : undefined,
                patch: makeEditPatch(relPath, activeLine, newLine),
              };
            } else if (cmd.op === 'delete') {
              fileChange = {
                path: cmd.leadingSlash ? wirePath : undefined,
                patch: makeDeletePatch(relPath, activeLine),
              };
            } else {
              fileChange = {
                path: wirePath,
                search: activeLine,
                replace: newLine,
              };
            }

            const parsed = parseCommitChange(fileChange);
            assert.strictEqual(parsed.key, normalizeRepoPathKey(relPath));

            // Invariant 6b: getRequiredHeadFetch returns undefined for already-staged keys and for add patches
            const fetchReq = getRequiredHeadFetch(staged, parsed);
            if (staged.has(parsed.key) || cmd.op === 'add') {
              assert.strictEqual(fetchReq, undefined);
            } else {
              assert.ok(fetchReq !== undefined);
              assert.strictEqual(
                fetchReq.allowMissing,
                cmd.op === 'search-replace',
              );
            }

            const headSnapshot = fetchReq
              ? (headFiles.get(relPath) ??
                (fetchReq.allowMissing
                  ? { content: '', exists: false }
                  : undefined))
              : undefined;

            const beforeSnapshot = snapshotMap(staged);

            // Invariant 2: edit, search-replace, or delete after prior delete throws AzureDevOpsError
            if (curModel.status === 'deleted' && cmd.op !== 'add') {
              assert.throws(
                () => applyStagedChange(staged, parsed, headSnapshot),
                AzureDevOpsError,
              );
              // Invariant 6a: input map is never mutated on failure
              assert.deepStrictEqual(snapshotMap(staged), beforeSnapshot);
              continue;
            }

            // Invariant 4: duplicate add on an already-staged live file throws AzureDevOpsError
            if (curModel.status === 'live' && cmd.op === 'add') {
              assert.throws(
                () => applyStagedChange(staged, parsed, headSnapshot),
                AzureDevOpsError,
              );
              assert.deepStrictEqual(snapshotMap(staged), beforeSnapshot);
              continue;
            }

            // Invariant 5: edit or delete patch (or search-replace) against a missing HEAD file throws
            if (
              curModel.status === 'unstaged' &&
              cmd.op !== 'add' &&
              headLine === undefined
            ) {
              assert.throws(
                () => applyStagedChange(staged, parsed, headSnapshot),
                AzureDevOpsError,
              );
              assert.throws(
                () => stageCommitChanges([fileChange], headFiles),
                AzureDevOpsError,
              );
              assert.deepStrictEqual(snapshotMap(staged), beforeSnapshot);
              continue;
            }

            const nextStaged = applyStagedChange(staged, parsed, headSnapshot);
            // Invariant 6a: applyStagedChange must not mutate its input ReadonlyMap
            assert.deepStrictEqual(snapshotMap(staged), beforeSnapshot);
            assert.notStrictEqual(nextStaged, staged);

            if (!modelOrder.includes(relPath)) {
              modelOrder.push(relPath);
            }

            const canonicalPath =
              curModel.status === 'unstaged'
                ? cmd.op === 'search-replace'
                  ? wirePath
                  : cmd.leadingSlash
                    ? wirePath
                    : relPath
                : curModel.path;

            if (cmd.op === 'delete') {
              const existsAtHead =
                curModel.status === 'unstaged'
                  ? headLine !== undefined
                  : curModel.existsAtHead;
              model.set(relPath, {
                status: 'deleted',
                path: canonicalPath,
                existsAtHead,
              });
            } else if (cmd.op === 'add') {
              // Invariant 3: delete followed by add on existing HEAD file preserves existsAtHead: true
              const existsAtHead =
                curModel.status === 'deleted' ? curModel.existsAtHead : false;
              model.set(relPath, {
                status: 'live',
                path: canonicalPath,
                existsAtHead,
                line: newLine,
              });
            } else {
              const existsAtHead =
                curModel.status === 'unstaged'
                  ? headLine !== undefined
                  : curModel.existsAtHead;
              model.set(relPath, {
                status: 'live',
                path: canonicalPath,
                existsAtHead,
                line: newLine,
              });
            }

            staged = nextStaged;
            validChanges.push(fileChange);
          }

          // Reconcile final planned changes against independent reference model
          const expectedPlanned: PlannedCommitChange[] = modelOrder.flatMap(
            (key): PlannedCommitChange[] => {
              const entry = model.get(key);
              if (!entry || entry.status === 'unstaged') {
                return [];
              }
              if (entry.status === 'deleted') {
                return entry.existsAtHead
                  ? [{ kind: 'delete' as const, path: entry.path }]
                  : [];
              }
              return [
                {
                  kind: entry.existsAtHead
                    ? ('edit' as const)
                    : ('add' as const),
                  path: entry.path,
                  content: `${entry.line}\n`,
                },
              ];
            },
          );

          if (expectedPlanned.length === 0) {
            assert.throws(
              () => finalizeStagedChanges(staged),
              AzureDevOpsError,
            );
            assert.throws(
              () => stageCommitChanges(validChanges, headFiles),
              AzureDevOpsError,
            );
          } else {
            assert.deepStrictEqual(
              finalizeStagedChanges(staged),
              expectedPlanned,
            );
            assert.deepStrictEqual(
              stageCommitChanges(validChanges, headFiles),
              expectedPlanned,
            );
          }
        },
      ),
      { numRuns: 120 },
    );

    // Direct property targeting all 6 invariants deterministically on every run
    await fc.assert(
      fc.property(dirSegArb, dirSegArb, dirSegArb, (fileSlug, v1, v2) => {
        const relPath = `src/${fileSlug}.txt`;
        const missingPath = `src/missing-${fileSlug}.txt`;
        const headLine = `OLD_${v1}`;
        const newLine = `NEW_${v2}`;
        const headFiles = new Map<string, HeadFileSnapshot>([
          [relPath, { content: `${headLine}\n`, exists: true }],
        ]);

        const delChange: FileChange = {
          patch: makeDeletePatch(relPath, headLine),
        };
        const addChange: FileChange = {
          patch: makeAddPatch(relPath, newLine),
        };
        const editChange: FileChange = {
          patch: makeEditPatch(relPath, headLine, newLine),
        };
        const srChange: FileChange = {
          path: relPath,
          search: headLine,
          replace: newLine,
        };

        // 1. Deleting an existing HEAD file emits { kind: 'delete', path }
        assert.deepStrictEqual(stageCommitChanges([delChange], headFiles), [
          { kind: 'delete', path: relPath },
        ]);

        // 2. Edit, search-replace, or delete after prior delete throws AzureDevOpsError
        for (const afterDel of [editChange, srChange, delChange]) {
          assert.throws(
            () => stageCommitChanges([delChange, afterDel], headFiles),
            AzureDevOpsError,
          );
        }

        // 3. Delete followed by add on existing HEAD file preserves existsAtHead: true -> emits 'edit'
        assert.deepStrictEqual(
          stageCommitChanges([delChange, addChange], headFiles),
          [{ kind: 'edit', path: relPath, content: `${newLine}\n` }],
        );

        // 4. Duplicate add on already-staged live file throws
        const addMissing: FileChange = {
          patch: makeAddPatch(missingPath, newLine),
        };
        assert.throws(
          () => stageCommitChanges([addMissing, addMissing], headFiles),
          AzureDevOpsError,
        );

        // 5. Edit or delete patch against missing HEAD file throws
        assert.throws(
          () =>
            stageCommitChanges(
              [{ patch: makeEditPatch(missingPath, headLine, newLine) }],
              headFiles,
            ),
          AzureDevOpsError,
        );
        assert.throws(
          () =>
            stageCommitChanges(
              [{ patch: makeDeletePatch(missingPath, headLine) }],
              headFiles,
            ),
          AzureDevOpsError,
        );

        // 6. applyStagedChange does not mutate input map & getRequiredHeadFetch returns undefined for staged/add
        const emptyStaged: ReadonlyMap<string, StagedFileState> = new Map();
        const parsedAdd = parseCommitChange(addMissing);
        assert.strictEqual(
          getRequiredHeadFetch(emptyStaged, parsedAdd),
          undefined,
        );
        const afterAdd = applyStagedChange(emptyStaged, parsedAdd);
        assert.strictEqual(emptyStaged.size, 0);
        assert.strictEqual(afterAdd.size, 1);

        const parsedEditAfterAdd = parseCommitChange({
          patch: makeEditPatch(missingPath, newLine, `AFTER_${v2}`),
        });
        assert.strictEqual(
          getRequiredHeadFetch(afterAdd, parsedEditAfterAdd),
          undefined,
        );
        const beforeEditSnap = snapshotMap(afterAdd);
        const afterEdit = applyStagedChange(afterAdd, parsedEditAfterAdd);
        assert.deepStrictEqual(snapshotMap(afterAdd), beforeEditSnap);
        assert.strictEqual(
          afterEdit.get(normalizeRepoPathKey(missingPath))?.content,
          `AFTER_${v2}\n`,
        );
      }),
      { numRuns: 80 },
    );
  });

  void it('planCommitHeadFetches produces the exact same ordered HEAD fetch set as sequential getRequiredHeadFetch calls', async () => {
    const makeAddPatch = (relPath: string, line: string): string =>
      [
        '--- /dev/null',
        `+++ b/${relPath}`,
        '@@ -0,0 +1,1 @@',
        `+${line}`,
        '',
      ].join('\n');

    const makeEditPatch = (
      relPath: string,
      oldLine: string,
      newLine: string,
    ): string =>
      [
        `--- a/${relPath}`,
        `+++ b/${relPath}`,
        '@@ -1,1 +1,1 @@',
        `-${oldLine}`,
        `+${newLine}`,
        '',
      ].join('\n');

    const makeDeletePatch = (relPath: string, oldLine: string): string =>
      [
        `--- a/${relPath}`,
        '+++ /dev/null',
        '@@ -1,1 +0,0 @@',
        `-${oldLine}`,
        '',
      ].join('\n');

    type OpKind = 'add' | 'edit' | 'search-replace' | 'delete';
    const commandArb = fc.record({
      fileIdx: fc.integer({ min: 0, max: 3 }),
      op: fc.constantFrom<OpKind>('add', 'edit', 'search-replace', 'delete'),
      leadingSlash: fc.boolean(),
      explicitPath: fc.boolean(),
      token: dirSegArb,
    });

    await fc.assert(
      fc.property(
        fc.array(commandArb, { minLength: 0, maxLength: 16 }),
        (commands) => {
          const relPaths = [
            'src/f0.txt',
            'src/f1.txt',
            'src/f2.txt',
            'src/f3.txt',
          ] as const;

          const changes: FileChange[] = commands.map((cmd, idx) => {
            const relPath = relPaths[cmd.fileIdx];
            assert.ok(relPath !== undefined);
            const wirePath = cmd.leadingSlash ? `/${relPath}` : relPath;
            const line = `L_${idx}_${cmd.token}`;
            if (cmd.op === 'add') {
              return {
                path: cmd.explicitPath ? wirePath : undefined,
                patch: makeAddPatch(relPath, line),
              };
            }
            if (cmd.op === 'edit') {
              return {
                path: cmd.explicitPath ? wirePath : undefined,
                patch: makeEditPatch(relPath, 'OLD', line),
              };
            }
            if (cmd.op === 'delete') {
              return {
                path: cmd.explicitPath ? wirePath : undefined,
                patch: makeDeletePatch(relPath, 'OLD'),
              };
            }
            return {
              path: wirePath,
              search: 'OLD',
              replace: line,
            };
          });

          // Sequential oracle using getRequiredHeadFetch
          const sequentialStaged = new Map<string, StagedFileState>();
          const sequentialFetches: Array<{
            path: string;
            allowMissing: boolean;
          }> = [];

          for (const change of changes) {
            const parsed = parseCommitChange(change);
            const fetchReq = getRequiredHeadFetch(sequentialStaged, parsed);
            if (fetchReq) {
              sequentialFetches.push({
                path: fetchReq.path,
                allowMissing: fetchReq.allowMissing,
              });
            }
            // Once a key is processed (including via add), it becomes staged
            if (!sequentialStaged.has(parsed.key)) {
              sequentialStaged.set(parsed.key, {
                path:
                  parsed.mode === 'search-replace'
                    ? parsed.path
                    : parsed.parsed.targetPath,
                existsAtHead:
                  parsed.mode === 'search-replace' ||
                  parsed.parsed.kind !== 'add',
                deleted:
                  parsed.mode === 'patch' && parsed.parsed.kind === 'delete',
                content: '',
              });
            }
          }

          const plan = planCommitHeadFetches(changes);
          assert.strictEqual(plan.parsedChanges.length, changes.length);
          assert.deepStrictEqual(
            plan.requiredHeadFetches.map(({ path, allowMissing }) => ({
              path,
              allowMissing,
            })),
            sequentialFetches,
          );

          // All planned fetch keys must be unique and match normalized paths
          const seenKeys = new Set<string>();
          for (const fetchReq of plan.requiredHeadFetches) {
            assert.strictEqual(
              fetchReq.key,
              normalizeRepoPathKey(fetchReq.path),
            );
            assert.strictEqual(seenKeys.has(fetchReq.key), false);
            seenKeys.add(fetchReq.key);
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

void describe('Wave A pure core 10: shared http-primitives properties', () => {
  void it('isSameOrigin enforces http/https schemes and rejects credentials', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom('http:', 'https:'),
        fc.constantFrom('dev.azure.com', 'ado.corp.local', '127.0.0.1'),
        dirSegArb,
        dirSegArb,
        (scheme, host, pathA, pathB) => {
          const urlA = `${scheme}//${host}/${pathA}`;
          const urlB = `${scheme}//${host}/${pathB}?x=1`;
          assert.strictEqual(isSameOrigin(urlA, urlB), true);
          assert.strictEqual(isSameOrigin(urlB, urlA), true);

          // Credentials in either URL must be rejected
          assert.strictEqual(
            isSameOrigin(`${scheme}//user:pass@${host}/${pathA}`, urlB),
            false,
          );
          assert.strictEqual(
            isSameOrigin(urlA, `${scheme}//user@${host}/${pathB}`),
            false,
          );

          // Cross-scheme must be rejected
          const otherScheme = scheme === 'https:' ? 'http:' : 'https:';
          assert.strictEqual(
            isSameOrigin(`${otherScheme}//${host}/${pathA}`, urlB),
            false,
          );
        },
      ),
      { numRuns: 100 },
    );

    assert.strictEqual(
      isSameOrigin('file:///etc/passwd', 'file:///etc/hosts'),
      false,
    );
    assert.strictEqual(
      isSameOrigin('ftp://dev.azure.com/a', 'ftp://dev.azure.com/b'),
      false,
    );
    assert.strictEqual(
      isSameOrigin('not-a-url', 'https://dev.azure.com'),
      false,
    );
  });

  void it('sanitizeUrlForError strips credentials/query/hash, buildRequestUrl preserves hash, and extractHeader is case-insensitive', async () => {
    await fc.assert(
      fc.property(
        dirSegArb,
        dirSegArb,
        dirSegArb,
        dirSegArb,
        dirSegArb,
        (user, secretRaw, seg, queryRaw, hashSeg) => {
          const secret = `SECRET_TOKEN_${secretRaw}`;
          const queryVal = `QUERY_VALUE_${queryRaw}`;
          const raw = `https://${user}:${secret}@dev.azure.com/p/${seg}?token=${queryVal}#${hashSeg}`;
          const sanitized = sanitizeUrlForError(raw);
          assert.strictEqual(sanitized, `https://dev.azure.com/p/${seg}`);
          assert.strictEqual(sanitized.includes('@'), false);
          assert.strictEqual(sanitized.includes('?'), false);
          assert.strictEqual(sanitized.includes('#'), false);
          assert.strictEqual(sanitized.includes(secret), false);
          assert.strictEqual(sanitized.includes(queryVal), false);

          const built = buildRequestUrl(
            `https://dev.azure.com/${seg}?existing=1#${hashSeg}`,
            { 'api-version': '7.1', skip: undefined, q: queryVal },
          );
          assert.ok(built.endsWith(`#${hashSeg}`));
          const parsed = new URL(built);
          assert.strictEqual(parsed.searchParams.get('existing'), '1');
          assert.strictEqual(parsed.searchParams.get('api-version'), '7.1');
          assert.strictEqual(parsed.searchParams.get('q'), queryVal);
          assert.strictEqual(parsed.searchParams.has('skip'), false);
          assert.strictEqual(parsed.hash, `#${hashSeg}`);

          // Case-insensitive header lookup over plain record & Fetch Headers
          const record = { 'X-Custom-Token': queryVal };
          assert.strictEqual(extractHeader(record, 'x-custom-token'), queryVal);
          assert.strictEqual(extractHeader(record, 'X-CUSTOM-TOKEN'), queryVal);
          const fetchHeaders = new Headers({ 'X-Custom-Token': queryVal });
          assert.strictEqual(
            extractHeader(fetchHeaders, 'x-custom-token'),
            queryVal,
          );
        },
      ),
      { numRuns: 100 },
    );

    assert.strictEqual(sanitizeUrlForError('not a url'), '(invalid url)');
    assert.strictEqual(extractHeader(null, 'etag'), undefined);
  });

  void it('parseRetryAfterValue always returns a valid Date bounded in [nowMs, nowMs + 86_400_000] with strict numeric/date/fallback rules', async () => {
    const MAX_WINDOW_MS = 86_400_000;
    const DEFAULT_FALLBACK_MS = 60_000;
    const nowMsArb = fc.integer({ min: 0, max: 4_102_444_800_000 });

    const assertBoundedValid = (d: Date, nowMs: number): void => {
      const ms = d.getTime();
      assert.strictEqual(Number.isNaN(ms), false);
      assert.ok(ms >= nowMs, `expected ${ms} >= ${nowMs}`);
      assert.ok(
        ms <= nowMs + MAX_WINDOW_MS,
        `expected ${ms} <= ${nowMs + MAX_WINDOW_MS}`,
      );
    };

    // Non-negative integer strings (in-range, > 86400, and huge overflow strings)
    await fc.assert(
      fc.property(
        nowMsArb,
        fc.integer({ min: 0, max: 86_400 }),
        fc.integer({ min: 86_401, max: 10_000_000 }),
        fc.constantFrom('999999999999999', '9'.repeat(400)),
        fc.constantFrom('', ' ', '  \t'),
        (nowMs, inRangeSec, overSec, overflowStr, pad) => {
          const inRange = parseRetryAfterValue(
            `${pad}${inRangeSec}${pad}`,
            nowMs,
          );
          assertBoundedValid(inRange, nowMs);
          assert.strictEqual(inRange.getTime(), nowMs + inRangeSec * 1000);

          const clampedOver = parseRetryAfterValue(
            `${pad}${overSec}${pad}`,
            nowMs,
          );
          assertBoundedValid(clampedOver, nowMs);
          assert.strictEqual(clampedOver.getTime(), nowMs + MAX_WINDOW_MS);

          const clampedOverflow = parseRetryAfterValue(overflowStr, nowMs);
          assertBoundedValid(clampedOverflow, nowMs);
          assert.strictEqual(clampedOverflow.getTime(), nowMs + MAX_WINDOW_MS);
        },
      ),
      { numRuns: 120 },
    );

    // Negative, float, scientific-notation, signed positive, malformed, blank, and undefined inputs fall back to nowMs + 60_000
    await fc.assert(
      fc.property(
        nowMsArb,
        fc.oneof(
          fc.integer({ min: -100_000, max: -1 }).map(String),
          fc.integer({ min: 1, max: 100_000 }).map((n) => `+${n}`),
          fc.integer({ min: 0, max: 50_000 }).map((n) => `${n}.5`),
          fc.integer({ min: 1, max: 9 }).map((n) => `${n}e5`),
          fc.constantFrom(
            '-5',
            '-0',
            '1.5',
            '1e5',
            '1E2',
            '+10',
            '',
            '   ',
            '\t\n',
            'not-a-date',
            'invalid-retry-after',
            'Thu, 99 Xxx 2026 99:99:99 GMT',
            undefined,
          ),
        ),
        (nowMs, raw) => {
          const result = parseRetryAfterValue(raw, nowMs);
          assertBoundedValid(result, nowMs);
          assert.strictEqual(result.getTime(), nowMs + DEFAULT_FALLBACK_MS);
        },
      ),
      { numRuns: 150 },
    );

    // Past, in-window, and far-future RFC 9110 IMF-fixdate HTTP-dates
    await fc.assert(
      fc.property(
        nowMsArb,
        fc.integer({ min: 1, max: 100_000 }),
        fc.integer({ min: 1, max: 86_399 }),
        fc.integer({ min: 1, max: 100_000 }),
        (nowMs, pastSec, inWindowSec, futureExtraSec) => {
          const pastHttpDate = new Date(nowMs - pastSec * 1000).toUTCString();
          const parsedPast = parseRetryAfterValue(pastHttpDate, nowMs);
          assertBoundedValid(parsedPast, nowMs);
          assert.strictEqual(parsedPast.getTime(), nowMs);

          const inWindowTargetMs =
            Math.ceil(nowMs / 1000) * 1000 + inWindowSec * 1000;
          const inWindowHttpDate = new Date(inWindowTargetMs).toUTCString();
          const parsedInWindow = parseRetryAfterValue(
            `  ${inWindowHttpDate}  `,
            nowMs,
          );
          assertBoundedValid(parsedInWindow, nowMs);
          assert.strictEqual(
            parsedInWindow.getTime(),
            Math.min(
              nowMs + MAX_WINDOW_MS,
              Math.max(nowMs, Date.parse(inWindowHttpDate)),
            ),
          );

          const farFutureHttpDate = new Date(
            nowMs + MAX_WINDOW_MS + futureExtraSec * 1000,
          ).toUTCString();
          const parsedFuture = parseRetryAfterValue(farFutureHttpDate, nowMs);
          assertBoundedValid(parsedFuture, nowMs);
          assert.strictEqual(parsedFuture.getTime(), nowMs + MAX_WINDOW_MS);
        },
      ),
      { numRuns: 120 },
    );
  });

  void it('extractETag and extractRawETag handle weak, strong, unquoted, whitespace-padded, case-insensitive, and blank/undefined ETags', async () => {
    const etagTokenArb = fc.stringMatching(/^[a-zA-Z0-9._:-]{1,20}$/);
    const headerKeyArb = fc.constantFrom('etag', 'ETag', 'ETAG', 'eTaG');

    await fc.assert(
      fc.property(etagTokenArb, headerKeyArb, (tag, key) => {
        const strongHeader = `"${tag}"`;
        const weakHeader = `W/"${tag}"`;

        // Strong ETag (with surrounding whitespace in plain record & Fetch Headers)
        assert.strictEqual(extractETag({ [key]: `  ${strongHeader}  ` }), tag);
        assert.strictEqual(
          extractRawETag({ [key]: `  ${strongHeader}  ` }),
          strongHeader,
        );
        assert.strictEqual(
          extractETag(new Headers({ [key]: strongHeader })),
          tag,
        );
        assert.strictEqual(
          extractRawETag(new Headers({ [key]: strongHeader })),
          strongHeader,
        );

        // Weak ETag preserves W/"..." in extractRawETag and strips W/ + quotes in extractETag
        assert.strictEqual(extractETag({ [key]: `${weakHeader}  ` }), tag);
        assert.strictEqual(
          extractRawETag({ [key]: `  ${weakHeader}  ` }),
          weakHeader,
        );
        assert.strictEqual(
          extractETag(new Headers({ [key]: `  ${weakHeader}  ` })),
          tag,
        );
        assert.strictEqual(
          extractRawETag(new Headers({ [key]: `  ${weakHeader}  ` })),
          weakHeader,
        );

        // Unquoted ETag (including whitespace-padded and array-valued header records)
        assert.strictEqual(extractETag({ [key]: `  ${tag}  ` }), tag);
        assert.strictEqual(extractRawETag({ [key]: `  ${tag}  ` }), tag);
        assert.strictEqual(extractETag({ [key]: [strongHeader] }), tag);
        assert.strictEqual(
          extractRawETag({ [key]: [`  ${weakHeader}  `] }),
          weakHeader,
        );
      }),
      { numRuns: 120 },
    );

    // Blank / undefined / missing headers
    for (const emptyHeaders of [
      undefined,
      null,
      {},
      { ETag: '' },
      { etag: '   ' },
      new Headers(),
    ]) {
      assert.strictEqual(extractETag(emptyHeaders), undefined);
      assert.strictEqual(extractRawETag(emptyHeaders), undefined);
    }
    // Quote-only or empty weak validator yields undefined in extractETag
    assert.strictEqual(extractETag({ ETag: '""' }), undefined);
    assert.strictEqual(extractETag({ ETag: 'W/""' }), undefined);
    assert.strictEqual(extractRawETag({ ETag: '""' }), '""');
    assert.strictEqual(extractRawETag({ ETag: 'W/""' }), 'W/""');
  });
});

void describe('Wave A pure core 11: transport http-security-policy properties', () => {
  const octetArb = fc.integer({ min: 0, max: 255 });

  void it('parseIpAddress and normalizeTrustedProxies match IPv4 and IPv4-mapped IPv6 CIDRs consistently', async () => {
    await fc.assert(
      fc.property(
        octetArb,
        octetArb,
        octetArb,
        octetArb,
        octetArb,
        (a, b, c, d, otherA) => {
          const ipv4 = `${a}.${b}.${c}.${d}`;
          const parsed4 = parseIpAddress(ipv4);
          assert.ok(parsed4 !== undefined);
          assert.strictEqual(parsed4.family, 4);

          const mapped6 = `::ffff:${ipv4}`;
          const parsed6 = parseIpAddress(mapped6);
          assert.ok(parsed6 !== undefined);
          assert.strictEqual(parsed6.family, 6);

          // IPv4 /16 CIDR matches both raw IPv4 and IPv4-mapped IPv6 peers
          const matcher4 = normalizeTrustedProxies([`${a}.${b}.0.0/16`]);
          assert.strictEqual(matcher4.has(ipv4), true);
          assert.strictEqual(matcher4.has(mapped6), true);

          // IPv4-mapped IPv6 /112 CIDR matches the same IPv4 /16 subnet natively
          const matcher6 = normalizeTrustedProxies([
            `::ffff:${a}.${b}.0.0/112`,
          ]);
          assert.strictEqual(matcher6.has(ipv4), true);
          assert.strictEqual(matcher6.has(mapped6), true);

          if (otherA !== a) {
            assert.strictEqual(matcher4.has(`${otherA}.${b}.${c}.${d}`), false);
            assert.strictEqual(matcher6.has(`${otherA}.${b}.${c}.${d}`), false);
          }
        },
      ),
      { numRuns: 120 },
    );

    assert.strictEqual(parseIpAddress('01.2.3.4'), undefined);
    assert.strictEqual(parseIpAddress('256.0.0.1'), undefined);
    assert.throws(
      () => normalizeTrustedProxies(['10.0.0.0/33']),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => normalizeTrustedProxies(['2001:db8::/129']),
      AzureDevOpsValidationError,
    );
  });

  void it('normalizeTrustedProxies matches exact IPv4/IPv6 entries and full 8-hextet vs compressed IPv6 CIDRs consistently', async () => {
    const hextetArb = fc
      .integer({ min: 1, max: 0xffff })
      .map((n) => n.toString(16));
    const pad4 = (hex: string): string => hex.padStart(4, '0');
    const portArb = fc.integer({ min: 1, max: 65535 });

    await fc.assert(
      fc.property(
        octetArb,
        octetArb,
        octetArb,
        octetArb,
        hextetArb,
        hextetArb,
        hextetArb,
        hextetArb,
        hextetArb,
        portArb,
        (a, b, c, d, h1, h2, h3, h4, hostHextet, port) => {
          // Exact IPv4 entry matches IPv4, IPv4:port, ::ffff:IPv4, and [::ffff:IPv4]:port
          const exactV4 = `${a}.${b}.${c}.${d}`;
          const otherV4 = `${(a + 1) % 256}.${b}.${c}.${d}`;
          const exactV4Matcher = normalizeTrustedProxies([`  ${exactV4}  `]);
          assert.strictEqual(exactV4Matcher.size, 1);
          assert.strictEqual(exactV4Matcher.has(exactV4), true);
          assert.strictEqual(exactV4Matcher.has(`${exactV4}:${port}`), true);
          assert.strictEqual(exactV4Matcher.has(`::ffff:${exactV4}`), true);
          assert.strictEqual(
            exactV4Matcher.has(`[::FFFF:${exactV4}]:${port}`),
            true,
          );
          assert.strictEqual(exactV4Matcher.has(otherV4), false);

          // Exact IPv6 entry matches case-insensitively with or without brackets/port
          const exactV6 = `${h1}:${h2}:${h3}:${h4}::${hostHextet}`;
          const otherHostHextet = (
            (Number.parseInt(hostHextet, 16) + 1) % 0xffff || 1
          ).toString(16);
          const exactV6Matcher = normalizeTrustedProxies([
            `[${exactV6.toUpperCase()}]:${port}`,
          ]);
          assert.strictEqual(exactV6Matcher.size, 1);
          assert.strictEqual(exactV6Matcher.has(exactV6), true);
          assert.strictEqual(exactV6Matcher.has(exactV6.toUpperCase()), true);
          assert.strictEqual(exactV6Matcher.has(`[${exactV6}]:${port}`), true);
          assert.strictEqual(
            exactV6Matcher.has(`${h1}:${h2}:${h3}:${h4}::${otherHostHextet}`),
            false,
          );

          // Full 8-hextet and compressed IPv6 /64 CIDRs match both full and compressed addresses consistently
          const fullCidr = `${pad4(h1)}:${pad4(h2)}:${pad4(h3)}:${pad4(h4)}:0000:0000:0000:0000/64`;
          const compressedCidr = `${h1}:${h2}:${h3}:${h4}::/64`;
          const fullMatcher = normalizeTrustedProxies([fullCidr]);
          const compressedMatcher = normalizeTrustedProxies([compressedCidr]);

          const insideCompressed = `${h1}:${h2}:${h3}:${h4}::${hostHextet}`;
          const insideFull = `${pad4(h1)}:${pad4(h2)}:${pad4(h3)}:${pad4(h4)}:0000:0000:0000:${pad4(hostHextet)}`;
          const otherPrefixH1 = (
            (Number.parseInt(h1, 16) + 1) % 0xffff || 1
          ).toString(16);
          const outsideCompressed = `${otherPrefixH1}:${h2}:${h3}:${h4}::${hostHextet}`;
          const outsideFull = `${pad4(otherPrefixH1)}:${pad4(h2)}:${pad4(h3)}:${pad4(h4)}:0000:0000:0000:${pad4(hostHextet)}`;

          for (const candidate of [
            insideCompressed,
            insideFull,
            `[${insideCompressed}]:${port}`,
            `[${insideFull.toUpperCase()}]:${port}`,
          ]) {
            assert.strictEqual(fullMatcher.has(candidate), true);
            assert.strictEqual(compressedMatcher.has(candidate), true);
          }
          for (const outside of [outsideCompressed, outsideFull]) {
            assert.strictEqual(fullMatcher.has(outside), false);
            assert.strictEqual(compressedMatcher.has(outside), false);
          }
        },
      ),
      { numRuns: 120 },
    );
  });

  void it('normalizeClientIp and resolveClientRateLimitKeyFromParts enforce anti-spoofing, blank XFF fallback, rightmost untrusted hop, and all-trusted hop rules', async () => {
    const portArb = fc.integer({ min: 1, max: 65535 });
    const hextetArb = fc
      .integer({ min: 1, max: 0xffff })
      .map((n) => n.toString(16));
    const ipv4InNetArb = (firstOctet: number) =>
      fc
        .tuple(octetArb, octetArb, octetArb)
        .map(([b, c, d]) => `${firstOctet}.${b}.${c}.${d}`);
    const spoofedXffArb = fc.oneof(
      fc.string({ maxLength: 60 }),
      fc.array(fc.string({ maxLength: 24 }), { minLength: 0, maxLength: 4 }),
      fc.constant(undefined),
    );

    // 1. Untrusted rawRemoteAddress OR empty/undefined trustedProxies ignores arbitrary spoofed XFF strings and arrays
    await fc.assert(
      fc.property(
        ipv4InNetArb(203),
        fc.boolean(),
        fc.boolean(),
        portArb,
        spoofedXffArb,
        (clientIp, useMapped, usePort, port, spoofedXff) => {
          const rawRemote = useMapped
            ? usePort
              ? `[::FFFF:${clientIp}]:${port}`
              : `::ffff:${clientIp}`
            : usePort
              ? `${clientIp}:${port}`
              : `  ${clientIp}  `;
          const normalized = normalizeClientIp(rawRemote);
          assert.strictEqual(normalized, clientIp);
          assert.strictEqual(normalizeClientIp(normalized), normalized);

          const trustedOther = normalizeTrustedProxies(['10.0.0.0/8']);
          const emptyTrusted = normalizeTrustedProxies([]);

          assert.strictEqual(
            resolveClientRateLimitKeyFromParts(
              rawRemote,
              spoofedXff,
              undefined,
            ),
            normalized,
          );
          assert.strictEqual(
            resolveClientRateLimitKeyFromParts(
              rawRemote,
              spoofedXff,
              emptyTrusted,
            ),
            normalized,
          );
          assert.strictEqual(
            resolveClientRateLimitKeyFromParts(
              rawRemote,
              spoofedXff,
              trustedOther,
            ),
            normalized,
          );
        },
      ),
      { numRuns: 150 },
    );

    assert.strictEqual(
      resolveClientRateLimitKeyFromParts(
        undefined,
        '1.2.3.4',
        normalizeTrustedProxies(['10.0.0.0/8']),
      ),
      'unknown',
    );

    // 2. Trusted peer: blank/missing XFF returns remoteIp; mixed hops pick rightmost untrusted hop stripping :port and [IPv6]:port; all-trusted hops return hops[0]
    await fc.assert(
      fc.property(
        ipv4InNetArb(10),
        ipv4InNetArb(10),
        ipv4InNetArb(10),
        ipv4InNetArb(198),
        ipv4InNetArb(203),
        hextetArb,
        hextetArb,
        portArb,
        fc.boolean(),
        (
          proxyPeer,
          proxyHopA,
          proxyHopB,
          spoofedClient,
          realClientV4,
          v6H7,
          v6H8,
          port,
          useArrayHeader,
        ) => {
          const trusted = normalizeTrustedProxies(['10.0.0.0/8', 'fd00::/8']);
          const rawPeer = `::ffff:${proxyPeer}`;
          const expectedPeer = normalizeClientIp(rawPeer);

          // Blank / missing XFF returns remoteIp
          for (const blankXff of [undefined, '', '   ', ', , ', ['', '  ']]) {
            assert.strictEqual(
              resolveClientRateLimitKeyFromParts(rawPeer, blankXff, trusted),
              expectedPeer,
            );
          }

          // Mixed hops with IPv4:port client -> picks rightmost untrusted hop (realClientV4), ignoring spoofedClient
          const mixedV4Parts = [
            `${spoofedClient}:${port}`,
            ` ${realClientV4}:${port} `,
            `${proxyHopA}:${port}`,
            proxyHopB,
          ];
          const mixedV4Xff = useArrayHeader
            ? [
                mixedV4Parts.slice(0, 2).join(', '),
                mixedV4Parts.slice(2).join(', '),
              ]
            : mixedV4Parts.join(', ');
          assert.strictEqual(
            resolveClientRateLimitKeyFromParts(rawPeer, mixedV4Xff, trusted),
            realClientV4,
          );

          // Mixed hops with [IPv6]:port client -> picks rightmost untrusted hop stripped of brackets and port
          const realClientV6 = `2001:db8::${v6H7}:${v6H8}`;
          const mixedV6Parts = [
            spoofedClient,
            `[${realClientV6.toUpperCase()}]:${port}`,
            `[fd00::${v6H7}]:${port}`,
            proxyHopA,
          ];
          const mixedV6Xff = useArrayHeader
            ? mixedV6Parts
            : mixedV6Parts.join(', ');
          assert.strictEqual(
            resolveClientRateLimitKeyFromParts(rawPeer, mixedV6Xff, trusted),
            realClientV6,
          );

          // All-trusted hops -> returns normalized hops[0]
          const allTrustedParts = [
            `${proxyHopA}:${port}`,
            `[fd00::${v6H8}]:${port}`,
            proxyHopB,
          ];
          const allTrustedXff = useArrayHeader
            ? allTrustedParts
            : allTrustedParts.join(', ');
          assert.strictEqual(
            resolveClientRateLimitKeyFromParts(rawPeer, allTrustedXff, trusted),
            proxyHopA,
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('timingSafeTokenEqual is reflexive, symmetric, distinct, and length-invariant across UTF-8 strings', async () => {
    await fc.assert(
      fc.property(
        fc.string({ maxLength: 64 }),
        fc.string({ maxLength: 64 }),
        (a, b) => {
          assert.strictEqual(timingSafeTokenEqual(a, a), true);
          assert.strictEqual(timingSafeTokenEqual(b, b), true);
          assert.strictEqual(
            timingSafeTokenEqual(a, b),
            timingSafeTokenEqual(b, a),
          );
          assert.strictEqual(timingSafeTokenEqual(a, b), a === b);
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('validateHttpServerSecurityConfig fails closed on non-loopback and non-canonical loopback hosts unless authToken or allowUnauthenticated is set', async () => {
    const portArb = fc.option(fc.integer({ min: 1, max: 65535 }), {
      nil: undefined,
    });
    const loopbackArb = fc.constantFrom(
      '127.0.0.1',
      'localhost',
      'LOCALHOST',
      '::1',
      '[::1]',
    );
    const nonLoopbackArb = fc.constantFrom(
      '0.0.0.0',
      '::',
      '192.168.1.10',
      'mcp.contoso.internal',
      '2130706433',
      '0x7f000001',
      '127.1',
      '0177.0.0.1',
    );
    const blankTokenArb = fc.constantFrom(undefined, '', '   ', '\t');

    await fc.assert(
      fc.property(
        loopbackArb,
        portArb,
        blankTokenArb,
        fc.option(fc.boolean(), { nil: undefined }),
        (baseHost, port, authToken, allowUnauthenticated) => {
          const host =
            port !== undefined && baseHost !== '::1'
              ? `${baseHost}:${port}`
              : baseHost;
          assert.doesNotThrow(() =>
            validateHttpServerSecurityConfig({
              host,
              ...(authToken !== undefined ? { authToken } : {}),
              ...(allowUnauthenticated !== undefined
                ? { allowUnauthenticated }
                : {}),
            }),
          );
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        nonLoopbackArb,
        blankTokenArb,
        fc.constantFrom(undefined, false),
        (host, authToken, allowUnauthenticated) => {
          assert.throws(
            () =>
              validateHttpServerSecurityConfig({
                host,
                ...(authToken !== undefined ? { authToken } : {}),
                ...(allowUnauthenticated !== undefined
                  ? { allowUnauthenticated }
                  : {}),
              }),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        nonLoopbackArb,
        dirSegArb,
        fc.boolean(),
        (host, token, useAllowUnauthenticated) => {
          assert.doesNotThrow(() =>
            validateHttpServerSecurityConfig(
              useAllowUnauthenticated
                ? { host, allowUnauthenticated: true }
                : { host, authToken: token },
            ),
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('validateHostAndOriginHeaders enforces port-agnostic loopback and allowlist checks while rejecting DNS-rebinding and malformed headers', async () => {
    const portArb = fc.option(fc.integer({ min: 1, max: 65535 }), {
      nil: undefined,
    });
    const hostLabelArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}[a-z0-9]$/);

    await fc.assert(
      fc.property(
        fc.constantFrom('localhost', 'LOCALHOST', '127.0.0.1', '[::1]'),
        portArb,
        fc.option(
          fc.tuple(
            fc.constantFrom('http', 'https'),
            fc.constantFrom('localhost', '127.0.0.1', '[::1]'),
            portArb,
          ),
          { nil: undefined },
        ),
        (hostBase, hostPort, originParts) => {
          const host =
            hostPort !== undefined ? `${hostBase}:${hostPort}` : hostBase;
          const origin = originParts
            ? `${originParts[0]}://${originParts[1]}${originParts[2] !== undefined ? `:${originParts[2]}` : ''}`
            : undefined;
          assert.deepStrictEqual(
            validateHostAndOriginHeaders({
              host,
              ...(origin !== undefined ? { origin } : {}),
            }),
            { ok: true },
          );
        },
      ),
      { numRuns: 120 },
    );

    await fc.assert(
      fc.property(
        hostLabelArb,
        portArb,
        portArb,
        fc.constantFrom('http', 'https'),
        (sub, reqPort, allowPort, scheme) => {
          const extHost = `${sub}.contoso.test`;
          const hostHeader =
            reqPort !== undefined ? `${extHost}:${reqPort}` : extHost;
          const originHeader = `${scheme}://${extHost}${reqPort !== undefined ? `:${reqPort}` : ''}`;
          const wrongSchemeOrigin = `${scheme === 'https' ? 'http' : 'https'}://${extHost}`;

          // Rejected without allowlists
          const deniedHost = validateHostAndOriginHeaders({ host: hostHeader });
          assert.strictEqual(deniedHost.ok, false);
          if (!deniedHost.ok) {
            assert.strictEqual(deniedHost.status, 403);
          }

          // Allowed when host is in allowedHosts (port-agnostic)
          const allowedHostEntry =
            allowPort !== undefined ? `${extHost}:${allowPort}` : extHost;
          assert.deepStrictEqual(
            validateHostAndOriginHeaders(
              { host: hostHeader },
              { allowedHosts: [allowedHostEntry] },
            ),
            { ok: true },
          );

          // External origin requires matching scheme+host in allowedOrigins
          const deniedOrigin = validateHostAndOriginHeaders(
            { host: hostHeader, origin: originHeader },
            { allowedHosts: [allowedHostEntry] },
          );
          assert.strictEqual(deniedOrigin.ok, false);
          if (!deniedOrigin.ok) {
            assert.strictEqual(deniedOrigin.status, 403);
          }

          const allowedOriginEntry = `${scheme}://${extHost}${allowPort !== undefined ? `:${allowPort}` : ''}`;
          assert.deepStrictEqual(
            validateHostAndOriginHeaders(
              { host: hostHeader, origin: originHeader },
              {
                allowedHosts: [allowedHostEntry],
                allowedOrigins: [allowedOriginEntry],
              },
            ),
            { ok: true },
          );

          // Scheme mismatch on origin must still be rejected
          const schemeMismatch = validateHostAndOriginHeaders(
            { host: hostHeader, origin: wrongSchemeOrigin },
            {
              allowedHosts: [allowedHostEntry],
              allowedOrigins: [allowedOriginEntry],
            },
          );
          assert.strictEqual(schemeMismatch.ok, false);
        },
      ),
      { numRuns: 120 },
    );

    // Malformed / missing Host and Origin headers always return 403
    for (const badHost of [
      undefined,
      ['localhost'],
      '',
      '   ',
      'localhost/path',
      'user:pass@localhost',
      'localhost?x=1',
      'localhost#frag',
    ]) {
      const res = validateHostAndOriginHeaders(
        badHost !== undefined ? { host: badHost } : {},
      );
      assert.strictEqual(res.ok, false);
      if (!res.ok) {
        assert.strictEqual(res.status, 403);
      }
    }
    for (const badOrigin of [
      ['http://localhost'],
      '',
      'file://localhost',
      'ftp://localhost',
      'http://user:pass@localhost',
      'http://localhost/evil',
      'http://localhost?a=1',
      'http://localhost#frag',
    ]) {
      const res = validateHostAndOriginHeaders({
        host: 'localhost',
        origin: badOrigin,
      });
      assert.strictEqual(res.ok, false);
      if (!res.ok) {
        assert.strictEqual(res.status, 403);
      }
    }
  });

  void it('compileHostOriginPolicy produces exact validation equivalence with raw HostAndOriginValidationOptions', async () => {
    const portArb = fc.option(fc.integer({ min: 1, max: 65535 }), {
      nil: undefined,
    });
    const hostLabelArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}[a-z0-9]$/);
    const schemeArb = fc.constantFrom('http', 'https');
    const hostCandidateArb = fc.oneof(
      fc.constantFrom(
        'localhost',
        '127.0.0.1',
        '[::1]',
        '::1',
        '',
        '   ',
        'bad/host',
        'user@evil.test',
      ),
      fc
        .tuple(hostLabelArb, portArb)
        .map(
          ([sub, port]) =>
            `${sub}.contoso.test${port !== undefined ? `:${port}` : ''}`,
        ),
    );
    const originCandidateArb = fc.oneof(
      fc.constantFrom(
        '',
        'null',
        'ftp://files.contoso.test',
        'http://localhost/path',
        'https://user@contoso.test',
      ),
      fc
        .tuple(
          schemeArb,
          fc.oneof(
            fc.constantFrom('localhost', '127.0.0.1', '[::1]'),
            hostLabelArb.map((sub) => `${sub}.contoso.test`),
          ),
          portArb,
        )
        .map(
          ([scheme, host, port]) =>
            `${scheme}://${host}${port !== undefined ? `:${port}` : ''}`,
        ),
    );

    await fc.assert(
      fc.property(
        fc.option(
          fc.oneof(hostCandidateArb, fc.constant(['localhost'] as string[])),
          { nil: undefined },
        ),
        fc.option(
          fc.oneof(
            originCandidateArb,
            fc.constant(['http://localhost'] as string[]),
          ),
          { nil: undefined },
        ),
        fc.option(fc.array(hostCandidateArb, { maxLength: 8 }), {
          nil: undefined,
        }),
        fc.option(fc.array(originCandidateArb, { maxLength: 8 }), {
          nil: undefined,
        }),
        (host, origin, allowedHosts, allowedOrigins) => {
          const rawOptions = {
            ...(allowedHosts !== undefined ? { allowedHosts } : {}),
            ...(allowedOrigins !== undefined ? { allowedOrigins } : {}),
          };
          const compiled = compileHostOriginPolicy(rawOptions);
          const headers = {
            ...(host !== undefined ? { host } : {}),
            ...(origin !== undefined ? { origin } : {}),
          };
          assert.deepStrictEqual(
            validateHostAndOriginHeaders(headers, compiled),
            validateHostAndOriginHeaders(headers, rawOptions),
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('verifyHttpBearerAuthHeaders enforces case-insensitive Bearer, X-API-Key fallback only when Authorization is absent, and constant-time equality', async () => {
    const tokenArb = fc.stringMatching(/^[a-zA-Z0-9._~+/-]{4,40}$/);

    await fc.assert(
      fc.property(
        tokenArb,
        tokenArb,
        fc.constantFrom('Bearer', 'bearer', 'BEARER', 'BeArEr'),
        fc.constantFrom(' ', '\t'),
        (expectedToken, candidateToken, scheme, sep) => {
          // Empty configured authToken always rejects
          assert.strictEqual(
            verifyHttpBearerAuthHeaders(
              { authorization: `Bearer ${expectedToken}` },
              '',
            ),
            false,
          );

          // Matching Bearer token (case-insensitive scheme, space/tab separator, surrounding whitespace)
          assert.strictEqual(
            verifyHttpBearerAuthHeaders(
              { authorization: ` ${scheme}${sep} ${expectedToken} ` },
              expectedToken,
            ),
            true,
          );

          // Candidate Bearer token matches iff identical; wrong Authorization never falls back to X-API-Key
          const same = candidateToken === expectedToken;
          assert.strictEqual(
            verifyHttpBearerAuthHeaders(
              {
                authorization: `${scheme}${sep}${candidateToken}`,
                'x-api-key': expectedToken,
              },
              expectedToken,
            ),
            same,
          );

          // X-API-Key works when Authorization is omitted
          assert.strictEqual(
            verifyHttpBearerAuthHeaders(
              { 'x-api-key': ` ${candidateToken} ` },
              expectedToken,
            ),
            same,
          );

          // Malformed Authorization or missing credentials always reject
          assert.strictEqual(
            verifyHttpBearerAuthHeaders(
              { authorization: `Basic ${expectedToken}` },
              expectedToken,
            ),
            false,
          );
          assert.strictEqual(
            verifyHttpBearerAuthHeaders(
              { authorization: `Bearer${expectedToken}` },
              expectedToken,
            ),
            false,
          );
          assert.strictEqual(
            verifyHttpBearerAuthHeaders(
              { authorization: [`Bearer ${expectedToken}`] },
              expectedToken,
            ),
            false,
          );
          assert.strictEqual(
            verifyHttpBearerAuthHeaders(
              { authorization: 'Bearer   ' },
              expectedToken,
            ),
            false,
          );
          assert.strictEqual(
            verifyHttpBearerAuthHeaders(
              { 'x-api-key': [expectedToken] },
              expectedToken,
            ),
            false,
          );
          assert.strictEqual(
            verifyHttpBearerAuthHeaders({}, expectedToken),
            false,
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});

void describe('pure core 12: work errors mapWorkApiError properties', () => {
  void it('mapWorkApiError passes existing AzureDevOpsError subclasses through unchanged and maps HTTP 400/203/401/403/404/5xx accurately', async () => {
    const adoFactories = [
      (m: string) => new AzureDevOpsError(m),
      (m: string) => new AzureDevOpsValidationError(m),
      (m: string) => new AzureDevOpsAuthenticationError(m),
      (m: string) => new AzureDevOpsPermissionError(m),
      (m: string) => new AzureDevOpsResourceNotFoundError(m),
    ] as const;

    // Pass-through identity for existing AzureDevOpsError subclasses
    await fc.assert(
      fc.property(
        fc.constantFrom(...adoFactories),
        segArb,
        segArb,
        (makeErr, msg, ctx) => {
          const original = makeErr(msg);
          assert.throws(
            () => mapWorkApiError(original, ctx),
            (thrown: unknown) => thrown === original,
          );
        },
      ),
      { numRuns: 100 },
    );

    // Status-code mapping across both top-level statusCode and nested response.status
    const statusMappingArb = fc.oneof(
      fc.constant({ status: 400, ctor: AzureDevOpsValidationError }),
      fc.constant({ status: 203, ctor: AzureDevOpsAuthenticationError }),
      fc.constant({ status: 401, ctor: AzureDevOpsAuthenticationError }),
      fc.constant({ status: 403, ctor: AzureDevOpsPermissionError }),
      fc.constant({ status: 404, ctor: AzureDevOpsResourceNotFoundError }),
      fc.integer({ min: 500, max: 599 }).map((status) => ({
        status,
        ctor: AzureDevOpsError,
      })),
      fc.constant({ status: undefined, ctor: AzureDevOpsError }),
    );

    await fc.assert(
      fc.property(
        statusMappingArb,
        fc.constantFrom('statusCode', 'response'),
        segArb,
        segArb,
        fc.option(segArb, { nil: undefined }),
        ({ status, ctor }, shape, baseMsg, ctx, extraResultMsg) => {
          const errObj = Object.assign(new Error(baseMsg), {
            ...(status !== undefined && shape === 'statusCode'
              ? { statusCode: status }
              : {}),
            ...(status !== undefined && shape === 'response'
              ? { response: { status } }
              : {}),
            ...(extraResultMsg !== undefined
              ? { result: { message: `DETAIL_${extraResultMsg}` } }
              : {}),
          });

          assert.throws(
            () => mapWorkApiError(errObj, ctx),
            (thrown: unknown) => {
              assert.ok(thrown instanceof AzureDevOpsError);
              assert.strictEqual(thrown.constructor, ctor);
              assert.ok(thrown.message.includes(ctx));
              assert.ok(thrown.message.includes(baseMsg));
              if (extraResultMsg !== undefined) {
                assert.ok(
                  thrown.message.includes(`(DETAIL_${extraResultMsg})`),
                );
              }
              return true;
            },
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});
