import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { CANONICAL_EVENT_NAMES } from './catalog.ts';
import type { CanonicalEventName, EventOccurrence } from './catalog.ts';
import { EventsErrorCode, isEventsProtocolError } from './errors.ts';
import {
  DEFAULT_HEARTBEAT_MS,
  DEFAULT_MAX_ACTIVE_STREAMS_PER_SESSION,
  DEFAULT_MAX_GLOBAL_STREAMS,
  DEFAULT_MAX_GLOBAL_WATCHERS,
  DEFAULT_MAX_POLL_EVENTS,
  DEFAULT_MAX_SUBSCRIPTIONS_PER_SESSION,
  DEFAULT_NEXT_POLL_MS,
  MAX_HEARTBEAT_MS,
  MAX_POLL_EVENTS,
  MIN_HEARTBEAT_MS,
  SUBSCRIPTION_ID_META_KEY,
  assertStreamQuota,
  buildSessionWatcherKey,
  buildStreamNotification,
  computeNextPollMs,
  drainOrderedStreamEntries,
  parseOpenStreamRequest,
  parsePollEventsRequest,
  parseReadEventResourceRequest,
  planResourceSubscription,
  planStreamReplay,
  recordRateLimitBackoffState,
  resolveEventEngineConfig,
} from './event-engine-core.ts';
import {
  canonicalizeEventResourceUri,
  parseEventResourceUri,
} from './event-uri.ts';
import { BoundedRingBuffer, formatCursor, parseCursor } from './ring-buffer.ts';
import type { RingBufferEntry } from './ring-buffer.ts';

const hexEpochArb = fc
  .array(fc.constantFrom(...'0123456789abcdef'.split('')), {
    minLength: 8,
    maxLength: 8,
  })
  .map((chars) => chars.join(''));

const canonicalEventNameArb: fc.Arbitrary<CanonicalEventName> = fc.constantFrom(
  ...CANONICAL_EVENT_NAMES,
);

const validCursorArb = fc
  .tuple(hexEpochArb, fc.integer({ min: 0, max: 1_000_000 }))
  .map(([epoch, seq]) => formatCursor(epoch, seq));

const safeSlugArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,15}$/);

const watchableResourceUriArb = fc
  .tuple(
    safeSlugArb,
    safeSlugArb,
    fc.constantFrom('pull-requests', 'pipelines', 'work-items'),
    fc.integer({ min: 1, max: 100_000 }),
  )
  .map(
    ([org, project, kind, id]) =>
      `ado://${org}/${project}/events/${kind}/${id}`,
  );

const feedResourceUriArb = fc
  .tuple(safeSlugArb, safeSlugArb)
  .map(([org, project]) => `ado://${org}/${project}/events/feed`);

const anyValidResourceUriArb = fc.oneof(
  watchableResourceUriArb,
  feedResourceUriArb,
);

function makeOccurrence(
  name: CanonicalEventName,
  project: string,
  index: number,
): EventOccurrence {
  return {
    eventId: `evt-${index}`,
    name,
    timestamp: '2026-11-25T12:00:00Z',
    data: {
      project,
      workItemId: index,
      pullRequestId: index,
      runId: index,
      eventAction: 'updated',
    },
  };
}

function makeRingBufferEntry(
  epoch: string,
  seq: number,
  index: number,
): RingBufferEntry<EventOccurrence> {
  return {
    cursor: formatCursor(epoch, seq),
    seq,
    timestamp: 1_700_000_000_000 + seq,
    item: makeOccurrence('ado.work_item.updated', 'DemoProject', index),
  };
}

