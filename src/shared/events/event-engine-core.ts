import {
  isCanonicalEventName,
  matchesEventFilter,
  validateEventFilterArguments,
} from './catalog.ts';
import type { CanonicalEventName, EventOccurrence } from './catalog.ts';
import { EventsErrorCode, EventsProtocolError } from './errors.ts';
import {
  canonicalizeEventResourceUri,
  parseCursor,
  parseEventResourceUri,
} from './event-uri.ts';
import type { ParsedEventResourceUri } from './event-uri.ts';
import { clampPollIntervalMs } from './polling-core.ts';
import type { BoundedRingBuffer, RingBufferEntry } from './ring-buffer.ts';

export const DEFAULT_NEXT_POLL_MS = 15_000;
export const DEFAULT_MAX_POLL_EVENTS = 50;
export const MAX_POLL_EVENTS = 200;
export const DEFAULT_HEARTBEAT_MS = 30_000;
export const MIN_HEARTBEAT_MS = 5_000;
export const MAX_HEARTBEAT_MS = 60_000;
export const DEFAULT_MAX_SUBSCRIPTIONS_PER_SESSION = 20;
export const DEFAULT_MAX_GLOBAL_WATCHERS = 100;
export const DEFAULT_MAX_ACTIVE_STREAMS_PER_SESSION = 20;
export const DEFAULT_MAX_GLOBAL_STREAMS = 100;
export const SUBSCRIPTION_ID_META_KEY =
  'io.modelcontextprotocol/subscriptionId';

export interface EventEngineConfigInput {
  readonly pollIntervalMs?: number | undefined;
  readonly maxSubscriptionsPerSession?: number | undefined;
  readonly maxGlobalWatchers?: number | undefined;
  readonly maxActiveStreamsPerSession?: number | undefined;
  readonly maxGlobalStreams?: number | undefined;
}

export interface ResolvedEventEngineConfig {
  readonly pollIntervalMs: number;
  readonly maxSubscriptionsPerSession: number;
  readonly maxGlobalWatchers: number;
  readonly maxActiveStreamsPerSession: number;
  readonly maxGlobalStreams: number;
}

export interface RateLimitBackoffState {
  readonly backoffUntilMs: number;
  readonly backoffPollMs: number;
}

export const INITIAL_RATE_LIMIT_BACKOFF_STATE: RateLimitBackoffState = {
  backoffUntilMs: 0,
  backoffPollMs: DEFAULT_NEXT_POLL_MS,
};

export interface ParsedPollEventsRequest {
  readonly name: CanonicalEventName;
  readonly filterArgs: Record<string, unknown>;
  readonly maxEvents: number;
  readonly cursor: string | null;
}

export interface ParsedOpenStreamRequest {
  readonly eventName: CanonicalEventName;
  readonly filterArgs: Record<string, unknown>;
  readonly grantedHeartbeatMs: number;
  readonly cursor: string | null;
  readonly meta?: Record<string, unknown> | undefined;
}

export interface ParsedReadEventResourceRequest {
  readonly parsedUri: ParsedEventResourceUri;
  readonly cursor: string | null;
  readonly maxEvents: number;
}

export interface StreamReplaySource {
  readonly headCursor: string;
  readonly currentSeq: number;
  readonly readSince: BoundedRingBuffer<EventOccurrence>['readSince'];
}

export interface StreamReplayRequest {
  readonly eventName: CanonicalEventName;
  readonly filterArgs: Record<string, unknown>;
  readonly cursor: string | null;
}

export interface StreamReplayPlan {
  readonly initialCursor: string;
  readonly truncated: boolean;
  readonly replayEntries: readonly RingBufferEntry<EventOccurrence>[];
  readonly initialDeliveredSeq: number;
}

export interface ResourceSubscriptionPlanInput {
  readonly closed: boolean;
  readonly sessionId: string;
  readonly uri: string;
  readonly existingSessionKeys?:
    | Readonly<{
        has(key: string): boolean;
        readonly size: number;
      }>
    | undefined;
  readonly activeWatcherCount: number;
  readonly maxSubscriptionsPerSession: number;
  readonly maxGlobalWatchers: number;
}

