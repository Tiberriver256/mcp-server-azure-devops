import { AzureDevOpsRateLimitError } from '../errors/index.ts';
import { createContextApiVersionNegotiator } from '../http/api-version-client.ts';
import { logDebug } from '../logging.ts';
import type { ToolContext } from '../session/azure-devops-session.ts';
import type { EventOccurrence } from './catalog.ts';
import {
  DEFAULT_POLL_INTERVAL_MS,
  MIN_POLL_INTERVAL_MS,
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
  PollingState,
  SubresourceFetchOutcome,
  WatchableEventResourceUri,
} from './polling-core.ts';

export { DEFAULT_POLL_INTERVAL_MS, MIN_POLL_INTERVAL_MS, clampPollIntervalMs };
export type { WatchableEventResourceUri };

const pollingApiVersionNegotiator = createContextApiVersionNegotiator({
  propagateRateLimitError: true,
  catalogOptions: {
    allowEmpty: false,
    includeUnkeyedEntries: true,
  },
  lookupOptions: {
    fallbackToFirstVersioned: true,
  },
});

/**
 * Clear the cached `OPTIONS /_apis/{area}` api-version catalog used by polling watchers.
 */
export function clearPollingApiVersionCache(): void {
  pollingApiVersionNegotiator.clear();
}

export interface PollingWatcherOptions {
  readonly parsedUri: WatchableEventResourceUri;
  readonly ctx: ToolContext;
  readonly pollIntervalMs: number;
  readonly onEvent: (occurrence: EventOccurrence) => void;
  readonly onRateLimit?: (retryAfterMs: number) => void;
  readonly now?: () => number;
  readonly scheduleTimeout?: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  readonly clearScheduledTimeout?: (id: ReturnType<typeof setTimeout>) => void;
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
 * Bounded single-resource polling watcher for an actively subscribed
 * PR, Pipeline Run, or Work Item `ado://.../events/...` URI.
 *
 * - Captures an immediate baseline snapshot on `start()`.
 * - Uses non-overlapping `setTimeout` scheduling with `.unref()`.
 * - Backs off automatically on `AzureDevOpsRateLimitError` (HTTP 429).
 * - Tears down immediately on `stop()` so 0-listener resources never poll.
 */
export class ResourcePollingWatcher {
  private readonly parsedUri: WatchableEventResourceUri;
  private readonly ctx: ToolContext;
  private readonly baseIntervalMs: number;
  private readonly onEvent: (occurrence: EventOccurrence) => void;
  private readonly onRateLimit?: (retryAfterMs: number) => void;
  private readonly now: () => number;
  private readonly scheduleTimeout: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearScheduledTimeout: (
    id: ReturnType<typeof setTimeout>,
  ) => void;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private state: PollingState = createInitialPollingState();
  private readonly abortController = new AbortController();
  private stopped = false;
  private inFlight = false;

  constructor(options: PollingWatcherOptions) {
    this.parsedUri = options.parsedUri;
    this.ctx = options.ctx;
    this.baseIntervalMs = clampPollIntervalMs(options.pollIntervalMs);
    this.onEvent = options.onEvent;
    this.onRateLimit = options.onRateLimit;
    this.now = options.now ?? (() => Date.now());
    this.scheduleTimeout =
      options.scheduleTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearScheduledTimeout =
      options.clearScheduledTimeout ?? ((id) => clearTimeout(id));
  }

  /**
   * Capture initial baseline snapshot and schedule periodic polling.
   */
  async start(): Promise<void> {
    if (this.stopped) {
      return;
    }
    const nextDelay = await this.pollOnce(true);
    if (!this.stopped) {
      this.scheduleNext(nextDelay);
    }
  }