void describe('event-engine-core property invariants', () => {
  void it('resolveEventEngineConfig is idempotent and enforces poll floor >= 10_000ms and positive integer quotas', async () => {
    const maybeNumberArb = fc.oneof(
      fc.constant(undefined),
      fc.double({ noDefaultInfinity: false, noNaN: false }),
      fc.integer({ min: -50, max: 100_000 }),
    );

    await fc.assert(
      fc.property(
        maybeNumberArb,
        maybeNumberArb,
        maybeNumberArb,
        maybeNumberArb,
        maybeNumberArb,
        (
          pollIntervalMs,
          maxSubscriptionsPerSession,
          maxGlobalWatchers,
          maxActiveStreamsPerSession,
          maxGlobalStreams,
        ) => {
          const resolved = resolveEventEngineConfig({
            pollIntervalMs,
            maxSubscriptionsPerSession,
            maxGlobalWatchers,
            maxActiveStreamsPerSession,
            maxGlobalStreams,
          });

          // Idempotence: resolving an already-resolved config produces an identical config
          assert.deepEqual(resolveEventEngineConfig(resolved), resolved);

          assert.ok(Number.isInteger(resolved.pollIntervalMs));
          assert.ok(resolved.pollIntervalMs >= 10_000);
          if (
            pollIntervalMs === undefined ||
            !Number.isFinite(pollIntervalMs)
          ) {
            assert.equal(resolved.pollIntervalMs, 30_000);
          }

          const checkQuota = (
            input: number | undefined,
            actual: number,
            fallback: number,
          ) => {
            assert.ok(Number.isInteger(actual) && actual >= 1);
            if (input !== undefined && Number.isInteger(input) && input >= 1) {
              assert.equal(actual, input);
            } else {
              assert.equal(actual, fallback);
            }
          };

          checkQuota(
            maxSubscriptionsPerSession,
            resolved.maxSubscriptionsPerSession,
            DEFAULT_MAX_SUBSCRIPTIONS_PER_SESSION,
          );
          checkQuota(
            maxGlobalWatchers,
            resolved.maxGlobalWatchers,
            DEFAULT_MAX_GLOBAL_WATCHERS,
          );
          checkQuota(
            maxActiveStreamsPerSession,
            resolved.maxActiveStreamsPerSession,
            DEFAULT_MAX_ACTIVE_STREAMS_PER_SESSION,
          );
          checkQuota(
            maxGlobalStreams,
            resolved.maxGlobalStreams,
            DEFAULT_MAX_GLOBAL_STREAMS,
          );
        },
      ),
    );
  });

  void it('recordRateLimitBackoffState and computeNextPollMs always return finite >= DEFAULT_NEXT_POLL_MS, expire at backoffUntilMs, and survive non-finite state', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.double({
            min: -100_000,
            max: 1_000_000,
            noDefaultInfinity: true,
            noNaN: true,
          }),
          fc.constant(Number.POSITIVE_INFINITY),
          fc.constant(Number.NEGATIVE_INFINITY),
          fc.constant(Number.NaN),
        ),
        fc.integer({ min: 0, max: 1_000_000_000 }),
        fc.integer({ min: -50_000, max: 1_500_000 }),
        (retryAfterMs, recordedAtMs, deltaMs) => {
          const state = recordRateLimitBackoffState(retryAfterMs, recordedAtMs);
          assert.ok(Number.isFinite(state.backoffPollMs));
          assert.ok(state.backoffPollMs >= DEFAULT_NEXT_POLL_MS);
          if (!Number.isFinite(retryAfterMs)) {
            assert.equal(state.backoffPollMs, DEFAULT_NEXT_POLL_MS);
          }
          assert.equal(
            state.backoffUntilMs,
            recordedAtMs + state.backoffPollMs,
          );

          const queryNowMs = recordedAtMs + deltaMs;
          const nextPollMs = computeNextPollMs(state, queryNowMs);
          assert.ok(nextPollMs >= DEFAULT_NEXT_POLL_MS);

          if (queryNowMs < state.backoffUntilMs) {
            assert.equal(nextPollMs, state.backoffPollMs);
          } else {
            assert.equal(nextPollMs, DEFAULT_NEXT_POLL_MS);
          }

          // Exact expiry boundary
          assert.equal(
            computeNextPollMs(state, state.backoffUntilMs),
            DEFAULT_NEXT_POLL_MS,
          );
        },
      ),
    );

    // Resilience against corrupted/non-finite backoffPollMs or backoffUntilMs
    const nonFiniteOrNumberArb = fc.oneof(
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY),
      fc.double({ noNaN: false, noDefaultInfinity: false }),
    );
    await fc.assert(
      fc.property(
        nonFiniteOrNumberArb,
        nonFiniteOrNumberArb,
        nonFiniteOrNumberArb,
        (backoffPollMs, backoffUntilMs, nowMs) => {
          const next = computeNextPollMs(
            { backoffPollMs, backoffUntilMs },
            nowMs,
          );
          assert.ok(Number.isFinite(next));
          assert.ok(next >= DEFAULT_NEXT_POLL_MS);
          if (!Number.isFinite(backoffPollMs)) {
            assert.equal(next, DEFAULT_NEXT_POLL_MS);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('parsePollEventsRequest clamps maxEvents into [1, MAX_POLL_EVENTS] and rejects invalid bounds or unknown events with exact codes', async () => {
    await fc.assert(
      fc.property(
        canonicalEventNameArb,
        fc.option(fc.integer({ min: 1, max: 10_000 }), { nil: undefined }),
        fc.option(validCursorArb, { nil: null }),
        (name, maxEvents, cursor) => {
          const parsed = parsePollEventsRequest({ name, maxEvents, cursor });
          assert.equal(parsed.name, name);
          assert.equal(parsed.cursor, cursor);
          assert.ok(
            parsed.maxEvents >= 1 && parsed.maxEvents <= MAX_POLL_EVENTS,
          );
          if (maxEvents === undefined) {
            assert.equal(parsed.maxEvents, DEFAULT_MAX_POLL_EVENTS);
          } else {
            assert.equal(
              parsed.maxEvents,
              Math.min(maxEvents, MAX_POLL_EVENTS),
            );
          }
        },
      ),
    );

    await fc.assert(
      fc.property(
        canonicalEventNameArb,
        fc.oneof(
          fc.integer({ max: 0 }),
          fc.double({ min: 0.1, max: 100.9, noInteger: true, noNaN: true }),
          fc.constant(Number.NaN),
          fc.constant('50'),
        ),
        (name, badMaxEvents) => {
          assert.throws(
            () => parsePollEventsRequest({ name, maxEvents: badMaxEvents }),
            (err: unknown) =>
              isEventsProtocolError(err) &&
              err.code === EventsErrorCode.InvalidParams,
          );
        },
      ),
    );

    await fc.assert(
      fc.property(
        fc
          .string({ minLength: 1, maxLength: 40 })
          .filter(
            (s) => !(CANONICAL_EVENT_NAMES as readonly string[]).includes(s),
          ),
        (unknownName) => {
          assert.throws(
            () => parsePollEventsRequest({ name: unknownName, cursor: null }),
            (err: unknown) =>
              isEventsProtocolError(err) &&
              err.code === EventsErrorCode.NotFound,
          );
        },
      ),
    );
  });

  void it('parseOpenStreamRequest clamps heartbeatMs to [MIN_HEARTBEAT_MS, MAX_HEARTBEAT_MS] and validates error codes', async () => {
    await fc.assert(
      fc.property(
        canonicalEventNameArb,
        fc.option(
          fc.double({
            min: 0.001,
            max: 1_000_000,
            noNaN: true,
            noDefaultInfinity: true,
          }),
          { nil: undefined },
        ),
        fc.option(validCursorArb, { nil: null }),
        fc.option(fc.oneof(fc.string(), fc.integer()), { nil: undefined }),
        (name, heartbeatMs, cursor, subscriptionId) => {
          const parsed = parseOpenStreamRequest(
            { name, heartbeatMs, cursor },
            subscriptionId,
          );
          assert.equal(parsed.eventName, name);
          assert.equal(parsed.cursor, cursor);
          assert.ok(Number.isInteger(parsed.grantedHeartbeatMs));
          assert.ok(parsed.grantedHeartbeatMs >= MIN_HEARTBEAT_MS);
          assert.ok(parsed.grantedHeartbeatMs <= MAX_HEARTBEAT_MS);
          if (heartbeatMs === undefined) {
            assert.equal(parsed.grantedHeartbeatMs, DEFAULT_HEARTBEAT_MS);
          } else {
            assert.equal(
              parsed.grantedHeartbeatMs,
              Math.min(
                MAX_HEARTBEAT_MS,
                Math.max(MIN_HEARTBEAT_MS, Math.trunc(heartbeatMs)),
              ),
            );
          }

          if (subscriptionId === undefined) {
            assert.equal(parsed.meta, undefined);
          } else {
            assert.deepEqual(parsed.meta, {
              [SUBSCRIPTION_ID_META_KEY]: subscriptionId,
            });
          }
        },
      ),
    );

    await fc.assert(
      fc.property(
        canonicalEventNameArb,
        fc.oneof(
          fc.double({ max: 0, noNaN: true, noDefaultInfinity: true }),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY),
          fc.constant(Number.NEGATIVE_INFINITY),
          fc.constant('30000'),
        ),
        (name, badHeartbeatMs) => {
          assert.throws(
            () => parseOpenStreamRequest({ name, heartbeatMs: badHeartbeatMs }),
            (err: unknown) =>
              isEventsProtocolError(err) &&
              err.code === EventsErrorCode.InvalidParams,
          );
        },
      ),
    );
  });

  void it('parsePollEventsRequest and parseOpenStreamRequest reject non-objects, bad/unknown names, invalid cursors, and invalid filterArgs', async () => {
    const nonObjectArb = fc.oneof(
      fc.constant(null),
      fc.constant(undefined),
      fc.string(),
      fc.integer(),
      fc.boolean(),
      fc.array(fc.string()),
    );
    await fc.assert(
      fc.property(nonObjectArb, (badParams) => {
        for (const fn of [parsePollEventsRequest, parseOpenStreamRequest]) {
          assert.throws(
            () => fn(badParams),
            (err: unknown) =>
              isEventsProtocolError(err) &&
              err.code === EventsErrorCode.InvalidParams,
          );
        }
      }),
      { numRuns: 80 },
    );

    const badNameArb = fc.oneof(
      fc.constant(''),
      fc.constant(null),
      fc.constant(undefined),
      fc.integer(),
      fc.boolean(),
      fc.constant({}),
    );
    await fc.assert(
      fc.property(badNameArb, (badName) => {
        for (const fn of [parsePollEventsRequest, parseOpenStreamRequest]) {
          assert.throws(
            () => fn({ name: badName }),
            (err: unknown) =>
              isEventsProtocolError(err) &&
              err.code === EventsErrorCode.InvalidParams,
          );
        }
      }),
      { numRuns: 80 },
    );

    await fc.assert(
      fc.property(
        fc
          .string({ minLength: 1, maxLength: 40 })
          .filter(
            (s) => !(CANONICAL_EVENT_NAMES as readonly string[]).includes(s),
          ),
        (unknownName) => {
          assert.throws(
            () => parseOpenStreamRequest({ name: unknownName, cursor: null }),
            (err: unknown) =>
              isEventsProtocolError(err) &&
              err.code === EventsErrorCode.NotFound,
          );
        },
      ),
      { numRuns: 80 },
    );

    const invalidCursorArb = fc.oneof(
      fc.constant(''),
      fc.constant('v2:12345678:0'),
      fc.constant('v1:short:1'),
      fc.constant('v1:12345678:-1'),
      fc.constant('not-a-cursor'),
      fc.integer(),
      fc.constant({}),
    );
    await fc.assert(
      fc.property(
        canonicalEventNameArb,
        invalidCursorArb,
        (name, badCursor) => {
          for (const fn of [parsePollEventsRequest, parseOpenStreamRequest]) {
            assert.throws(
              () => fn({ name, cursor: badCursor }),
              (err: unknown) =>
                isEventsProtocolError(err) &&
                err.code === EventsErrorCode.InvalidParams,
            );
          }
        },
      ),
      { numRuns: 100 },
    );

    const invalidFilterArgsArb = fc.oneof(
      fc.constant('not-an-object'),
      fc.constant([]),
      fc.constant({ unknownFilterKey: 'x' }),
      fc.constant({ projectId: '' }),
      fc.constant({ projectId: 123 }),
    );
    await fc.assert(
      fc.property(
        canonicalEventNameArb,
        invalidFilterArgsArb,
        (name, badFilterArgs) => {
          for (const fn of [parsePollEventsRequest, parseOpenStreamRequest]) {
            assert.throws(
              () => fn({ name, arguments: badFilterArgs }),
              (err: unknown) =>
                isEventsProtocolError(err) &&
                err.code === EventsErrorCode.InvalidParams,
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('preserves error-code asymmetry between parseReadEventResourceRequest (NotFound) and planResourceSubscription (InvalidParams)', async () => {
    const invalidUriArb = fc.oneof(
      fc.constant('https://dev.azure.com/org/project'),
      fc.constant('ado://org/project/not-events/feed'),
      fc.constant('ado://org/project/events/work-items/0'),
      fc.constant('ado://org/project/events/pull-requests/abc'),
      fc
        .string({ maxLength: 30 })
        .filter((s) => parseEventResourceUri(s) === null),
    );

    await fc.assert(
      fc.property(invalidUriArb, (badUri) => {
        assert.throws(
          () => parseReadEventResourceRequest(badUri),
          (err: unknown) =>
            isEventsProtocolError(err) && err.code === EventsErrorCode.NotFound,
        );
        assert.throws(
          () =>
            planResourceSubscription({
              closed: false,
              sessionId: 'session-1',
              uri: badUri,
              activeWatcherCount: 0,
              maxSubscriptionsPerSession: 20,
              maxGlobalWatchers: 100,
            }),
          (err: unknown) =>
            isEventsProtocolError(err) &&
            err.code === EventsErrorCode.InvalidParams,
        );
      }),
    );

    await fc.assert(
      fc.property(
        anyValidResourceUriArb,
        fc.option(
          fc.oneof(
            fc.integer({ min: -100, max: 10_000 }),
            fc.double({ noDefaultInfinity: false, noNaN: false }),
          ),
          { nil: undefined },
        ),
        (uri, maxEvents) => {
          const parsed = parseReadEventResourceRequest(uri, { maxEvents });
          assert.ok(
            parsed.maxEvents >= 1 && parsed.maxEvents <= MAX_POLL_EVENTS,
          );
          if (
            maxEvents !== undefined &&
            Number.isInteger(maxEvents) &&
            maxEvents > 0
          ) {
            assert.equal(
              parsed.maxEvents,
              Math.min(maxEvents, MAX_POLL_EVENTS),
            );
          } else {
            assert.equal(parsed.maxEvents, MAX_POLL_EVENTS);
          }
        },
      ),
    );
  });

  void it('planResourceSubscription guarantees idempotent re-subscribe, watcherless feeds, session-isolated keys, and exact quota errors', async () => {
    await fc.assert(
      fc.property(
        safeSlugArb,
        safeSlugArb,
        anyValidResourceUriArb,
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 1, max: 200 }),
        (sessionA, sessionB, uri, maxSubs, maxWatchers) => {
          const parsed = parseEventResourceUri(uri);
          assert.ok(parsed);
          const canonicalKey = canonicalizeEventResourceUri(parsed);

          // Idempotent re-subscribe NEVER trips either quota even when both are full
          const existingFull = new Set<string>([canonicalKey]);
          for (let i = 1; i < maxSubs; i += 1) {
            existingFull.add(`ado://org/proj/events/work-items/${i + 200_000}`);
          }
          const dupDecision = planResourceSubscription({
            closed: false,
            sessionId: sessionA,
            uri,
            existingSessionKeys: existingFull,
            activeWatcherCount: maxWatchers,
            maxSubscriptionsPerSession: maxSubs,
            maxGlobalWatchers: maxWatchers,
          });
          assert.equal(dupDecision.action, 'update-existing');
          assert.equal(dupDecision.canonicalKey, canonicalKey);

          // Fresh create when under quotas
          const decisionA = planResourceSubscription({
            closed: false,
            sessionId: sessionA,
            uri,
            activeWatcherCount: 0,
            maxSubscriptionsPerSession: maxSubs,
            maxGlobalWatchers: maxWatchers,
          });
          assert.equal(decisionA.action, 'create');
          assert.equal(
            decisionA.watcherKey,
            buildSessionWatcherKey(sessionA, canonicalKey),
          );
          assert.equal(decisionA.needsWatcher, parsed.kind !== 'feed');

          if (sessionA !== sessionB) {
            const decisionB = planResourceSubscription({
              closed: false,
              sessionId: sessionB,
              uri,
              activeWatcherCount: 0,
              maxSubscriptionsPerSession: maxSubs,
              maxGlobalWatchers: maxWatchers,
            });
            assert.equal(decisionB.action, 'create');
            assert.notEqual(decisionA.watcherKey, decisionB.watcherKey);
          }
        },
      ),
    );

    // Feed URI never needs a watcher and succeeds even when global watchers are saturated
    await fc.assert(
      fc.property(
        safeSlugArb,
        feedResourceUriArb,
        fc.integer({ min: 1, max: 100 }),
        (sessionId, feedUri, maxWatchers) => {
          const decision = planResourceSubscription({
            closed: false,
            sessionId,
            uri: feedUri,
            activeWatcherCount: maxWatchers,
            maxSubscriptionsPerSession: 20,
            maxGlobalWatchers: maxWatchers,
          });
          assert.equal(decision.action, 'create');
          assert.equal(decision.needsWatcher, false);
        },
      ),
    );

    // Watchable URI rejects with exact { limit, current } when global watchers are saturated
    await fc.assert(
      fc.property(
        safeSlugArb,
        watchableResourceUriArb,
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 0, max: 20 }),
        (sessionId, watchableUri, maxWatchers, extra) => {
          const activeWatcherCount = maxWatchers + extra;
          assert.throws(
            () =>
              planResourceSubscription({
                closed: false,
                sessionId,
                uri: watchableUri,
                activeWatcherCount,
                maxSubscriptionsPerSession: 20,
                maxGlobalWatchers: maxWatchers,
              }),
            (err: unknown) => {
              assert.ok(isEventsProtocolError(err));
              assert.equal(err.code, EventsErrorCode.ResourceExhausted);
              assert.deepEqual(err.data, {
                limit: maxWatchers,
                current: activeWatcherCount,
              });
              return true;
            },
          );
        },
      ),
    );

    // closed: true always throws Internal regardless of URI validity or quota state
    await fc.assert(
      fc.property(
        safeSlugArb,
        fc.oneof(anyValidResourceUriArb, fc.constant('invalid-uri')),
        (sessionId, uri) => {
          assert.throws(
            () =>
              planResourceSubscription({
                closed: true,
                sessionId,
                uri,
                activeWatcherCount: 0,
                maxSubscriptionsPerSession: 20,
                maxGlobalWatchers: 100,
              }),
            (err: unknown) =>
              isEventsProtocolError(err) &&
              err.code === EventsErrorCode.Internal,
          );
        },
      ),
      { numRuns: 80 },
    );

    // Per-session subscription quota exhaustion rejects BOTH feed and watchable URIs
    // AND takes precedence over global watcher limits when both are saturated
    await fc.assert(
      fc.property(
        safeSlugArb,
        anyValidResourceUriArb,
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 1, max: 50 }),
        (sessionId, uri, maxSubs, extraSubs, maxWatchers) => {
          const parsed = parseEventResourceUri(uri);
          assert.ok(parsed);
          const canonicalKey = canonicalizeEventResourceUri(parsed);

          const existingKeys = new Set<string>();
          let counter = 500_000;
          while (existingKeys.size < maxSubs + extraSubs) {
            const candidate = `ado://other-org/other-proj/events/work-items/${counter++}`;
            if (candidate !== canonicalKey) {
              existingKeys.add(candidate);
            }
          }

          assert.throws(
            () =>
              planResourceSubscription({
                closed: false,
                sessionId,
                uri,
                existingSessionKeys: existingKeys,
                activeWatcherCount: maxWatchers + 5, // global watcher limit ALSO exhausted
                maxSubscriptionsPerSession: maxSubs,
                maxGlobalWatchers: maxWatchers,
              }),
            (err: unknown) => {
              assert.ok(isEventsProtocolError(err));
              assert.equal(err.code, EventsErrorCode.ResourceExhausted);
              assert.deepEqual(err.data, {
                limit: maxSubs,
                current: existingKeys.size,
              });
              return true;
            },
          );
        },
      ),
      { numRuns: 120 },
    );
  });

  void it('assertStreamQuota enforces per-session and global limits with exact ResourceExhausted data', async () => {
    await fc.assert(
      fc.property(
        fc.option(safeSlugArb, { nil: undefined }),
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 1, max: 100 }),
        (
          sessionId,
          currentSessionStreams,
          activeGlobalStreams,
          maxActiveStreamsPerSession,
          maxGlobalStreams,
        ) => {
          const sessionExceeded =
            sessionId !== undefined &&
            currentSessionStreams >= maxActiveStreamsPerSession;
          const globalExceeded = activeGlobalStreams >= maxGlobalStreams;

          if (!sessionExceeded && !globalExceeded) {
            assert.doesNotThrow(() =>
              assertStreamQuota({
                sessionId,
                currentSessionStreams,
                activeGlobalStreams,
                maxActiveStreamsPerSession,
                maxGlobalStreams,
              }),
            );
            return;
          }

          assert.throws(
            () =>
              assertStreamQuota({
                sessionId,
                currentSessionStreams,
                activeGlobalStreams,
                maxActiveStreamsPerSession,
                maxGlobalStreams,
              }),
            (err: unknown) => {
              assert.ok(isEventsProtocolError(err));
              assert.equal(err.code, EventsErrorCode.ResourceExhausted);
              if (sessionExceeded) {
                assert.deepEqual(err.data, {
                  limit: maxActiveStreamsPerSession,
                  current: currentSessionStreams,
                });
              } else {
                assert.deepEqual(err.data, {
                  limit: maxGlobalStreams,
                  current: activeGlobalStreams,
                });
              }
              return true;
            },
          );
        },
      ),
    );
  });

  void it('planStreamReplay against real BoundedRingBuffer preserves monotonic cursors, zero gaps/duplicates, and truncation semantics', async () => {
    await fc.assert(
      fc.property(
        hexEpochArb,
        fc.integer({ min: 5, max: 60 }),
        fc.array(
          fc.record({
            name: fc.constantFrom<CanonicalEventName>(
              'ado.work_item.updated',
              'ado.git.pushed',
            ),
            project: fc.constantFrom('Alpha', 'Beta'),
          }),
          { minLength: 0, maxLength: 100 },
        ),
        fc.integer({ min: 0, max: 120 }),
        fc.boolean(),
        (epoch, capacity, specs, rawCursorSeq, useForeignEpoch) => {
          const buffer = new BoundedRingBuffer<EventOccurrence>({
            maxEntries: capacity,
            epoch,
            now: () => 1_700_000_000_000,
          });

          const pushedEntries: RingBufferEntry<EventOccurrence>[] = [];
          for (const [i, spec] of specs.entries()) {
            pushedEntries.push(
              buffer.push(makeOccurrence(spec.name, spec.project, i + 1)),
            );
          }

          // Omitted cursor -> live tail with zero replay
          const tailPlan = planStreamReplay(buffer, {
            eventName: 'ado.work_item.updated',
            filterArgs: { projectId: 'Alpha' },
            cursor: null,
          });
          assert.equal(tailPlan.initialCursor, buffer.headCursor);
          assert.equal(tailPlan.truncated, false);
          assert.deepEqual(tailPlan.replayEntries, []);
          assert.equal(tailPlan.initialDeliveredSeq, buffer.currentSeq);

          // Explicit cursor -> replay matching retained entries
          const cursorEpoch = useForeignEpoch
            ? epoch === 'deadbeef'
              ? 'cafebabe'
              : 'deadbeef'
            : epoch;
          const cursorSeq = Math.min(rawCursorSeq, specs.length + 10);
          const cursor = formatCursor(cursorEpoch, cursorSeq);

          const plan = planStreamReplay(buffer, {
            eventName: 'ado.work_item.updated',
            filterArgs: { projectId: 'Alpha' },
            cursor,
          });

          assert.equal(plan.initialDeliveredSeq, 0);

          const retained = pushedEntries.slice(-capacity);
          const firstRetained = retained[0];
          const oldestRetainedSeq =
            firstRetained !== undefined
              ? firstRetained.seq
              : buffer.currentSeq + 1;
          const isFuture = !useForeignEpoch && cursorSeq > buffer.currentSeq;
          const expectedTruncated =
            !useForeignEpoch && cursorSeq === buffer.currentSeq
              ? false
              : retained.length === 0
                ? useForeignEpoch || isFuture || cursorSeq < buffer.currentSeq
                : useForeignEpoch ||
                  isFuture ||
                  oldestRetainedSeq > cursorSeq + 1;

          assert.equal(plan.truncated, expectedTruncated);

          const minSeqExclusive = useForeignEpoch || isFuture ? 0 : cursorSeq;
          const expectedEntries = retained.filter(
            (e) =>
              e.seq > minSeqExclusive &&
              e.item.name === 'ado.work_item.updated' &&
              e.item.data['project'] === 'Alpha',
          );

          assert.deepEqual(
            plan.replayEntries.map((e) => e.seq),
            expectedEntries.map((e) => e.seq),
          );

          // Strictly monotonic cursors from initialCursor through all replay entries
          const parsedInitial = parseCursor(plan.initialCursor);
          assert.ok(parsedInitial);
          assert.equal(parsedInitial.epoch, epoch);

          let prevSeq = parsedInitial.seq;
          for (const entry of plan.replayEntries) {
            const parsedEntry = parseCursor(entry.cursor);
            assert.ok(parsedEntry);
            assert.equal(parsedEntry.epoch, epoch);
            assert.ok(entry.seq > prevSeq);
            prevSeq = entry.seq;
          }

          if (plan.replayEntries.length > 0) {
            assert.equal(
              plan.initialCursor,
              plan.truncated ? formatCursor(epoch, 0) : cursor,
            );
          } else {
            assert.equal(plan.initialCursor, buffer.headCursor);
          }
        },
      ),
    );
  });

  void it('planStreamReplay spans multiple MAX_POLL_EVENTS pages across capacities and evicted cursors, preserving first-page truncation and v1:<epoch>:0 initialCursor', async () => {
    await fc.assert(
      fc.property(
        hexEpochArb,
        fc.integer({
          min: MAX_POLL_EVENTS + 10,
          max: MAX_POLL_EVENTS * 2 + 80,
        }),
        fc.integer({ min: 0, max: 120 }),
        fc.boolean(),
        (epoch, capacity, overflowCount, useEvictedCursor) => {
          const totalPushed = capacity + overflowCount;
          const buffer = new BoundedRingBuffer<EventOccurrence>({
            maxEntries: capacity,
            epoch,
            now: () => 1_700_000_000_000,
          });
          const bootCursor = buffer.headCursor;
          for (let i = 1; i <= totalPushed; i += 1) {
            buffer.push(makeOccurrence('ado.work_item.updated', 'Alpha', i));
          }

          const oldestRetainedSeq = totalPushed - capacity + 1;
          const requestCursor = useEvictedCursor
            ? overflowCount > 0
              ? bootCursor
              : formatCursor(epoch === 'deadbeef' ? 'cafebabe' : 'deadbeef', 1)
            : formatCursor(epoch, oldestRetainedSeq - 1);

          const plan = planStreamReplay(buffer, {
            eventName: 'ado.work_item.updated',
            filterArgs: { projectId: 'Alpha' },
            cursor: requestCursor,
          });

          assert.equal(plan.replayEntries.length, capacity);
          assert.ok(plan.replayEntries.length > MAX_POLL_EVENTS);
          const firstReplay = plan.replayEntries[0];
          const lastReplay = plan.replayEntries[plan.replayEntries.length - 1];
          assert.ok(firstReplay !== undefined && lastReplay !== undefined);
          assert.equal(firstReplay.seq, oldestRetainedSeq);
          assert.equal(lastReplay.seq, totalPushed);
          for (let i = 1; i < plan.replayEntries.length; i += 1) {
            const curr = plan.replayEntries[i];
            const prev = plan.replayEntries[i - 1];
            assert.ok(curr !== undefined && prev !== undefined);
            assert.equal(curr.seq, prev.seq + 1);
          }

          if (useEvictedCursor) {
            assert.equal(plan.truncated, true);
            assert.equal(plan.initialCursor, formatCursor(epoch, 0));
          } else {
            assert.equal(plan.truncated, false);
            assert.equal(plan.initialCursor, requestCursor);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  void it('drainOrderedStreamEntries is strictly increasing, idempotent on re-drain, and permutation-invariant', async () => {
    await fc.assert(
      fc.property(
        hexEpochArb,
        fc.array(fc.integer({ min: 1, max: 200 }), {
          minLength: 0,
          maxLength: 50,
        }),
        fc.integer({ min: 0, max: 220 }),
        (epoch, seqs, lastDeliveredSeq) => {
          const entries = seqs.map((seq, idx) =>
            makeRingBufferEntry(epoch, seq, idx),
          );
          const snapshotBefore = entries.map((e) => e.seq);

          const first = drainOrderedStreamEntries(entries, lastDeliveredSeq);

          // Input array must not be mutated
          assert.deepEqual(
            entries.map((e) => e.seq),
            snapshotBefore,
          );

          // Strictly increasing seqs, all > lastDeliveredSeq, zero duplicates
          let prev = lastDeliveredSeq;
          for (const entry of first.toDeliver) {
            assert.ok(entry.seq > prev);
            prev = entry.seq;
          }

          const expectedUniqueSeqs = Array.from(
            new Set(seqs.filter((s) => s > lastDeliveredSeq)),
          ).sort((a, b) => a - b);

          assert.deepEqual(
            first.toDeliver.map((e) => e.seq),
            expectedUniqueSeqs,
          );

          if (expectedUniqueSeqs.length === 0) {
            assert.equal(first.lastDeliveredSeq, lastDeliveredSeq);
            assert.equal(first.lastCursor, undefined);
          } else {
            const maxSeq = expectedUniqueSeqs[expectedUniqueSeqs.length - 1];
            assert.ok(maxSeq !== undefined);
            assert.equal(first.lastDeliveredSeq, maxSeq);
            assert.equal(first.lastCursor, formatCursor(epoch, maxSeq));
          }

          // Idempotent dedup: draining again from new watermark delivers nothing
          const second = drainOrderedStreamEntries(
            entries,
            first.lastDeliveredSeq,
          );
          assert.deepEqual(second.toDeliver, []);
          assert.equal(second.lastDeliveredSeq, first.lastDeliveredSeq);
          assert.equal(second.lastCursor, undefined);

          // Reversed input order produces identical sequence order and watermark
          const reversed = drainOrderedStreamEntries(
            [...entries].reverse(),
            lastDeliveredSeq,
          );
          assert.deepEqual(
            reversed.toDeliver.map((e) => e.seq),
            first.toDeliver.map((e) => e.seq),
          );
          assert.equal(reversed.lastDeliveredSeq, first.lastDeliveredSeq);
          assert.equal(reversed.lastCursor, first.lastCursor);
        },
      ),
    );
  });

  void it('buildStreamNotification produces exact protocol envelopes', async () => {
    await fc.assert(
      fc.property(
        validCursorArb,
        fc.boolean(),
        fc.integer({ min: MIN_HEARTBEAT_MS, max: MAX_HEARTBEAT_MS }),
        fc.option(fc.string({ minLength: 1, maxLength: 16 }), {
          nil: undefined,
        }),
        (cursor, truncated, heartbeatMs, subId) => {
          const meta =
            subId !== undefined
              ? { [SUBSCRIPTION_ID_META_KEY]: subId }
              : undefined;

          const active = buildStreamNotification(
            { kind: 'active', cursor, truncated, heartbeatMs },
            meta,
          );
          assert.equal(active.method, 'notifications/events/active');
          assert.equal(active.params['cursor'], cursor);
          assert.equal(active.params['truncated'], truncated);
          assert.equal(active.params['heartbeatMs'], heartbeatMs);
          assert.equal('_meta' in active.params, meta !== undefined);

          const occ = makeOccurrence('ado.work_item.updated', 'DemoProject', 1);
          const evt = buildStreamNotification(
            { kind: 'event', occurrence: occ, cursor },
            meta,
          );
          assert.equal(evt.method, 'notifications/events/event');
          assert.equal(evt.params['eventId'], occ.eventId);
          assert.equal(evt.params['cursor'], cursor);
          assert.equal('_meta' in evt.params, meta !== undefined);

          const hb = buildStreamNotification(
            { kind: 'heartbeat', cursor },
            meta,
          );
          assert.equal(hb.method, 'notifications/events/heartbeat');
          assert.equal(hb.params['cursor'], cursor);
          assert.equal('_meta' in hb.params, meta !== undefined);
        },
      ),
    );
  });
});
