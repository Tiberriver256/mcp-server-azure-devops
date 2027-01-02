import type { ToolContext } from '../session/azure-devops-session.ts';
import {
  listCanonicalEventDescriptors,
  matchesEventFilter,
  sanitizeEventOccurrence,
} from './catalog.ts';
import type {
  CanonicalEventName,
  EventDescriptor,
  EventOccurrence,
} from './catalog.ts';
import { EventsErrorCode, EventsProtocolError } from './errors.ts';
import {
  INITIAL_RATE_LIMIT_BACKOFF_STATE,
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
import type {
  RateLimitBackoffState,
  ResolvedEventEngineConfig,
  StreamNotificationMessage,
} from './event-engine-core.ts';
import {
  canonicalizeEventResourceUri,
  matchesEventResourceUri,
  parseEventResourceUri,
} from './event-uri.ts';
import type { ParsedEventResourceUri } from './event-uri.ts';
import { ResourcePollingWatcher } from './polling-watcher.ts';
import {
  BoundedRingBuffer,
  DEFAULT_RING_BUFFER_MAX_AGE_MS,
} from './ring-buffer.ts';
import type { RingBufferEntry } from './ring-buffer.ts';
import { normalizeAdoWebhookPayload } from './webhook-normalizer.ts';

export {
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
} from './event-engine-core.ts';
export type { StreamNotificationMessage } from './event-engine-core.ts';

export interface EventEngineOptions {
  readonly bufferSize?: number;
  readonly maxAgeMs?: number;
  readonly pollIntervalMs?: number;
  readonly maxSubscriptionsPerSession?: number;
  readonly maxGlobalWatchers?: number;
  readonly maxActiveStreamsPerSession?: number;
  readonly maxGlobalStreams?: number;
  readonly epoch?: string;
  readonly now?: () => number;
  readonly scheduleTimeout?: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  readonly clearScheduledTimeout?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface ListEventsResult {
  readonly resultType: 'complete';
  readonly events: readonly EventDescriptor[];
}

export interface PollEventsResult {
  readonly resultType: 'complete';
  readonly events: readonly EventOccurrence[];
  readonly cursor: string;
  readonly truncated: boolean;
  readonly hasMore: boolean;
  readonly nextPollMs: number;
}

export interface EventResourceFeed {
  readonly cursor: string;
  readonly truncated: boolean;
  readonly events: readonly EventOccurrence[];
}

export type WebhookIngestResult =
  | { readonly kind: 'event'; readonly entry: RingBufferEntry<EventOccurrence> }
  | { readonly kind: 'test'; readonly eventType?: string | undefined }
  | {
      readonly kind: 'ignored';
      readonly reason: string;
      readonly eventType?: string | undefined;
    };

export type StreamNotificationSender = (
  notification: StreamNotificationMessage,
) => void | Promise<void>;

export type ResourceUpdateNotifier = (uri: string) => void | Promise<void>;

export interface EventEngineStats {
  readonly bufferSize: number;
  readonly bufferCapacity: number;
  readonly activeWatchers: number;
  readonly activeStreams: number;
  readonly activeSubscriptions: number;
}

interface ResourceSubscriptionRecord {
  readonly sessionId: string;
  readonly uri: string;
  readonly canonicalKey: string;
  readonly parsed: ParsedEventResourceUri;
  onNotify: ResourceUpdateNotifier;
}

interface ActiveStreamRecord {
  readonly sessionId?: string | undefined;
  readonly eventName: CanonicalEventName;
  readonly filterArgs: Record<string, unknown>;
  readonly sendNotification: StreamNotificationSender;
  readonly meta?: Record<string, unknown> | undefined;
  lastCursor: string;
  lastDeliveredSeq: number;
  replaying: boolean;
  readonly pendingQueue: RingBufferEntry<EventOccurrence>[];
  close: () => void;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (
    typeof timer === 'object' &&
    timer !== null &&
    'unref' in timer &&
    typeof timer.unref === 'function'
  ) {
    timer.unref();
  }
}

/**
 * Core in-memory MCP Events Engine backing:
 * 1. SEP-3415 `events/list`, `events/poll`, `events/stream`
 * 2. MCP 2025-11-25 `resources/subscribe`, `resources/unsubscribe`, `resources/read`
 * 3. Azure DevOps Service Hook ingestion (`ingestWebhook`) & Bounded Polling Watchers
 * 4. Opt-in `events` read-only toolset (`list_event_types`, `poll_events`)
 */
export class EventEngine {
  private readonly ringBuffer: BoundedRingBuffer<EventOccurrence>;
  private readonly config: ResolvedEventEngineConfig;
  private readonly now: () => number;
  private readonly scheduleTimeout: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearScheduledTimeout: (
    id: ReturnType<typeof setTimeout>,
  ) => void;

  // sessionId -> Map<canonicalKey, ResourceSubscriptionRecord>
  private readonly sessionSubscriptions = new Map<
    string,
    Map<string, ResourceSubscriptionRecord>
  >();
  // `${sessionId}::${canonicalKey}` -> ResourcePollingWatcher (strictly isolated per session)
  private readonly watchers = new Map<string, ResourcePollingWatcher>();
  private readonly activeStreams = new Set<ActiveStreamRecord>();
  // sessionId -> Set<ActiveStreamRecord>
  private readonly sessionStreams = new Map<string, Set<ActiveStreamRecord>>();
  private rateLimitBackoff: RateLimitBackoffState =
    INITIAL_RATE_LIMIT_BACKOFF_STATE;
  private closed = false;

  constructor(options: EventEngineOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.ringBuffer = new BoundedRingBuffer<EventOccurrence>({
      maxEntries: options.bufferSize,
      maxAgeMs: options.maxAgeMs ?? DEFAULT_RING_BUFFER_MAX_AGE_MS,
      epoch: options.epoch,
      now: this.now,
    });
    this.config = resolveEventEngineConfig(options);
    this.scheduleTimeout =
      options.scheduleTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearScheduledTimeout =
      options.clearScheduledTimeout ?? ((id) => clearTimeout(id));
  }

  get headCursor(): string {
    return this.ringBuffer.headCursor;
  }

  get configuredPollIntervalMs(): number {
    return this.config.pollIntervalMs;
  }

  get bufferCapacity(): number {
    return this.ringBuffer.capacity;
  }

  getStats(): EventEngineStats {
    let activeSubscriptions = 0;
    for (const subs of this.sessionSubscriptions.values()) {
      activeSubscriptions += subs.size;
    }
    return {
      bufferSize: this.ringBuffer.size,
      bufferCapacity: this.ringBuffer.capacity,
      activeWatchers: this.watchers.size,
      activeStreams: this.activeStreams.size,
      activeSubscriptions,
    };
  }

  /**
   * SEP-3415 `events/list` — return all 5 canonical Azure DevOps event descriptors.
   */
  listEvents(): ListEventsResult {
    return {
      resultType: 'complete',
      events: listCanonicalEventDescriptors(),
    };
  }

  /**
   * SEP-3415 `events/poll` — cursor bootstrap (`cursor: null`) and incremental polling.
   */
  pollEvents(rawParams: unknown): PollEventsResult {
    const request = parsePollEventsRequest(rawParams);
    const read = this.ringBuffer.readSince(
      request.cursor,
      request.maxEvents,
      (occurrence) =>
        occurrence.name === request.name &&
        matchesEventFilter(occurrence, request.filterArgs),
    );

    return {
      resultType: 'complete',
      events: read.items.map((entry) => entry.item),
      cursor: read.cursor,
      truncated: read.truncated,
      hasMore: read.hasMore,
      nextPollMs: computeNextPollMs(this.rateLimitBackoff, this.now()),
    };
  }

  /**
   * Append a normalized occurrence to the ring buffer and fan out to matching
   * live `events/stream` listeners and `resources/subscribe` URIs.
   */
  publish(occurrence: EventOccurrence): RingBufferEntry<EventOccurrence> {
    const sanitized = sanitizeEventOccurrence(occurrence);
    const entry = this.ringBuffer.push(sanitized);

    for (const stream of this.activeStreams) {
      if (
        stream.eventName === sanitized.name &&
        matchesEventFilter(sanitized, stream.filterArgs)
      ) {
        if (stream.replaying) {
          stream.pendingQueue.push(entry);
        } else if (entry.seq > stream.lastDeliveredSeq) {
          stream.lastDeliveredSeq = entry.seq;
          stream.lastCursor = entry.cursor;
          this.safeNotifyStream(
            stream,
            buildStreamNotification(
              { kind: 'event', occurrence: sanitized, cursor: entry.cursor },
              stream.meta,
            ),
          );
        }
      }
    }

    for (const subs of this.sessionSubscriptions.values()) {
      for (const record of subs.values()) {
        if (matchesEventResourceUri(record.parsed, sanitized)) {
          this.safeNotifyResource(record);
        }
      }
    }

    return entry;
  }

  /**
   * Normalize and ingest an Azure DevOps Service Hook payload.
   * ADO Test events return `{ kind: 'test' }` without writing to the ring buffer.
   */
  ingestWebhook(payload: unknown): WebhookIngestResult {
    const normalized = normalizeAdoWebhookPayload(
      payload,
      new Date(this.now()).toISOString(),
    );
    if (normalized.kind === 'test' || normalized.kind === 'ignored') {
      return normalized;
    }
    const entry = this.publish(normalized.occurrence);
    return { kind: 'event', entry };
  }

  /**
   * Subscribe an MCP session to an `ado://{org}/{project}/events/...` resource URI.
   */
  async subscribeResource(
    sessionId: string,
    uri: string,
    ctx: ToolContext,
    onNotify: ResourceUpdateNotifier,
  ): Promise<void> {
    const existingSessionSubs = this.sessionSubscriptions.get(sessionId);
    const decision = planResourceSubscription({
      closed: this.closed,
      sessionId,
      uri,
      existingSessionKeys: existingSessionSubs,
      activeWatcherCount: this.watchers.size,
      maxSubscriptionsPerSession: this.config.maxSubscriptionsPerSession,
      maxGlobalWatchers: this.config.maxGlobalWatchers,
    });

    if (decision.action === 'update-existing') {
      const existingSub = existingSessionSubs?.get(decision.canonicalKey);
      if (existingSub) {
        existingSub.onNotify = onNotify;
      }
      return;
    }

    let sessionSubs = existingSessionSubs;
    if (!sessionSubs) {
      sessionSubs = new Map<string, ResourceSubscriptionRecord>();
      this.sessionSubscriptions.set(sessionId, sessionSubs);
    }

    sessionSubs.set(decision.canonicalKey, {
      sessionId,
      uri,
      canonicalKey: decision.canonicalKey,
      parsed: decision.parsed,
      onNotify,
    });

    if (decision.needsWatcher) {
      const watcher = new ResourcePollingWatcher({
        parsedUri: decision.parsed,
        ctx,
        pollIntervalMs: this.config.pollIntervalMs,
        onEvent: (occurrence) => {
          this.publish(occurrence);
        },
        onRateLimit: (retryAfterMs) => {
          this.rateLimitBackoff = recordRateLimitBackoffState(
            retryAfterMs,
            this.now(),
          );
        },
        now: this.now,
        scheduleTimeout: this.scheduleTimeout,
        clearScheduledTimeout: this.clearScheduledTimeout,
      });
      this.watchers.set(decision.watcherKey, watcher);
      await watcher.start();
    }
  }

  /**
   * Unsubscribe a session from an event resource URI, freeing its quota slot
   * and immediately stopping that session's polling watcher.
   */
  unsubscribeResource(sessionId: string, uri: string): boolean {
    const parsed = parseEventResourceUri(uri);
    if (!parsed) {
      return false;
    }
    const canonicalKey = canonicalizeEventResourceUri(parsed);
    const sessionSubs = this.sessionSubscriptions.get(sessionId);
    if (!sessionSubs || !sessionSubs.delete(canonicalKey)) {
      return false;
    }
    if (sessionSubs.size === 0) {
      this.sessionSubscriptions.delete(sessionId);
    }

    this.releaseWatcher(buildSessionWatcherKey(sessionId, canonicalKey));
    return true;
  }

  /**
   * Tear down all resource subscriptions, per-session polling watchers, and
   * active `events/stream` listeners owned by `sessionId`.
   */
  cleanupSession(sessionId: string): void {
    const sessionSubs = this.sessionSubscriptions.get(sessionId);
    if (sessionSubs) {
      const keys = Array.from(sessionSubs.keys());
      this.sessionSubscriptions.delete(sessionId);
      for (const key of keys) {
        this.releaseWatcher(buildSessionWatcherKey(sessionId, key));
      }
    }

    const streams = this.sessionStreams.get(sessionId);
    if (streams) {
      for (const stream of Array.from(streams)) {
        stream.close();
      }
      this.sessionStreams.delete(sessionId);
    }
  }

  /**
   * Read the retained event feed for an `ado://{org}/{project}/events/...` URI.
   * Returns raw structured JSON `{ cursor, truncated, events }` (un-spotlighted).
   */
  readEventResource(
    uri: string,
    options: {
      readonly cursor?: string | null;
      readonly maxEvents?: number;
    } = {},
  ): EventResourceFeed {
    const request = parseReadEventResourceRequest(uri, options);
    const predicate = (occurrence: EventOccurrence) =>
      matchesEventResourceUri(request.parsedUri, occurrence);

    const read =
      request.cursor !== null
        ? this.ringBuffer.readSince(
            request.cursor,
            request.maxEvents,
            predicate,
          )
        : this.ringBuffer.snapshot(request.maxEvents, predicate);

    return {
      cursor: read.cursor,
      truncated: read.truncated,
      events: read.items.map((entry) => entry.item),
    };
  }

  /**
   * SEP-3415 `events/stream` — long-lived push stream.
   */
  async openStream(
    rawParams: unknown,
    sendNotification: StreamNotificationSender,
    signal: AbortSignal,
    subscriptionId?: string | number,
    sessionId?: string,
  ): Promise<void> {
    const request = parseOpenStreamRequest(rawParams, subscriptionId);
    const replayPlan = planStreamReplay(this.ringBuffer, request);

    if (signal.aborted || this.closed) {
      return;
    }

    assertStreamQuota({
      sessionId,
      currentSessionStreams:
        sessionId !== undefined
          ? (this.sessionStreams.get(sessionId)?.size ?? 0)
          : 0,
      activeGlobalStreams: this.activeStreams.size,
      maxActiveStreamsPerSession: this.config.maxActiveStreamsPerSession,
      maxGlobalStreams: this.config.maxGlobalStreams,
    });

    await new Promise<void>((resolve, reject) => {
      let cleanedUp = false;
      let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;

      const scheduleHeartbeat = (): void => {
        if (cleanedUp) {
          return;
        }
        const id = this.scheduleTimeout(() => {
          heartbeatTimer = null;
          if (cleanedUp) {
            return;
          }
          record.lastCursor = this.ringBuffer.headCursor;
          this.safeNotifyStream(
            record,
            buildStreamNotification(
              { kind: 'heartbeat', cursor: record.lastCursor },
              request.meta,
            ),
          );
          scheduleHeartbeat();
        }, request.grantedHeartbeatMs);
        unrefTimer(id);
        heartbeatTimer = id;
      };

      const cleanup = (error?: unknown): void => {
        if (cleanedUp) {
          return;
        }
        cleanedUp = true;
        if (heartbeatTimer !== null) {
          this.clearScheduledTimeout(heartbeatTimer);
          heartbeatTimer = null;
        }
        signal.removeEventListener('abort', onAbort);
        this.activeStreams.delete(record);
        if (sessionId !== undefined) {
          const streamsForSession = this.sessionStreams.get(sessionId);
          if (streamsForSession) {
            streamsForSession.delete(record);
            if (streamsForSession.size === 0) {
              this.sessionStreams.delete(sessionId);
            }
          }
        }
        record.pendingQueue.length = 0;
        if (error !== undefined) {
          reject(error instanceof Error ? error : new Error(String(error)));
        } else {
          resolve();
        }
      };

      const onAbort = (): void => {
        cleanup();
      };

      const record: ActiveStreamRecord = {
        sessionId,
        eventName: request.eventName,
        filterArgs: request.filterArgs,
        sendNotification,
        meta: request.meta,
        lastCursor: replayPlan.initialCursor,
        lastDeliveredSeq: replayPlan.initialDeliveredSeq,
        replaying: true,
        pendingQueue: [],
        close: () => {
          cleanup();
        },
      };

      // Register listener BEFORE awaiting active/replay notifications so live
      // events published during replay are queued and flushed with zero drops.
      this.activeStreams.add(record);
      if (sessionId !== undefined) {
        let streamsForSession = this.sessionStreams.get(sessionId);
        if (!streamsForSession) {
          streamsForSession = new Set<ActiveStreamRecord>();
          this.sessionStreams.set(sessionId, streamsForSession);
        }
        streamsForSession.add(record);
      }
      signal.addEventListener('abort', onAbort, { once: true });

      const deliverBatch = async (
        entries: readonly RingBufferEntry<EventOccurrence>[],
      ): Promise<boolean> => {
        const { toDeliver } = drainOrderedStreamEntries(
          entries,
          record.lastDeliveredSeq,
        );
        for (const entry of toDeliver) {
          if (cleanedUp || signal.aborted || this.closed) {
            cleanup();
            return false;
          }
          record.lastDeliveredSeq = entry.seq;
          record.lastCursor = entry.cursor;
          await sendNotification(
            buildStreamNotification(
              { kind: 'event', occurrence: entry.item, cursor: entry.cursor },
              request.meta,
            ),
          );
        }
        return true;
      };

      const runStartup = async (): Promise<void> => {
        try {
          await sendNotification(
            buildStreamNotification(
              {
                kind: 'active',
                cursor: replayPlan.initialCursor,
                truncated: replayPlan.truncated,
                heartbeatMs: request.grantedHeartbeatMs,
              },
              request.meta,
            ),
          );

          if (cleanedUp || signal.aborted || this.closed) {
            cleanup();
            return;
          }

          if (!(await deliverBatch(replayPlan.replayEntries))) {
            return;
          }

          while (record.pendingQueue.length > 0) {
            const batch = record.pendingQueue.splice(0);
            if (!(await deliverBatch(batch))) {
              return;
            }
          }

          if (cleanedUp || signal.aborted || this.closed) {
            cleanup();
            return;
          }

          record.replaying = false;
          scheduleHeartbeat();
        } catch (err) {
          cleanup(err);
        }
      };

      void runStartup();
    });
  }

  /**
   * Create the canonical SEP-3415 `-32026` Unsupported error for deferred
   * outbound webhook delivery methods (`events/subscribe`, `events/unsubscribe`).
   */
  createUnsupportedError(
    method: 'events/subscribe' | 'events/unsubscribe',
  ): EventsProtocolError {
    return new EventsProtocolError(
      EventsErrorCode.Unsupported,
      `${method} is not supported: outbound webhook delivery is disabled`,
      { feature: 'deliveryMode', value: 'webhook' },
    );
  }

  /**
   * Gracefully shut down all polling watchers, heartbeat timers, and active streams.
   */
  close(): void {
    this.closed = true;

    for (const watcher of this.watchers.values()) {
      watcher.stop();
    }
    this.watchers.clear();
    this.sessionSubscriptions.clear();

    for (const stream of Array.from(this.activeStreams)) {
      stream.close();
    }
    this.activeStreams.clear();
    this.sessionStreams.clear();
  }

  private releaseWatcher(watcherKey: string): void {
    const watcher = this.watchers.get(watcherKey);
    if (!watcher) {
      return;
    }
    watcher.stop();
    this.watchers.delete(watcherKey);
  }

  private safeNotifyStream(
    stream: ActiveStreamRecord,
    notification: StreamNotificationMessage,
  ): void {
    try {
      const maybePromise = stream.sendNotification(notification);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        void maybePromise.catch(() => {
          stream.close();
        });
      }
    } catch {
      stream.close();
    }
  }

  private safeNotifyResource(record: ResourceSubscriptionRecord): void {
    try {
      const maybePromise = record.onNotify(record.uri);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        void maybePromise.catch(() => {
          // Swallow individual transport errors so fanout continues for other subscribers
        });
      }
    } catch {
      // Swallow synchronous callback errors
    }
  }
}
