import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  DEFAULT_POLL_INTERVAL_MS,
  MAX_BACKOFF_MS,
  MIN_POLL_INTERVAL_MS,
  POLLING_AREA_TARGETS,
  advancePollingState,
  buildResourceSnapshot,
  clampPollIntervalMs,
  clampScheduledDelayMs,
  computeRateLimitBackoffMs,
  createInitialPollingState,
  planPrimaryPollRequest,
  planSubresourcePollRequests,
} from './polling-core.ts';
import type {
  PullRequestSnapshot,
  WatchableEventResourceUri,
} from './polling-core.ts';

const nonEmptySegmentArb = fc
  .string({ minLength: 1, maxLength: 32 })
  .filter((s) => s.trim().length > 0);

const positiveIntArb = fc.integer({ min: 1, max: 1_000_000 });

const watchableUriArb: fc.Arbitrary<WatchableEventResourceUri> = fc.oneof(
  fc.record({
    kind: fc.constant('work-item' as const),
    organization: nonEmptySegmentArb,
    project: nonEmptySegmentArb,
    workItemId: positiveIntArb,
  }),
  fc.record({
    kind: fc.constant('pull-request' as const),
    organization: nonEmptySegmentArb,
    project: nonEmptySegmentArb,
    pullRequestId: positiveIntArb,
  }),
  fc.record({
    kind: fc.constant('pipeline' as const),
    organization: nonEmptySegmentArb,
    project: nonEmptySegmentArb,
    runId: positiveIntArb,
  }),
);

const prUriArb = fc.record({
  kind: fc.constant('pull-request' as const),
  organization: nonEmptySegmentArb,
  project: nonEmptySegmentArb,
  pullRequestId: positiveIntArb,
});

const wiUriArb = fc.record({
  kind: fc.constant('work-item' as const),
  organization: nonEmptySegmentArb,
  project: nonEmptySegmentArb,
  workItemId: positiveIntArb,
});

const pipelineUriArb = fc.record({
  kind: fc.constant('pipeline' as const),
  organization: nonEmptySegmentArb,
  project: nonEmptySegmentArb,
  runId: positiveIntArb,
});

const epochMsArb = fc.integer({
  min: 1_577_836_800_000,
  max: 1_924_905_600_000,
});

const statusEntryArb = fc.record({
  id: positiveIntArb,
  state: fc.constantFrom(
    'failed',
    'FAILED',
    'error',
    'Error',
    'pending',
    'Pending',
    'succeeded',
    'Succeeded',
    'notApplicable',
    'unknown',
  ),
  context: fc.record({
    name: fc.string({ minLength: 1, maxLength: 24 }),
  }),
});

const threadListArb = fc.array(
  fc.record({
    id: positiveIntArb,
    comments: fc.array(
      fc.record({
        id: positiveIntArb,
        content: fc.string({ maxLength: 40 }),
      }),
      { maxLength: 5 },
    ),
  }),
  { maxLength: 6 },
);

const stageRecordArb = fc.record({
  id: fc.string({ minLength: 1, maxLength: 16 }),
  type: fc.constant('Stage'),
  name: fc.string({ minLength: 1, maxLength: 24 }),
  state: fc.constantFrom('pending', 'inProgress', 'completed'),
  result: fc.constantFrom('succeeded', 'failed', 'canceled', 'skipped'),
});

const workItemRawArb = fc.record({
  id: positiveIntArb,
  rev: fc.integer({ min: 1, max: 500 }),
  url: fc.option(fc.constant('https://dev.azure.com/org/proj/_apis/wit/1'), {
    nil: undefined,
  }),
  fields: fc.record({
    'System.State': fc.constantFrom('New', 'Active', 'Resolved', 'Closed'),
    'System.Title': fc.string({ minLength: 1, maxLength: 260 }),
    'System.WorkItemType': fc.constantFrom('Bug', 'Task', 'User Story'),
    'System.AreaPath': fc.constantFrom('Proj', 'Proj\\TeamA', 'Proj\\TeamB'),
    'System.AssignedTo': fc.option(
      fc.oneof(
        fc.string({ minLength: 1, maxLength: 24 }),
        fc.record({ displayName: fc.string({ minLength: 1, maxLength: 24 }) }),
      ),
      { nil: undefined },
    ),
    'System.CommentCount': fc.integer({ min: 0, max: 100 }),
    'System.ChangedDate': fc.constantFrom(
      '2026-01-01T00:00:00Z',
      '2026-02-01T00:00:00Z',
      '2026-03-01T00:00:00Z',
    ),
  }),
});

const pullRequestCoreRawArb = fc.record({
  pullRequestId: positiveIntArb,
  title: fc.string({ minLength: 1, maxLength: 240 }),
  status: fc.constantFrom('active', 'completed', 'abandoned'),
  mergeStatus: fc.constantFrom('succeeded', 'conflicts', 'queued'),
  isDraft: fc.boolean(),
  lastMergeSourceCommit: fc.record({
    commitId: fc.stringMatching(/^[0-9a-f]{8}$/),
  }),
  repository: fc.record({
    id: fc.string({ minLength: 1, maxLength: 24 }),
    name: fc.string({ minLength: 1, maxLength: 24 }),
  }),
  reviewers: fc.array(
    fc.record({
      id: fc.string({ minLength: 1, maxLength: 16 }),
      vote: fc.constantFrom(-10, -5, 0, 5, 10),
    }),
    { maxLength: 5 },
  ),
});

