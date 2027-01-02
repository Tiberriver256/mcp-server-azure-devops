import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AzureDevOpsRateLimitError } from '../errors/azure-devops-errors.ts';
import { formatErrorForMcpResponse } from '../errors/handle-request-error.ts';
import { parseRetryAfterDate } from '../http/http-client.ts';
import type { ToolContext } from '../session/azure-devops-session.ts';
import {
  MIN_POLL_INTERVAL_MS,
  ResourcePollingWatcher,
  clearPollingApiVersionCache,
} from './polling-watcher.ts';
import {
  buildUpdateWikiPageRequest,
  WikiClient,
} from '../../features/wikis/wiki-client.ts';

void describe('Round 2 netem resilience invariants (Retry-After, polling watcher, wiki)', () => {
  void test('parseRetryAfterDate never overflows to Invalid Date and rejects negative/past values', () => {
    const now = 1_700_000_000_000;
    for (const raw of ['9999999999999', '1e15', '-10', '-60', 'garbage']) {
      const date = parseRetryAfterDate({ 'retry-after': raw }, now);
      assert.ok(
        Number.isFinite(date.getTime()),
        `Retry-After=${raw} produced Invalid Date`,
      );
      assert.ok(
        date.getTime() >= now && date.getTime() <= now + 86_400_000,
        `Retry-After=${raw} out of bounds: ${date.toISOString()}`,
      );
    }

    // Past HTTP-date clamps to now
    const past = parseRetryAfterDate(
      { 'retry-after': 'Wed, 21 Oct 2015 07:28:00 GMT' },
      now,
    );
    assert.strictEqual(past.getTime(), now);

    // Formatter survives manually constructed Invalid Date resetAt
    const invalidErr = new AzureDevOpsRateLimitError(
      'rate limited',
      new Date(Number.NaN),
    );
    assert.ok(formatErrorForMcpResponse(invalidErr).includes('unknown'));
  });

  void test('ResourcePollingWatcher propagates OPTIONS 429, guards NaN resetAt, aborts on stop, and avoids baseline spurious events', async () => {
    clearPollingApiVersionCache();

    // 1. OPTIONS 429 with NaN resetAt must NOT spinloop and must invoke onRateLimit with finite delay >= MIN_POLL_INTERVAL_MS
    const scheduledDelays: number[] = [];
    const rateLimits: number[] = [];
    const requests: string[] = [];
    const ctxOptions429 = {
      config: { apiVersion: '7.1' },
      resolveBaseUrls: () => ({ coreBaseUrl: 'https://ado.local/coll' }),
      requestAzureDevOps: async (req: { method: string; url: string }) => {
        requests.push(`${req.method} ${req.url}`);
        throw new AzureDevOpsRateLimitError('429', new Date(Number.NaN));
      },
    } as unknown as ToolContext;

    const watcher429 = new ResourcePollingWatcher({
      parsedUri: {
        kind: 'work-item',
        organization: 'coll',
        project: 'Proj',
        workItemId: 42,
      },
      ctx: ctxOptions429,
      pollIntervalMs: MIN_POLL_INTERVAL_MS,
      onEvent: () => undefined,
      onRateLimit: (ms) => {
        rateLimits.push(ms);
      },
      scheduleTimeout: (_fn, ms) => {
        scheduledDelays.push(ms);
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearScheduledTimeout: () => undefined,
    });
    await watcher429.start();
    watcher429.stop();

    assert.strictEqual(requests.length, 1);
    assert.ok(requests[0]?.startsWith('OPTIONS '));
    assert.strictEqual(rateLimits.length, 1);
    const firstRateLimit = rateLimits[0];
    assert.ok(
      firstRateLimit !== undefined &&
        Number.isFinite(firstRateLimit) &&
        firstRateLimit >= MIN_POLL_INTERVAL_MS,
    );
    const firstScheduledDelay = scheduledDelays[0];
    assert.ok(
      firstScheduledDelay !== undefined &&
        Number.isFinite(firstScheduledDelay) &&
        firstScheduledDelay >= MIN_POLL_INTERVAL_MS,
    );

    // 2. stop() aborts in-flight signal and prevents follow-up PR subresource requests
    clearPollingApiVersionCache();
    const seenCalls: string[] = [];
    let capturedSignal: AbortSignal | undefined;
    let resolvePr!: () => void;
    const prGate = new Promise<void>((r) => {
      resolvePr = r;
    });
    const ctxStop = {
      config: { apiVersion: '7.1' },
      resolveBaseUrls: () => ({ coreBaseUrl: 'https://ado.local/coll2' }),
      requestAzureDevOps: async (req: {
        method: string;
        url: string;
        signal?: AbortSignal;
      }) => {
        seenCalls.push(`${req.method} ${req.url}`);
        if (req.method === 'OPTIONS') {
          return { status: 200, headers: {}, data: { value: [] } };
        }
        capturedSignal = req.signal;
        await prGate;
        return {
          status: 200,
          headers: {},
          data: { pullRequestId: 7, repository: { id: 'repo-1', name: 'r' } },
        };
      },
    } as unknown as ToolContext;

    const watcherStop = new ResourcePollingWatcher({
      parsedUri: {
        kind: 'pull-request',
        organization: 'coll2',
        project: 'Proj',
        pullRequestId: 7,
      },
      ctx: ctxStop,
      pollIntervalMs: MIN_POLL_INTERVAL_MS,
      onEvent: () => undefined,
      scheduleTimeout: () => 1 as unknown as ReturnType<typeof setTimeout>,
      clearScheduledTimeout: () => undefined,
    });
    const startPromise = watcherStop.start();
    await new Promise<void>((r) => {
      setTimeout(r, 10);
    });
    watcherStop.stop();
    assert.strictEqual(capturedSignal?.aborted, true);
    resolvePr();
    await startPromise;
    assert.strictEqual(
      seenCalls.some((c) => c.includes('/threads') || c.includes('/statuses')),
      false,
    );

    // 3. Baseline subresource transient failure must not emit spurious events on tick 2 recovery
    clearPollingApiVersionCache();
    let tickNum = 0;
    const emitted: unknown[] = [];
    let scheduledTick: (() => void) | undefined;
    const ctxBaseline = {
      config: { apiVersion: '7.1' },
      resolveBaseUrls: () => ({ coreBaseUrl: 'https://ado.local/coll3' }),
      requestAzureDevOps: async (req: { method: string; url: string }) => {
        if (req.method === 'OPTIONS') {
          return { status: 200, headers: {}, data: { value: [] } };
        }
        if (req.url.endsWith('/timeline')) {
          if (tickNum === 1) {
            throw new Error('500 transient timeline error');
          }
          return {
            status: 200,
            headers: {},
            data: {
              records: [
                {
                  id: 's1',
                  type: 'Stage',
                  name: 'Build',
                  state: 'completed',
                  result: 'succeeded',
                },
              ],
            },
          };
        }
        tickNum += 1;
        return {
          status: 200,
          headers: {},
          data: { id: 9, status: 'completed', result: 'succeeded' },
        };
      },
    } as unknown as ToolContext;

    const watcherBase = new ResourcePollingWatcher({
      parsedUri: {
        kind: 'pipeline',
        organization: 'coll3',
        project: 'Proj',
        runId: 9,
      },
      ctx: ctxBaseline,
      pollIntervalMs: MIN_POLL_INTERVAL_MS,
      onEvent: (ev) => {
        emitted.push(ev);
      },
      scheduleTimeout: (fn) => {
        scheduledTick = fn;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearScheduledTimeout: () => undefined,
    });
    await watcherBase.start();
    assert.ok(scheduledTick);
    scheduledTick();
    await new Promise<void>((r) => {
      setTimeout(r, 20);
    });
    watcherBase.stop();
    assert.strictEqual(emitted.length, 0);
  });

  void test('WikiClient preserves weak ETags in If-Match and trims whitespace continuationToken', async () => {
    const reqWeak = buildUpdateWikiPageRequest({
      baseUrl: 'https://dev.azure.com/org',
      project: 'Proj',
      wikiId: 'MyWiki',
      pagePath: '/Home',
      apiVersion: '7.1',
      content: { content: 'hi' },
      currentETag: 'W/"weak-v1"',
    });
    assert.strictEqual(reqWeak.headers['If-Match'], 'W/"weak-v1"');

    let batchCalls = 0;
    const mockSession = {
      config: { apiVersion: '7.1' },
      resolveBaseUrls: () => ({ coreBaseUrl: 'https://dev.azure.com/org' }),
      resolveProjectId: (p?: string) => p ?? 'Proj',
      getAuthHeader: async () => 'Basic test',
      requestAzureDevOps: async () => {
        batchCalls += 1;
        return {
          status: 200,
          headers: {},
          data: {
            value: [{ id: 1, path: '/Home' }],
            continuationToken: '   ',
          },
        };
      },
    } as unknown as ToolContext;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ value: [] }), {
        status: 404,
      });
    try {
      const client = new WikiClient(mockSession);
      const pages = await client.listWikiPages('Proj', 'MyWiki');
      assert.strictEqual(pages.length, 1);
      assert.strictEqual(batchCalls, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