  /**
   * Immediately cancel timers, abort in-flight HTTP requests, and prevent any further callbacks or polls.
   */
  stop(): void {
    this.stopped = true;
    this.abortController.abort();
    if (this.timer !== null) {
      this.clearScheduledTimeout(this.timer);
      this.timer = null;
    }
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) {
      return;
    }
    if (this.timer !== null) {
      this.clearScheduledTimeout(this.timer);
    }
    const safeDelay = clampScheduledDelayMs(delayMs, this.baseIntervalMs);
    const id = this.scheduleTimeout(() => {
      this.timer = null;
      void this.tick();
    }, safeDelay);
    unrefTimer(id);
    this.timer = id;
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.inFlight) {
      return;
    }
    const nextDelay = await this.pollOnce(false);
    if (!this.stopped) {
      this.scheduleNext(nextDelay);
    }
  }

  private async pollOnce(isBaseline: boolean): Promise<number> {
    if (this.stopped) {
      return this.baseIntervalMs;
    }
    this.inFlight = true;
    try {
      const baseUrls = this.ctx.resolveBaseUrls({
        organizationId: this.parsedUri.organization,
        projectId: this.parsedUri.project,
      });
      const primaryPlan = planPrimaryPollRequest(
        this.parsedUri,
        baseUrls.coreBaseUrl,
      );
      const apiVersion = await pollingApiVersionNegotiator.negotiate({
        ctx: this.ctx,
        baseUrl: baseUrls.coreBaseUrl,
        area: primaryPlan.target.area,
        locationId: primaryPlan.target.locationId,
        resourceName: primaryPlan.target.resourceName,
        fallbackApiVersion: this.ctx.config.apiVersion,
        signal: this.abortController.signal,
        context: `negotiate ${primaryPlan.target.area} api-version`,
      });
      if (this.stopped) {
        return this.baseIntervalMs;
      }

      const primaryResponse = await this.ctx.requestAzureDevOps<unknown>({
        method: 'GET',
        url: primaryPlan.url,
        query: { 'api-version': apiVersion },
        signal: this.abortController.signal,
        context: primaryPlan.context,
      });
      if (this.stopped) {
        return this.baseIntervalMs;
      }

      const subresourcePlan = planSubresourcePollRequests(
        this.parsedUri,
        baseUrls.coreBaseUrl,
        primaryResponse.data,
      );
      const subresources: {
        threads?: SubresourceFetchOutcome;
        statuses?: SubresourceFetchOutcome;
        timeline?: SubresourceFetchOutcome;
      } = {};

      if (this.parsedUri.kind === 'pull-request') {
        const prId = this.parsedUri.pullRequestId;
        if (subresourcePlan.threadsUrl && !this.stopped) {
          subresources.threads = await this.fetchOptionalSubresource(
            subresourcePlan.threadsUrl,
            apiVersion,
            `poll pull request ${prId} threads`,
            `threads for PR ${prId}`,
          );
        }
        if (subresourcePlan.statusesUrl && !this.stopped) {
          subresources.statuses = await this.fetchOptionalSubresource(
            subresourcePlan.statusesUrl,
            apiVersion,
            `poll pull request ${prId} statuses`,
            `statuses for PR ${prId}`,
          );
        }
      } else if (
        this.parsedUri.kind === 'pipeline' &&
        subresourcePlan.timelineUrl &&
        !this.stopped
      ) {
        const runId = this.parsedUri.runId;
        subresources.timeline = await this.fetchOptionalSubresource(
          subresourcePlan.timelineUrl,
          apiVersion,
          `poll pipeline run ${runId} timeline`,
          `timeline for build ${runId}`,
        );
      }

      if (this.stopped) {
        return this.baseIntervalMs;
      }

      const { snapshot, nextHydration } = buildResourceSnapshot({
        parsedUri: this.parsedUri,
        primaryData: primaryResponse.data,
        subresources,
        previousState: this.state,
      });
      const { nextState, events } = advancePollingState(this.state, {
        parsedUri: this.parsedUri,
        isBaseline,
        snapshot,
        nextHydration,
        nowMs: this.now(),
      });
      this.state = nextState;

      for (const occurrence of events) {
        if (this.stopped) {
          break;
        }
        this.onEvent(occurrence);
      }
      return this.baseIntervalMs;
    } catch (error) {
      if (this.stopped) {
        return this.baseIntervalMs;
      }
      if (error instanceof AzureDevOpsRateLimitError) {
        const retryMs = computeRateLimitBackoffMs(
          error.resetAt.getTime(),
          this.now(),
          this.baseIntervalMs,
        );
        this.onRateLimit?.(retryMs);
        logDebug(
          `[events-watcher] Rate limited (429) on ${this.parsedUri.kind}; backing off ${retryMs}ms`,
        );
        return retryMs;
      }
      logDebug(
        `[events-watcher] Poll failed for ${this.parsedUri.kind} in ${this.parsedUri.project}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return this.baseIntervalMs;
    } finally {
      this.inFlight = false;
    }
  }

  private async fetchOptionalSubresource(
    url: string,
    apiVersion: string,
    context: string,
    failureLabel: string,
  ): Promise<SubresourceFetchOutcome> {
    try {
      const response = await this.ctx.requestAzureDevOps<unknown>({
        method: 'GET',
        url,
        query: { 'api-version': apiVersion },
        signal: this.abortController.signal,
        context,
      });
      return { status: 'ok', data: response.data };
    } catch (error) {
      if (error instanceof AzureDevOpsRateLimitError) {
        throw error;
      }
      logDebug(
        `[events-watcher] Failed to fetch ${failureLabel}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { status: 'failed' };
    }
  }
}