export type ResourceSubscriptionDecision =
  | {
      readonly action: 'update-existing';
      readonly parsed: ParsedEventResourceUri;
      readonly canonicalKey: string;
    }
  | {
      readonly action: 'create';
      readonly parsed: Extract<
        ParsedEventResourceUri,
        { readonly kind: 'feed' }
      >;
      readonly canonicalKey: string;
      readonly needsWatcher: false;
      readonly watcherKey: string;
    }
  | {
      readonly action: 'create';
      readonly parsed: Exclude<
        ParsedEventResourceUri,
        { readonly kind: 'feed' }
      >;
      readonly canonicalKey: string;
      readonly needsWatcher: true;
      readonly watcherKey: string;
    };

export interface StreamQuotaInput {
  readonly sessionId?: string | undefined;
  readonly currentSessionStreams: number;
  readonly activeGlobalStreams: number;
  readonly maxActiveStreamsPerSession: number;
  readonly maxGlobalStreams: number;
}

export interface DrainedStreamEntries {
  readonly toDeliver: readonly RingBufferEntry<EventOccurrence>[];
  readonly lastDeliveredSeq: number;
  readonly lastCursor: string | undefined;
}

export interface StreamNotificationMessage {
  readonly method:
    | 'notifications/events/active'
    | 'notifications/events/event'
    | 'notifications/events/heartbeat';
  readonly params: Record<string, unknown>;
}