void describe('polling-core properties', () => {
  void it('clampPollIntervalMs obeys algebraic invariants: floor, idempotence, monotonicity, and non-finite default', async () => {
    const anyIntervalArb = fc.option(
      fc.oneof(
        fc.double({ noDefaultInfinity: false, noNaN: false }),
        fc.integer(),
        fc.constant(Number.NaN),
        fc.constant(Number.POSITIVE_INFINITY),
        fc.constant(Number.NEGATIVE_INFINITY),
      ),
      { nil: undefined },
    );

    await fc.assert(
      fc.property(anyIntervalArb, (raw) => {
        const clamped = clampPollIntervalMs(raw);
        assert.ok(Number.isFinite(clamped));
        assert.strictEqual(Number.isInteger(clamped), true);
        assert.ok(clamped >= MIN_POLL_INTERVAL_MS);
        // Idempotence
        assert.strictEqual(clampPollIntervalMs(clamped), clamped);

        if (raw === undefined || !Number.isFinite(raw)) {
          assert.strictEqual(clamped, DEFAULT_POLL_INTERVAL_MS);
        }
      }),
      { numRuns: 300 },
    );

    // Monotonicity on finite inputs: a <= b => clamp(a) <= clamp(b)
    await fc.assert(
      fc.property(
        fc.double({
          min: -1_000_000,
          max: 1_000_000,
          noNaN: true,
          noDefaultInfinity: true,
        }),
        fc.double({
          min: -1_000_000,
          max: 1_000_000,
          noNaN: true,
          noDefaultInfinity: true,
        }),
        (a, b) => {
          const low = Math.min(a, b);
          const high = Math.max(a, b);
          assert.ok(clampPollIntervalMs(low) <= clampPollIntervalMs(high));
        },
      ),
      { numRuns: 300 },
    );

    // Exact floor boundaries
    assert.strictEqual(
      clampPollIntervalMs(MIN_POLL_INTERVAL_MS - 1),
      MIN_POLL_INTERVAL_MS,
    );
    assert.strictEqual(
      clampPollIntervalMs(MIN_POLL_INTERVAL_MS),
      MIN_POLL_INTERVAL_MS,
    );
    assert.strictEqual(
      clampPollIntervalMs(MIN_POLL_INTERVAL_MS + 1),
      MIN_POLL_INTERVAL_MS + 1,
    );
  });

  void it('computeRateLimitBackoffMs is always finite, bounded by MAX_BACKOFF_MS, and monotone in resetAtMs', async () => {
    const anyNumberArb = fc.oneof(
      fc.double({ noDefaultInfinity: false, noNaN: false }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY),
    );

    await fc.assert(
      fc.property(
        anyNumberArb,
        anyNumberArb,
        anyNumberArb,
        (resetAt, now, base) => {
          const result = computeRateLimitBackoffMs(resetAt, now, base);
          assert.ok(
            Number.isFinite(result),
            `expected finite backoff, got ${result}`,
          );
          assert.ok(
            result <= MAX_BACKOFF_MS,
            `backoff ${result} exceeded MAX_BACKOFF_MS`,
          );
        },
      ),
      { numRuns: 300 },
    );

    await fc.assert(
      fc.property(
        epochMsArb,
        fc.integer({ min: MIN_POLL_INTERVAL_MS, max: MAX_BACKOFF_MS }),
        fc.integer({ min: -600_000, max: 1_200_000 }),
        fc.integer({ min: -600_000, max: 1_200_000 }),
        (nowMs, baseMs, deltaA, deltaB) => {
          const low = Math.min(deltaA, deltaB);
          const high = Math.max(deltaA, deltaB);
          const bLow = computeRateLimitBackoffMs(nowMs + low, nowMs, baseMs);
          const bHigh = computeRateLimitBackoffMs(nowMs + high, nowMs, baseMs);

          assert.ok(bLow >= baseMs && bLow <= MAX_BACKOFF_MS);
          assert.ok(bHigh >= baseMs && bHigh <= MAX_BACKOFF_MS);
          assert.ok(bLow <= bHigh);

          assert.strictEqual(
            computeRateLimitBackoffMs(Number.NaN, nowMs, baseMs),
            MAX_BACKOFF_MS,
          );
          assert.strictEqual(
            computeRateLimitBackoffMs(Number.POSITIVE_INFINITY, nowMs, baseMs),
            MAX_BACKOFF_MS,
          );
        },
      ),
      { numRuns: 300 },
    );
  });

  void it('clampScheduledDelayMs handles finite and non-finite delayMs/baseIntervalMs without returning NaN/Infinity', async () => {
    const anyNumberArb = fc.oneof(
      fc.double({ noDefaultInfinity: false, noNaN: false }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY),
    );

    await fc.assert(
      fc.property(
        anyNumberArb,
        fc.oneof(
          fc.integer({ min: MIN_POLL_INTERVAL_MS, max: 3_600_000 }),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY),
          fc.constant(Number.NEGATIVE_INFINITY),
        ),
        (delayMs, baseMs) => {
          const expectedBase = Number.isFinite(baseMs)
            ? baseMs
            : DEFAULT_POLL_INTERVAL_MS;
          const result = clampScheduledDelayMs(delayMs, baseMs);
          assert.ok(Number.isFinite(result));
          assert.ok(result >= expectedBase);
          if (!Number.isFinite(delayMs)) {
            assert.strictEqual(result, expectedBase);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  void it('planPrimaryPollRequest & planSubresourcePollRequests encode segments and omit PR subresources without repository.id', async () => {
    const coreBaseUrl = 'https://dev.azure.com/contoso';
    const trickyNameArb = fc.string({
      unit: fc.constantFrom('a', 'B', '1', ' ', '/', '?', '#', '%', '-', '_'),
      minLength: 1,
      maxLength: 20,
    });

    await fc.assert(
      fc.property(watchableUriArb, trickyNameArb, (uri, trickyProject) => {
        const scopedUri: WatchableEventResourceUri = {
          ...uri,
          project: trickyProject,
        };
        const primary = planPrimaryPollRequest(scopedUri, coreBaseUrl);
        assert.deepStrictEqual(primary.target, POLLING_AREA_TARGETS[uri.kind]);
        assert.ok(
          primary.url.startsWith(
            `${coreBaseUrl}/${encodeURIComponent(trickyProject)}/_apis/`,
          ),
        );
        assert.strictEqual(primary.url.includes('?'), false);
        assert.strictEqual(primary.url.includes('#'), false);
        if (scopedUri.kind === 'work-item') {
          const sub = planSubresourcePollRequests(scopedUri, coreBaseUrl, {});
          assert.deepStrictEqual(sub, {});
        }
      }),
      { numRuns: 200 },
    );

    // PR with missing or empty repository.id omits both /threads and /statuses
    await fc.assert(
      fc.property(
        prUriArb,
        fc.constantFrom(undefined, null, {}, { id: '' }, { id: 123 }),
        fc.constantFrom(undefined, null, 'not-an-array', 42),
        (uri, repoField, nonArrayField) => {
          const plan = planSubresourcePollRequests(uri, coreBaseUrl, {
            repository: repoField,
            threads: nonArrayField,
            statuses: nonArrayField,
          });
          assert.strictEqual(plan.threadsUrl, undefined);
          assert.strictEqual(plan.statusesUrl, undefined);
          assert.strictEqual(plan.timelineUrl, undefined);
        },
      ),
      { numRuns: 150 },
    );

    // PR with valid repository.id encodes repoId and respects inline threads/statuses arrays
    await fc.assert(
      fc.property(
        prUriArb,
        trickyNameArb,
        fc.boolean(),
        fc.boolean(),
        (uri, repoId, inlineThreads, inlineStatuses) => {
          const plan = planSubresourcePollRequests(uri, coreBaseUrl, {
            repository: { id: repoId },
            ...(inlineThreads ? { threads: [] } : {}),
            ...(inlineStatuses ? { statuses: [] } : {}),
          });
          const expectedPrefix = `${coreBaseUrl}/${encodeURIComponent(uri.project)}/_apis/git/repositories/${encodeURIComponent(repoId)}/pullRequests/${uri.pullRequestId}`;
          assert.strictEqual(
            plan.threadsUrl,
            inlineThreads ? undefined : `${expectedPrefix}/threads`,
          );
          assert.strictEqual(
            plan.statusesUrl,
            inlineStatuses ? undefined : `${expectedPrefix}/statuses`,
          );
          assert.strictEqual(plan.timelineUrl, undefined);
        },
      ),
      { numRuns: 150 },
    );

    // Pipeline plans /timeline iff stages is neither array nor object record
    await fc.assert(
      fc.property(
        pipelineUriArb,
        fc.constantFrom('absent', 'array', 'record'),
        (uri, mode) => {
          const primaryData =
            mode === 'array'
              ? { stages: [] }
              : mode === 'record'
                ? { stages: { build: { state: 'completed' } } }
                : {};
          const plan = planSubresourcePollRequests(
            uri,
            coreBaseUrl,
            primaryData,
          );
          if (mode === 'absent') {
            assert.strictEqual(
              plan.timelineUrl,
              `${coreBaseUrl}/${encodeURIComponent(uri.project)}/_apis/build/builds/${uri.runId}/timeline`,
            );
          } else {
            assert.strictEqual(plan.timelineUrl, undefined);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('advancePollingState emits 0 events on baseline capture and 0 events on identical snapshots', async () => {
    await fc.assert(
      fc.property(
        wiUriArb,
        workItemRawArb,
        epochMsArb,
        epochMsArb,
        (uri, raw, t1, t2) => {
          const initial = createInitialPollingState();
          const built1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: raw,
            previousState: initial,
          });
          const step1 = advancePollingState(initial, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: built1.snapshot,
            nextHydration: built1.nextHydration,
            nowMs: t1,
          });
          assert.strictEqual(step1.events.length, 0);
          assert.deepStrictEqual(step1.nextState.baseline, built1.snapshot);

          const built2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: raw,
            previousState: step1.nextState,
          });
          const step2 = advancePollingState(step1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: built2.snapshot,
            nextHydration: built2.nextHydration,
            nowMs: t2,
          });
          assert.strictEqual(step2.events.length, 0);
        },
      ),
      { numRuns: 150 },
    );

    await fc.assert(
      fc.property(
        prUriArb,
        pullRequestCoreRawArb,
        threadListArb,
        fc.array(statusEntryArb, { maxLength: 6 }),
        epochMsArb,
        epochMsArb,
        (uri, rawPr, threads, statuses, t1, t2) => {
          const initial = createInitialPollingState();
          const built1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: threads } },
              statuses: { status: 'ok', data: { value: statuses } },
            },
            previousState: initial,
          });
          const step1 = advancePollingState(initial, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: built1.snapshot,
            nextHydration: built1.nextHydration,
            nowMs: t1,
          });
          assert.strictEqual(step1.events.length, 0);

          const built2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: threads } },
              statuses: { status: 'ok', data: { value: statuses } },
            },
            previousState: step1.nextState,
          });
          const step2 = advancePollingState(step1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: built2.snapshot,
            nextHydration: built2.nextHydration,
            nowMs: t2,
          });
          assert.strictEqual(step2.events.length, 0);
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('transient subresource failure on tick 1 + recovery on tick 2 emits 0 spurious events for PR and pipeline', async () => {
    // PR: /threads and /statuses fail on tick 1, recover with arbitrary data on tick 2
    await fc.assert(
      fc.property(
        prUriArb,
        pullRequestCoreRawArb,
        threadListArb,
        fc.array(statusEntryArb, { maxLength: 6 }),
        epochMsArb,
        (uri, rawPr, threads, statuses, nowMs) => {
          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'failed' },
              statuses: { status: 'failed' },
            },
            previousState: s0,
          });
          assert.strictEqual(b1.nextHydration.prThreadsHydrated, false);
          assert.strictEqual(b1.nextHydration.prStatusesHydrated, false);

          const r1 = advancePollingState(s0, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs,
          });
          assert.strictEqual(r1.events.length, 0);

          const b2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: threads } },
              statuses: { status: 'ok', data: { value: statuses } },
            },
            previousState: r1.nextState,
          });
          assert.strictEqual(b2.nextHydration.prThreadsHydrated, true);
          assert.strictEqual(b2.nextHydration.prStatusesHydrated, true);

          const r2 = advancePollingState(r1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(r2.events.length, 0);
          assert.strictEqual(r2.nextState.hydration.prThreadsHydrated, true);
          assert.strictEqual(r2.nextState.hydration.prStatusesHydrated, true);
        },
      ),
      { numRuns: 150 },
    );

    // Pipeline: /timeline fails on tick 1, recovers with arbitrary stages on tick 2
    await fc.assert(
      fc.property(
        pipelineUriArb,
        fc.array(stageRecordArb, { minLength: 1, maxLength: 5 }),
        epochMsArb,
        (uri, stages, nowMs) => {
          const buildRaw = {
            id: uri.runId,
            status: 'inProgress',
            definition: { id: 7, name: 'CI' },
          };
          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: buildRaw,
            subresources: { timeline: { status: 'failed' } },
            previousState: s0,
          });
          assert.strictEqual(b1.nextHydration.pipelineTimelineHydrated, false);

          const r1 = advancePollingState(s0, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs,
          });
          assert.strictEqual(r1.events.length, 0);

          const b2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: buildRaw,
            subresources: {
              timeline: { status: 'ok', data: { records: stages } },
            },
            previousState: r1.nextState,
          });
          assert.strictEqual(b2.nextHydration.pipelineTimelineHydrated, true);

          const r2 = advancePollingState(r1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(r2.events.length, 0);
          assert.strictEqual(
            r2.nextState.hydration.pipelineTimelineHydrated,
            true,
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('transient mid-stream subresource failure carries forward baseline values and emits 0 false events on outage and recovery', async () => {
    await fc.assert(
      fc.property(
        prUriArb,
        pullRequestCoreRawArb,
        threadListArb,
        fc.array(statusEntryArb, { maxLength: 5 }),
        epochMsArb,
        (uri, rawPr, threads, statuses, nowMs) => {
          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: threads } },
              statuses: { status: 'ok', data: { value: statuses } },
            },
            previousState: s0,
          });
          const r1 = advancePollingState(s0, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs,
          });

          const b2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'failed' },
              statuses: { status: 'failed' },
            },
            previousState: r1.nextState,
          });
          const r2 = advancePollingState(r1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(r2.events.length, 0);

          const b3 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: threads } },
              statuses: { status: 'ok', data: { value: statuses } },
            },
            previousState: r2.nextState,
          });
          const r3 = advancePollingState(r2.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b3.snapshot,
            nextHydration: b3.nextHydration,
            nowMs: nowMs + 20_000,
          });
          assert.strictEqual(r3.events.length, 0);
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('deterministic event IDs match across identical diffs regardless of timestamp', async () => {
    await fc.assert(
      fc.property(
        wiUriArb,
        workItemRawArb,
        epochMsArb,
        epochMsArb,
        (uri, raw, t1, t2) => {
          const updatedRaw = {
            ...raw,
            rev: raw.rev + 1,
            fields: {
              ...raw.fields,
              'System.State':
                raw.fields['System.State'] === 'Closed' ? 'Active' : 'Closed',
            },
          };

          const runOnce = (emitTime: number) => {
            const s0 = createInitialPollingState();
            const b1 = buildResourceSnapshot({
              parsedUri: uri,
              primaryData: raw,
              previousState: s0,
            });
            const r1 = advancePollingState(s0, {
              parsedUri: uri,
              isBaseline: true,
              snapshot: b1.snapshot,
              nextHydration: b1.nextHydration,
              nowMs: emitTime - 10_000,
            });
            const b2 = buildResourceSnapshot({
              parsedUri: uri,
              primaryData: updatedRaw,
              previousState: r1.nextState,
            });
            return advancePollingState(r1.nextState, {
              parsedUri: uri,
              isBaseline: false,
              snapshot: b2.snapshot,
              nextHydration: b2.nextHydration,
              nowMs: emitTime,
            });
          };

          const runA = runOnce(t1);
          const runB = runOnce(t2);
          assert.strictEqual(runA.events.length, 1);
          assert.strictEqual(runB.events.length, 1);
          const evA = runA.events[0];
          const evB = runB.events[0];
          assert.ok(evA !== undefined && evB !== undefined);
          assert.strictEqual(evA.eventId, evB.eventId);
          assert.match(evA.eventId, /^poll-wi-[0-9a-f]{24}$/);
          assert.strictEqual(
            evA.data['previousState'],
            raw.fields['System.State'],
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('PR action is "commented" iff only comments changed, and "updated" whenever any core PR field changed', async () => {
    const corePrFieldArb = fc.constantFrom(
      'title',
      'status',
      'mergeStatus',
      'isDraft',
      'lastCommitId',
      'reviewerVote',
    );

    await fc.assert(
      fc.property(
        prUriArb,
        pullRequestCoreRawArb,
        threadListArb,
        fc.boolean(),
        corePrFieldArb,
        fc.boolean(),
        epochMsArb,
        (
          uri,
          rawPr,
          initialThreads,
          mutateCore,
          coreField,
          addComment,
          nowMs,
        ) => {
          fc.pre(mutateCore || addComment);

          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: initialThreads } },
              statuses: { status: 'ok', data: { value: [] } },
            },
            previousState: s0,
          });
          const r1 = advancePollingState(s0, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs,
          });

          let nextPr = rawPr;
          if (mutateCore) {
            switch (coreField) {
              case 'title':
                nextPr = { ...rawPr, title: `${rawPr.title} (edited)` };
                break;
              case 'status':
                nextPr = {
                  ...rawPr,
                  status: rawPr.status === 'active' ? 'completed' : 'active',
                };
                break;
              case 'mergeStatus':
                nextPr = {
                  ...rawPr,
                  mergeStatus:
                    rawPr.mergeStatus === 'succeeded'
                      ? 'conflicts'
                      : 'succeeded',
                };
                break;
              case 'isDraft':
                nextPr = { ...rawPr, isDraft: !rawPr.isDraft };
                break;
              case 'lastCommitId': {
                const prevCommit = rawPr.lastMergeSourceCommit.commitId;
                const nextCommit = `${prevCommit.startsWith('0') ? '1' : '0'}${prevCommit.slice(1)}`;
                nextPr = {
                  ...rawPr,
                  lastMergeSourceCommit: { commitId: nextCommit },
                };
                break;
              }
              case 'reviewerVote':
                // Changing -10 <-> 10 (or any other vote -> -10) strictly alters votesKey length
                nextPr = {
                  ...rawPr,
                  reviewers:
                    rawPr.reviewers.length === 0
                      ? [{ id: 'reviewer-added', vote: 10 as const }]
                      : rawPr.reviewers.map((rev, idx) =>
                          idx === 0
                            ? {
                                ...rev,
                                vote: rev.vote === -10 ? 10 : -10,
                              }
                            : rev,
                        ),
                };
                break;
            }
          }
          const nextThreads = addComment
            ? [
                ...initialThreads,
                { id: 999_999, comments: [{ id: 1, content: 'new' }] },
              ]
            : initialThreads;

          const b2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: nextPr,
            subresources: {
              threads: { status: 'ok', data: { value: nextThreads } },
              statuses: { status: 'ok', data: { value: [] } },
            },
            previousState: r1.nextState,
          });
          const r2 = advancePollingState(r1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: nowMs + 10_000,
          });

          assert.strictEqual(r2.events.length, 1);
          const prEvent = r2.events[0];
          assert.ok(prEvent !== undefined);
          assert.strictEqual(prEvent.name, 'ado.pull_request.updated');
          assert.strictEqual(
            prEvent.data['action'],
            !mutateCore && addComment ? 'commented' : 'updated',
          );
          assert.match(prEvent.eventId, /^poll-pr-[0-9a-f]{24}$/);
        },
      ),
      { numRuns: 300 },
    );
  });

  void it('PR check precedence obeys failed|error > pending > succeeded > none', async () => {
    await fc.assert(
      fc.property(
        prUriArb,
        fc.array(statusEntryArb, { maxLength: 12 }),
        (uri, statuses) => {
          const { snapshot } = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: {
              pullRequestId: uri.pullRequestId,
              statuses,
            },
            previousState: createInitialPollingState(),
          });

          assert.strictEqual(snapshot.kind, 'pull-request');
          const prSnap: PullRequestSnapshot = snapshot;

          const normalized = statuses.map((s) => s.state.toLowerCase());
          const failedCount = normalized.filter(
            (s) => s === 'failed' || s === 'error',
          ).length;
          const hasPending = normalized.includes('pending');
          const hasSucceeded = normalized.includes('succeeded');

          const expectedOverall =
            failedCount > 0
              ? 'failed'
              : hasPending
                ? 'pending'
                : hasSucceeded
                  ? 'succeeded'
                  : 'none';

          assert.strictEqual(prSnap.overallCheckState, expectedOverall);
          assert.strictEqual(prSnap.failedChecks.length, failedCount);
        },
      ),
      { numRuns: 250 },
    );
  });

  void it('work item previousState is omitted when state is unchanged and populated when state changes', async () => {
    await fc.assert(
      fc.property(
        wiUriArb,
        workItemRawArb,
        fc.boolean(),
        epochMsArb,
        (uri, raw, changeState, nowMs) => {
          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: raw,
            previousState: s0,
          });
          const r1 = advancePollingState(s0, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs,
          });

          const nextState = changeState
            ? raw.fields['System.State'] === 'Closed'
              ? 'Active'
              : 'Closed'
            : raw.fields['System.State'];

          const b2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: {
              ...raw,
              rev: raw.rev + 1,
              fields: {
                ...raw.fields,
                'System.State': nextState,
              },
            },
            previousState: r1.nextState,
          });
          const r2 = advancePollingState(r1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: nowMs + 10_000,
          });

          assert.strictEqual(r2.events.length, 1);
          const wiEvent = r2.events[0];
          assert.ok(wiEvent !== undefined);
          if (changeState) {
            assert.strictEqual(
              wiEvent.data['previousState'],
              raw.fields['System.State'],
            );
          } else {
            assert.strictEqual('previousState' in wiEvent.data, false);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('pipeline stage transitions populate stageName and fallback result while ignoring non-stage timeline records', async () => {
    await fc.assert(
      fc.property(
        pipelineUriArb,
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.constantFrom('succeeded', 'failed', 'canceled'),
        epochMsArb,
        (uri, stageName, nextResult, nowMs) => {
          const buildRaw = {
            id: uri.runId,
            status: 'inProgress',
            definition: { id: 12, name: 'Release' },
          };
          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: buildRaw,
            subresources: {
              timeline: {
                status: 'ok',
                data: {
                  records: [
                    {
                      id: 'stage-1',
                      type: 'Stage',
                      name: stageName,
                      state: 'inProgress',
                    },
                    {
                      id: 'job-1',
                      type: 'Job',
                      name: 'UnitTests',
                      state: 'inProgress',
                    },
                  ],
                },
              },
            },
            previousState: s0,
          });
          const r1 = advancePollingState(s0, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs,
          });

          // Non-stage record changes only -> 0 events
          const b2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: buildRaw,
            subresources: {
              timeline: {
                status: 'ok',
                data: {
                  records: [
                    {
                      id: 'stage-1',
                      type: 'Stage',
                      name: stageName,
                      state: 'inProgress',
                    },
                    {
                      id: 'job-1',
                      type: 'Job',
                      name: 'UnitTests',
                      state: 'completed',
                      result: 'succeeded',
                    },
                  ],
                },
              },
            },
            previousState: r1.nextState,
          });
          const r2 = advancePollingState(r1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(r2.events.length, 0);

          // Stage completes -> emits run_state_changed with stageName and stage result fallback
          const b3 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: buildRaw,
            subresources: {
              timeline: {
                status: 'ok',
                data: {
                  records: [
                    {
                      id: 'stage-1',
                      type: 'Stage',
                      name: stageName,
                      state: 'completed',
                      result: nextResult,
                    },
                  ],
                },
              },
            },
            previousState: r2.nextState,
          });
          const r3 = advancePollingState(r2.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b3.snapshot,
            nextHydration: b3.nextHydration,
            nowMs: nowMs + 20_000,
          });
          assert.strictEqual(r3.events.length, 1);
          const stageEvent = r3.events[0];
          assert.ok(stageEvent !== undefined);
          assert.strictEqual(stageEvent.name, 'ado.pipeline.run_state_changed');
          assert.strictEqual(stageEvent.data['stageName'], stageName);
          assert.strictEqual(stageEvent.data['result'], nextResult);
          assert.match(stageEvent.eventId, /^poll-run-[0-9a-f]{24}$/);
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('PR checks_changed respects prStatusesHydrated gating, formats poll-pr-checks- IDs, and supports dual-event ticks', async () => {
    await fc.assert(
      fc.property(
        prUriArb,
        pullRequestCoreRawArb,
        fc.boolean(),
        epochMsArb,
        (uri, rawPr, mutateCoreAlso, nowMs) => {
          const initialStatuses = [
            { id: 1, state: 'pending', context: { name: 'CI-Build' } },
          ];
          const changedStatuses = [
            { id: 1, state: 'failed', context: { name: 'CI-Build' } },
          ];

          // Tick 1: statuses subresource fails -> prStatusesHydrated remains false
          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: [] } },
              statuses: { status: 'failed' },
            },
            previousState: s0,
          });
          assert.strictEqual(b1.nextHydration.prStatusesHydrated, false);
          const r1 = advancePollingState(s0, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs,
          });

          // Tick 2: statuses hydrate for the first time -> gated (0 checks_changed events)
          const b2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: [] } },
              statuses: { status: 'ok', data: { value: initialStatuses } },
            },
            previousState: r1.nextState,
          });
          assert.strictEqual(b2.nextHydration.prStatusesHydrated, true);
          const r2 = advancePollingState(r1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(r2.events.length, 0);

          // Tick 3: statuses change (and optionally core PR field changes too) -> single or dual-event tick
          const nextPr = mutateCoreAlso
            ? { ...rawPr, title: `${rawPr.title} [updated]` }
            : rawPr;
          const b3 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: nextPr,
            subresources: {
              threads: { status: 'ok', data: { value: [] } },
              statuses: { status: 'ok', data: { value: changedStatuses } },
            },
            previousState: r2.nextState,
          });
          const r3 = advancePollingState(r2.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b3.snapshot,
            nextHydration: b3.nextHydration,
            nowMs: nowMs + 20_000,
          });

          if (mutateCoreAlso) {
            assert.strictEqual(r3.events.length, 2);
            const [e0, e1] = r3.events;
            assert.ok(e0 !== undefined && e1 !== undefined);
            assert.strictEqual(e0.name, 'ado.pull_request.updated');
            assert.match(e0.eventId, /^poll-pr-[0-9a-f]{24}$/);
            assert.strictEqual(e1.name, 'ado.pull_request.checks_changed');
            assert.match(e1.eventId, /^poll-pr-checks-[0-9a-f]{24}$/);
            assert.strictEqual(e1.data['overallState'], 'failed');
            assert.deepStrictEqual(e1.data['failedChecks'], ['CI-Build']);
          } else {
            assert.strictEqual(r3.events.length, 1);
            const e0 = r3.events[0];
            assert.ok(e0 !== undefined);
            assert.strictEqual(e0.name, 'ado.pull_request.checks_changed');
            assert.match(e0.eventId, /^poll-pr-checks-[0-9a-f]{24}$/);
            assert.strictEqual(e0.data['overallState'], 'failed');
            assert.deepStrictEqual(e0.data['failedChecks'], ['CI-Build']);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('permuting reviewers, statuses, and stages arrays emits 0 spurious events', async () => {
    const permute = <T>(items: readonly T[], seed: number): T[] => {
      const copy = [...items];
      let state = seed >>> 0 || 1;
      for (let i = copy.length - 1; i > 0; i -= 1) {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        const j = state % (i + 1);
        const tmp = copy[i];
        const swap = copy[j];
        if (tmp !== undefined && swap !== undefined) {
          copy[i] = swap;
          copy[j] = tmp;
        }
      }
      return copy;
    };

    await fc.assert(
      fc.property(
        prUriArb,
        pullRequestCoreRawArb,
        fc.array(statusEntryArb, { minLength: 1, maxLength: 8 }),
        pipelineUriArb,
        fc.array(stageRecordArb, { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        epochMsArb,
        (prUri, rawPr, statuses, pipeUri, stages, seed, nowMs) => {
          // PR: permute reviewers and statuses
          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: prUri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: [] } },
              statuses: { status: 'ok', data: { value: statuses } },
            },
            previousState: s0,
          });
          const r1 = advancePollingState(s0, {
            parsedUri: prUri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs,
          });

          const b2 = buildResourceSnapshot({
            parsedUri: prUri,
            primaryData: {
              ...rawPr,
              reviewers: permute(rawPr.reviewers, seed),
            },
            subresources: {
              threads: { status: 'ok', data: { value: [] } },
              statuses: {
                status: 'ok',
                data: { value: permute(statuses, seed + 1) },
              },
            },
            previousState: r1.nextState,
          });
          const r2 = advancePollingState(r1.nextState, {
            parsedUri: prUri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(r2.events.length, 0);

          // Pipeline: permute timeline stage records
          const buildRaw = {
            id: pipeUri.runId,
            status: 'inProgress',
            definition: { id: 4, name: 'Build' },
          };
          const ps0 = createInitialPollingState();
          const pb1 = buildResourceSnapshot({
            parsedUri: pipeUri,
            primaryData: buildRaw,
            subresources: {
              timeline: { status: 'ok', data: { records: stages } },
            },
            previousState: ps0,
          });
          const pr1 = advancePollingState(ps0, {
            parsedUri: pipeUri,
            isBaseline: true,
            snapshot: pb1.snapshot,
            nextHydration: pb1.nextHydration,
            nowMs,
          });

          const pb2 = buildResourceSnapshot({
            parsedUri: pipeUri,
            primaryData: buildRaw,
            subresources: {
              timeline: {
                status: 'ok',
                data: { records: permute(stages, seed + 2) },
              },
            },
            previousState: pr1.nextState,
          });
          const pr2 = advancePollingState(pr1.nextState, {
            parsedUri: pipeUri,
            isBaseline: false,
            snapshot: pb2.snapshot,
            nextHydration: pb2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(pr2.events.length, 0);
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('mid-stream /timeline and PR /threads+/statuses outage and recovery during concurrent core changes preserves subresource baseline', async () => {
    await fc.assert(
      fc.property(
        prUriArb,
        pullRequestCoreRawArb,
        threadListArb,
        fc.array(statusEntryArb, { minLength: 1, maxLength: 5 }),
        pipelineUriArb,
        fc.array(stageRecordArb, { minLength: 1, maxLength: 4 }),
        epochMsArb,
        (prUri, rawPr, threads, statuses, pipeUri, stages, nowMs) => {
          // PR: hydrated -> outage + core title change -> recovery with same threads/statuses
          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: prUri,
            primaryData: rawPr,
            subresources: {
              threads: { status: 'ok', data: { value: threads } },
              statuses: { status: 'ok', data: { value: statuses } },
            },
            previousState: s0,
          });
          const r1 = advancePollingState(s0, {
            parsedUri: prUri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs,
          });

          const updatedPr = { ...rawPr, title: `${rawPr.title} (concurrent)` };
          const b2 = buildResourceSnapshot({
            parsedUri: prUri,
            primaryData: updatedPr,
            subresources: {
              threads: { status: 'failed' },
              statuses: { status: 'failed' },
            },
            previousState: r1.nextState,
          });
          const r2 = advancePollingState(r1.nextState, {
            parsedUri: prUri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          // Core change emits PR updated ONLY (no false checks_changed during outage)
          assert.strictEqual(r2.events.length, 1);
          const coreEv = r2.events[0];
          assert.ok(coreEv !== undefined);
          assert.strictEqual(coreEv.name, 'ado.pull_request.updated');
          assert.strictEqual(coreEv.data['action'], 'updated');

          // Recovery with identical subresources emits 0 events
          const b3 = buildResourceSnapshot({
            parsedUri: prUri,
            primaryData: updatedPr,
            subresources: {
              threads: { status: 'ok', data: { value: threads } },
              statuses: { status: 'ok', data: { value: statuses } },
            },
            previousState: r2.nextState,
          });
          const r3 = advancePollingState(r2.nextState, {
            parsedUri: prUri,
            isBaseline: false,
            snapshot: b3.snapshot,
            nextHydration: b3.nextHydration,
            nowMs: nowMs + 20_000,
          });
          assert.strictEqual(r3.events.length, 0);

          // Pipeline: hydrated -> /timeline outage + core build status change -> recovery with same stages
          const buildStart = {
            id: pipeUri.runId,
            status: 'inProgress',
            definition: { id: 9, name: 'Deploy' },
          };
          const buildEnd = {
            ...buildStart,
            status: 'completed',
            result: 'succeeded',
          };
          const ps0 = createInitialPollingState();
          const pb1 = buildResourceSnapshot({
            parsedUri: pipeUri,
            primaryData: buildStart,
            subresources: {
              timeline: { status: 'ok', data: { records: stages } },
            },
            previousState: ps0,
          });
          const pr1 = advancePollingState(ps0, {
            parsedUri: pipeUri,
            isBaseline: true,
            snapshot: pb1.snapshot,
            nextHydration: pb1.nextHydration,
            nowMs,
          });

          const pb2 = buildResourceSnapshot({
            parsedUri: pipeUri,
            primaryData: buildEnd,
            subresources: { timeline: { status: 'failed' } },
            previousState: pr1.nextState,
          });
          const pr2 = advancePollingState(pr1.nextState, {
            parsedUri: pipeUri,
            isBaseline: false,
            snapshot: pb2.snapshot,
            nextHydration: pb2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(pr2.events.length, 1);
          const pipeEv = pr2.events[0];
          assert.ok(pipeEv !== undefined);
          assert.strictEqual(pipeEv.name, 'ado.pipeline.run_state_changed');
          assert.strictEqual(pipeEv.data['state'], 'completed');
          assert.strictEqual(pipeEv.data['stageName'], undefined);

          const pb3 = buildResourceSnapshot({
            parsedUri: pipeUri,
            primaryData: buildEnd,
            subresources: {
              timeline: { status: 'ok', data: { records: stages } },
            },
            previousState: pr2.nextState,
          });
          const pr3 = advancePollingState(pr2.nextState, {
            parsedUri: pipeUri,
            isBaseline: false,
            snapshot: pb3.snapshot,
            nextHydration: pb3.nextHydration,
            nowMs: nowMs + 20_000,
          });
          assert.strictEqual(pr3.events.length, 0);
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('advancePollingState handles non-finite and out-of-range nowMs timestamps safely', async () => {
    await fc.assert(
      fc.property(
        wiUriArb,
        workItemRawArb,
        fc.constantFrom(
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
          9_000_000_000_000_000,
          -9_000_000_000_000_000,
        ),
        (uri, raw, badNowMs) => {
          const s0 = createInitialPollingState();
          const b1 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: raw,
            previousState: s0,
          });
          const r1 = advancePollingState(s0, {
            parsedUri: uri,
            isBaseline: true,
            snapshot: b1.snapshot,
            nextHydration: b1.nextHydration,
            nowMs: badNowMs,
          });
          const b2 = buildResourceSnapshot({
            parsedUri: uri,
            primaryData: { ...raw, rev: raw.rev + 1 },
            previousState: r1.nextState,
          });
          const r2 = advancePollingState(r1.nextState, {
            parsedUri: uri,
            isBaseline: false,
            snapshot: b2.snapshot,
            nextHydration: b2.nextHydration,
            nowMs: badNowMs,
          });
          assert.strictEqual(r2.events.length, 1);
          const badTsEvent = r2.events[0];
          assert.ok(badTsEvent !== undefined);
          assert.strictEqual(badTsEvent.timestamp, '1970-01-01T00:00:00.000Z');
        },
      ),
      { numRuns: 80 },
    );
  });

  void it('inline threads, statuses, and stages (array and record) hydrate immediately and emit transitions cleanly', async () => {
    await fc.assert(
      fc.property(
        prUriArb,
        pullRequestCoreRawArb,
        pipelineUriArb,
        fc.constantFrom('array' as const, 'record' as const),
        epochMsArb,
        (prUri, rawPr, pipeUri, stagesFormat, nowMs) => {
          // Inline PR threads + statuses
          const pr0 = createInitialPollingState();
          const pb1 = buildResourceSnapshot({
            parsedUri: prUri,
            primaryData: {
              ...rawPr,
              threads: [{ id: 1, comments: [{ id: 1, content: 'hi' }] }],
              statuses: [
                { id: 1, state: 'pending', context: { name: 'Build' } },
              ],
            },
            previousState: pr0,
          });
          assert.strictEqual(pb1.nextHydration.prThreadsHydrated, true);
          assert.strictEqual(pb1.nextHydration.prStatusesHydrated, true);
          const pr1 = advancePollingState(pr0, {
            parsedUri: prUri,
            isBaseline: true,
            snapshot: pb1.snapshot,
            nextHydration: pb1.nextHydration,
            nowMs,
          });

          const pb2 = buildResourceSnapshot({
            parsedUri: prUri,
            primaryData: {
              ...rawPr,
              threads: [
                {
                  id: 1,
                  comments: [
                    { id: 1, content: 'hi' },
                    { id: 2, content: 'reply' },
                  ],
                },
              ],
              statuses: [
                { id: 1, state: 'succeeded', context: { name: 'Build' } },
              ],
            },
            previousState: pr1.nextState,
          });
          const pr2 = advancePollingState(pr1.nextState, {
            parsedUri: prUri,
            isBaseline: false,
            snapshot: pb2.snapshot,
            nextHydration: pb2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(pr2.events.length, 2);
          const [inlineE0, inlineE1] = pr2.events;
          assert.ok(inlineE0 !== undefined && inlineE1 !== undefined);
          assert.strictEqual(inlineE0.data['action'], 'commented');
          assert.strictEqual(inlineE1.name, 'ado.pull_request.checks_changed');
          assert.strictEqual(inlineE1.data['overallState'], 'succeeded');

          // Inline pipeline stages (array or record)
          const makeStages = (stageState: string, stageResult: string) =>
            stagesFormat === 'array'
              ? [
                  {
                    id: 'deploy',
                    name: 'DeployProd',
                    state: stageState,
                    result: stageResult,
                  },
                ]
              : {
                  deploy: {
                    name: 'DeployProd',
                    state: stageState,
                    result: stageResult,
                  },
                };

          const ps0 = createInitialPollingState();
          const sb1 = buildResourceSnapshot({
            parsedUri: pipeUri,
            primaryData: {
              id: pipeUri.runId,
              status: 'inProgress',
              stages: makeStages('inProgress', ''),
            },
            previousState: ps0,
          });
          assert.strictEqual(sb1.nextHydration.pipelineTimelineHydrated, true);
          const sr1 = advancePollingState(ps0, {
            parsedUri: pipeUri,
            isBaseline: true,
            snapshot: sb1.snapshot,
            nextHydration: sb1.nextHydration,
            nowMs,
          });

          const sb2 = buildResourceSnapshot({
            parsedUri: pipeUri,
            primaryData: {
              id: pipeUri.runId,
              status: 'inProgress',
              stages: makeStages('completed', 'failed'),
            },
            previousState: sr1.nextState,
          });
          const sr2 = advancePollingState(sr1.nextState, {
            parsedUri: pipeUri,
            isBaseline: false,
            snapshot: sb2.snapshot,
            nextHydration: sb2.nextHydration,
            nowMs: nowMs + 10_000,
          });
          assert.strictEqual(sr2.events.length, 1);
          const stageEv = sr2.events[0];
          assert.ok(stageEv !== undefined);
          assert.strictEqual(stageEv.data['stageName'], 'DeployProd');
          assert.strictEqual(stageEv.data['result'], 'failed');
        },
      ),
      { numRuns: 100 },
    );
  });
});