export type StreamNotificationPayload =
  | {
      readonly kind: 'active';
      readonly cursor: string;
      readonly truncated: boolean;
      readonly heartbeatMs: number;
    }
  | {
      readonly kind: 'event';
      readonly occurrence: EventOccurrence;
      readonly cursor: string;
    }
  | {
      readonly kind: 'heartbeat';
      readonly cursor: string;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolvePositiveIntOption(
  value: number | undefined,
  fallback: number,
): number {
  return value !== undefined && Number.isInteger(value) && value >= 1
    ? value
    : fallback;
}

export function buildSessionWatcherKey(
  sessionId: string,
  canonicalKey: string,
): string {
  return `${sessionId}::${canonicalKey}`;
}

export function resolveEventEngineConfig(
  options: EventEngineConfigInput = {},
): ResolvedEventEngineConfig {
  return {
    pollIntervalMs: clampPollIntervalMs(options.pollIntervalMs),
    maxSubscriptionsPerSession: resolvePositiveIntOption(
      options.maxSubscriptionsPerSession,
      DEFAULT_MAX_SUBSCRIPTIONS_PER_SESSION,
    ),
    maxGlobalWatchers: resolvePositiveIntOption(
      options.maxGlobalWatchers,
      DEFAULT_MAX_GLOBAL_WATCHERS,
    ),
    maxActiveStreamsPerSession: resolvePositiveIntOption(
      options.maxActiveStreamsPerSession,
      DEFAULT_MAX_ACTIVE_STREAMS_PER_SESSION,
    ),
    maxGlobalStreams: resolvePositiveIntOption(
      options.maxGlobalStreams,
      DEFAULT_MAX_GLOBAL_STREAMS,
    ),
  };
}

export function recordRateLimitBackoffState(
  retryAfterMs: number,
  nowMs: number,
): RateLimitBackoffState {
  const normalizedRetryAfterMs = Number.isFinite(retryAfterMs)
    ? retryAfterMs
    : DEFAULT_NEXT_POLL_MS;
  const backoffPollMs = Math.max(DEFAULT_NEXT_POLL_MS, normalizedRetryAfterMs);
  return {
    backoffPollMs,
    backoffUntilMs: nowMs + backoffPollMs,
  };
}

export function computeNextPollMs(
  backoff: RateLimitBackoffState,
  nowMs: number,
): number {
  if (
    nowMs < backoff.backoffUntilMs &&
    Number.isFinite(backoff.backoffPollMs)
  ) {
    return Math.max(DEFAULT_NEXT_POLL_MS, backoff.backoffPollMs);
  }
  return DEFAULT_NEXT_POLL_MS;
}

export function parsePollEventsRequest(
  rawParams: unknown,
): ParsedPollEventsRequest {
  if (!isPlainObject(rawParams)) {
    throw new EventsProtocolError(
      EventsErrorCode.InvalidParams,
      'events/poll params must be a JSON object',
    );
  }

  const name = rawParams['name'];
  if (typeof name !== 'string' || name.length === 0) {
    throw new EventsProtocolError(
      EventsErrorCode.InvalidParams,
      'events/poll requires a non-empty string "name"',
    );
  }

  if (!isCanonicalEventName(name)) {
    throw new EventsProtocolError(
      EventsErrorCode.NotFound,
      `Unknown event type "${name}"`,
      { name },
    );
  }

  const filterArgs = validateEventFilterArguments(name, rawParams['arguments']);

  let maxEvents = DEFAULT_MAX_POLL_EVENTS;
  if (rawParams['maxEvents'] !== undefined) {
    if (
      typeof rawParams['maxEvents'] !== 'number' ||
      !Number.isInteger(rawParams['maxEvents']) ||
      rawParams['maxEvents'] < 1
    ) {
      throw new EventsProtocolError(
        EventsErrorCode.InvalidParams,
        'maxEvents must be a positive integer',
        { maxEvents: rawParams['maxEvents'] },
      );
    }
    maxEvents = Math.min(rawParams['maxEvents'], MAX_POLL_EVENTS);
  }

  const rawCursor = rawParams['cursor'];
  let cursor: string | null;
  if (rawCursor === null || rawCursor === undefined) {
    cursor = null;
  } else if (typeof rawCursor === 'string') {
    if (!parseCursor(rawCursor)) {
      throw new EventsProtocolError(
        EventsErrorCode.InvalidParams,
        `Invalid cursor "${rawCursor}": expected v1:<8-hex-epoch>:<seq>`,
        { cursor: rawCursor },
      );
    }
    cursor = rawCursor;
  } else {
    throw new EventsProtocolError(
      EventsErrorCode.InvalidParams,
      'cursor must be a string or null',
    );
  }

  return {
    name,
    filterArgs,
    maxEvents,
    cursor,
  };
}

export function parseOpenStreamRequest(
  rawParams: unknown,
  subscriptionId?: string | number,
): ParsedOpenStreamRequest {
  if (!isPlainObject(rawParams)) {
    throw new EventsProtocolError(
      EventsErrorCode.InvalidParams,
      'events/stream params must be a JSON object',
    );
  }

  const name = rawParams['name'];
  if (typeof name !== 'string' || name.length === 0) {
    throw new EventsProtocolError(
      EventsErrorCode.InvalidParams,
      'events/stream requires a non-empty string "name"',
    );
  }

  if (!isCanonicalEventName(name)) {
    throw new EventsProtocolError(
      EventsErrorCode.NotFound,
      `Unknown event type "${name}"`,
      { name },
    );
  }

  const filterArgs = validateEventFilterArguments(name, rawParams['arguments']);

  let grantedHeartbeatMs = DEFAULT_HEARTBEAT_MS;
  if (rawParams['heartbeatMs'] !== undefined) {
    if (
      typeof rawParams['heartbeatMs'] !== 'number' ||
      !Number.isFinite(rawParams['heartbeatMs']) ||
      rawParams['heartbeatMs'] <= 0
    ) {
      throw new EventsProtocolError(
        EventsErrorCode.InvalidParams,
        'heartbeatMs must be a positive number',
        { heartbeatMs: rawParams['heartbeatMs'] },
      );
    }
    grantedHeartbeatMs = Math.min(
      MAX_HEARTBEAT_MS,
      Math.max(MIN_HEARTBEAT_MS, Math.trunc(rawParams['heartbeatMs'])),
    );
  }

  const rawCursor = rawParams['cursor'];
  let cursor: string | null = null;
  if (rawCursor !== null && rawCursor !== undefined) {
    if (typeof rawCursor !== 'string' || !parseCursor(rawCursor)) {
      throw new EventsProtocolError(
        EventsErrorCode.InvalidParams,
        `Invalid cursor "${String(rawCursor)}": expected v1:<8-hex-epoch>:<seq>`,
        { cursor: rawCursor },
      );
    }
    cursor = rawCursor;
  }

  const meta =
    subscriptionId !== undefined
      ? { [SUBSCRIPTION_ID_META_KEY]: subscriptionId }
      : undefined;

  return {
    eventName: name,
    filterArgs,
    grantedHeartbeatMs,
    cursor,
    meta,
  };
}

export function parseReadEventResourceRequest(
  uri: string,
  options: {
    readonly cursor?: string | null | undefined;
    readonly maxEvents?: number | undefined;
  } = {},
): ParsedReadEventResourceRequest {
  const parsedUri = parseEventResourceUri(uri);
  if (!parsedUri) {
    throw new EventsProtocolError(
      EventsErrorCode.NotFound,
      `Unknown event resource URI "${uri}"`,
      { uri },
    );
  }

  const maxEvents =
    options.maxEvents !== undefined &&
    Number.isInteger(options.maxEvents) &&
    options.maxEvents > 0
      ? Math.min(options.maxEvents, MAX_POLL_EVENTS)
      : MAX_POLL_EVENTS;

  return {
    parsedUri,
    cursor: options.cursor ?? null,
    maxEvents,
  };
}

export function planResourceSubscription(
  input: ResourceSubscriptionPlanInput,
): ResourceSubscriptionDecision {
  if (input.closed) {
    throw new EventsProtocolError(
      EventsErrorCode.Internal,
      'EventEngine is closed',
    );
  }

  const parsed = parseEventResourceUri(input.uri);
  if (!parsed) {
    throw new EventsProtocolError(
      EventsErrorCode.InvalidParams,
      `Unsupported event resource URI "${input.uri}"`,
      { uri: input.uri },
    );
  }

  const canonicalKey = canonicalizeEventResourceUri(parsed);
  if (input.existingSessionKeys?.has(canonicalKey)) {
    return {
      action: 'update-existing',
      parsed,
      canonicalKey,
    };
  }

  const currentSessionSubCount = input.existingSessionKeys?.size ?? 0;
  if (currentSessionSubCount >= input.maxSubscriptionsPerSession) {
    throw new EventsProtocolError(
      EventsErrorCode.ResourceExhausted,
      `Subscription quota exceeded: session may subscribe to at most ${input.maxSubscriptionsPerSession} event resources`,
      {
        limit: input.maxSubscriptionsPerSession,
        current: currentSessionSubCount,
      },
    );
  }

  const watcherKey = buildSessionWatcherKey(input.sessionId, canonicalKey);

  if (parsed.kind === 'feed') {
    return {
      action: 'create',
      parsed,
      canonicalKey,
      needsWatcher: false,
      watcherKey,
    };
  }

  if (input.activeWatcherCount >= input.maxGlobalWatchers) {
    throw new EventsProtocolError(
      EventsErrorCode.ResourceExhausted,
      `Global watcher limit exceeded: server supports at most ${input.maxGlobalWatchers} active polling watchers`,
      {
        limit: input.maxGlobalWatchers,
        current: input.activeWatcherCount,
      },
    );
  }

  return {
    action: 'create',
    parsed,
    canonicalKey,
    needsWatcher: true,
    watcherKey,
  };
}

export function assertStreamQuota(input: StreamQuotaInput): void {
  if (
    input.sessionId !== undefined &&
    input.currentSessionStreams >= input.maxActiveStreamsPerSession
  ) {
    throw new EventsProtocolError(
      EventsErrorCode.ResourceExhausted,
      `Stream quota exceeded: session may open at most ${input.maxActiveStreamsPerSession} concurrent event streams`,
      {
        limit: input.maxActiveStreamsPerSession,
        current: input.currentSessionStreams,
      },
    );
  }

  if (input.activeGlobalStreams >= input.maxGlobalStreams) {
    throw new EventsProtocolError(
      EventsErrorCode.ResourceExhausted,
      `Global stream limit exceeded: server supports at most ${input.maxGlobalStreams} concurrent event streams`,
      {
        limit: input.maxGlobalStreams,
        current: input.activeGlobalStreams,
      },
    );
  }
}

export function planStreamReplay(
  ringBuffer: StreamReplaySource,
  request: StreamReplayRequest,
): StreamReplayPlan {
  if (request.cursor === null) {
    return {
      initialCursor: ringBuffer.headCursor,
      truncated: false,
      replayEntries: [],
      initialDeliveredSeq: ringBuffer.currentSeq,
    };
  }

  const allReplayEntries: RingBufferEntry<EventOccurrence>[] = [];
  let pageCursor = request.cursor;
  let initialCursor = ringBuffer.headCursor;
  let truncated = false;
  let firstPage = true;

  for (;;) {
    const read = ringBuffer.readSince(
      pageCursor,
      MAX_POLL_EVENTS,
      (occurrence) =>
        occurrence.name === request.eventName &&
        matchesEventFilter(occurrence, request.filterArgs),
    );
    if (firstPage) {
      truncated = read.truncated;
      firstPage = false;
    }
    for (const item of read.items) {
      allReplayEntries.push(item);
    }
    initialCursor = read.cursor;
    if (!read.hasMore || read.cursor === pageCursor) {
      break;
    }
    pageCursor = read.cursor;
  }

  // Emit the pre-replay starting cursor in notifications/events/active when replaying events
  // so cursors advance monotonically across replay and a client disconnecting mid-replay never loses events.
  if (allReplayEntries.length > 0) {
    const epochPrefix = ringBuffer.headCursor.replace(/:\d+$/, '');
    initialCursor = truncated ? `${epochPrefix}:0` : request.cursor;
  }

  return {
    initialCursor,
    truncated,
    replayEntries: allReplayEntries,
    initialDeliveredSeq: 0,
  };
}

export function drainOrderedStreamEntries(
  entries: readonly RingBufferEntry<EventOccurrence>[],
  lastDeliveredSeq: number,
): DrainedStreamEntries {
  if (entries.length === 0) {
    return {
      toDeliver: [],
      lastDeliveredSeq,
      lastCursor: undefined,
    };
  }

  const sorted = [...entries].sort((a, b) => a.seq - b.seq);
  const toDeliver: RingBufferEntry<EventOccurrence>[] = [];
  let highestSeq = lastDeliveredSeq;
  let lastCursor: string | undefined;

  for (const entry of sorted) {
    if (entry.seq <= highestSeq) {
      continue;
    }
    highestSeq = entry.seq;
    lastCursor = entry.cursor;
    toDeliver.push(entry);
  }

  return {
    toDeliver,
    lastDeliveredSeq: highestSeq,
    lastCursor,
  };
}

export function buildStreamNotification(
  payload: StreamNotificationPayload,
  meta?: Record<string, unknown>,
): StreamNotificationMessage {
  const metaField = meta ? { _meta: meta } : {};
  switch (payload.kind) {
    case 'active':
      return {
        method: 'notifications/events/active',
        params: {
          cursor: payload.cursor,
          truncated: payload.truncated,
          heartbeatMs: payload.heartbeatMs,
          ...metaField,
        },
      };
    case 'event':
      return {
        method: 'notifications/events/event',
        params: {
          ...payload.occurrence,
          cursor: payload.cursor,
          ...metaField,
        },
      };
    case 'heartbeat':
      return {
        method: 'notifications/events/heartbeat',
        params: {
          cursor: payload.cursor,
          ...metaField,
        },
      };
  }
}
