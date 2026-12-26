import type { IncomingMessage } from 'node:http';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  AuthenticationMethod,
  createAuthProvider,
} from '../shared/auth/auth-factory.ts';
import type { AuthProvider } from '../shared/auth/auth-factory.ts';
import type { ResolvedServerRuntimeOptions } from '../shared/config/index.ts';
import { EventEngine } from '../shared/events/event-engine.ts';
import { verifyWebhookAuth } from '../shared/events/webhook-normalizer.ts';
import { logInfo } from '../shared/logging.ts';
import type { CreateSessionOptions } from '../shared/session/azure-devops-session.ts';
import {
  BoundedWebApiCache,
  DEFAULT_WEB_API_CACHE_MAX_ENTRIES,
  DEFAULT_WEB_API_CACHE_TTL_MS,
} from '../shared/session/web-api-cache.ts';
import type { AzureDevOpsConfig } from '../shared/types/index.ts';
import type {
  HttpServerFactoryOverrides,
  HttpServerFactoryResult,
  WebhookHandlerResult,
} from './http.ts';
import { hashPat } from './http-policy.ts';
import {
  ENTRA_OBO_DISABLED_TOOLS,
  buildEffectiveHttpSessionConfig,
} from './http-session-config.ts';

const DEFAULT_OBO_WEB_API_CACHE_MAX_ENTRIES_PER_PROVIDER = 16;
const DEFAULT_PAT_WEB_API_CACHE_MAX_ENTRIES = 256;

export type ServerFactoryFn = (
  config: AzureDevOpsConfig,
  sessionDeps?: CreateSessionOptions,
) => Server;

export interface HttpServerFactoryOptions {
  /** Max cached WebApi entries for non-OBO global credentials (default: 64). */
  readonly globalWebApiCacheMaxEntries?: number;
  /** Max cached WebApi entries per active entra-obo AuthProvider (default: 16). */
  readonly oboWebApiCacheMaxEntriesPerProvider?: number;
  /** Max cached WebApi entries across all per-request PATs (default: 256). */
  readonly patWebApiCacheMaxEntries?: number;
  /** TTL in milliseconds for shared WebApi cache entries (default: 15 minutes). */
  readonly webApiCacheTtlMs?: number;
  /** Clock override in milliseconds since the epoch (for tests). */
  readonly now?: () => number;
  /** AuthProvider factory override (for tests). */
  readonly createAuthProvider?: typeof createAuthProvider;
}

export function createHttpServerFactory(
  config: AzureDevOpsConfig,
  runtime: Pick<
    ResolvedServerRuntimeOptions,
    'allowPerRequestPat' | 'eventBufferSize' | 'eventPollIntervalMs'
  >,
  sharedEventEngine: EventEngine,
  createServer: ServerFactoryFn,
  options: HttpServerFactoryOptions = {},
): (overrides: HttpServerFactoryOverrides) => HttpServerFactoryResult {
  const ttlMs = options.webApiCacheTtlMs ?? DEFAULT_WEB_API_CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  const createProvider = options.createAuthProvider ?? createAuthProvider;

  const globalWebApiCache = new BoundedWebApiCache({
    maxEntries:
      options.globalWebApiCacheMaxEntries ?? DEFAULT_WEB_API_CACHE_MAX_ENTRIES,
    ttlMs,
    now,
  });
  const patWebApiCache = new BoundedWebApiCache({
    maxEntries:
      options.patWebApiCacheMaxEntries ?? DEFAULT_PAT_WEB_API_CACHE_MAX_ENTRIES,
    ttlMs,
    now,
  });
  // Bound to each verified AuthProvider instance so eviction in entra-obo.ts
  // makes associated WebApi entries immediately eligible for GC.
  const oboWebApiCaches = new WeakMap<AuthProvider, BoundedWebApiCache>();
  const oboPerProviderMaxEntries =
    options.oboWebApiCacheMaxEntriesPerProvider ??
    DEFAULT_OBO_WEB_API_CACHE_MAX_ENTRIES_PER_PROVIDER;

  let sharedAuthProvider: AuthProvider | undefined;
  const getSharedAuthProvider = (): AuthProvider => {
    sharedAuthProvider ??= createProvider({
      method: config.authMethod ?? AuthenticationMethod.AzureIdentity,
      organizationUrl: config.organizationUrl,
      personalAccessToken: config.personalAccessToken,
    });
    return sharedAuthProvider;
  };

  return ({
    personalAccessToken,
    disabledTools,
    sessionId,
    supportsTasks,
    authProvider,
    user,
  }) => {
    if (authProvider) {
      // entra-obo: one isolated server per request, acting as the caller.
      logInfo(
        `entra-obo request: oid=${user?.oid ?? 'unknown'} upn=${user?.upn ?? 'unknown'}`,
      );
      let providerWebApiCache = oboWebApiCaches.get(authProvider);
      if (!providerWebApiCache) {
        providerWebApiCache = new BoundedWebApiCache({
          maxEntries: oboPerProviderMaxEntries,
          ttlMs,
          now,
        });
        oboWebApiCaches.set(authProvider, providerWebApiCache);
      }
      const requestEventEngine = new EventEngine({
        bufferSize: runtime.eventBufferSize,
        pollIntervalMs: runtime.eventPollIntervalMs,
      });
      const server = createServer(
        buildEffectiveHttpSessionConfig(config, {
          disabledTools: [...disabledTools, ...ENTRA_OBO_DISABLED_TOOLS],
          supportsTasks,
        }),
        {
          eventEngine: requestEventEngine,
          sessionId,
          authProvider,
          webApiCache: providerWebApiCache,
        },
      );
      return { server, cleanup: () => requestEventEngine.close() };
    }

    const effectiveConfig = buildEffectiveHttpSessionConfig(config, {
      personalAccessToken,
      disabledTools,
      supportsTasks,
    });
    const isolatedEventEngine =
      runtime.allowPerRequestPat && personalAccessToken
        ? new EventEngine({
            bufferSize: runtime.eventBufferSize,
            pollIntervalMs: runtime.eventPollIntervalMs,
          })
        : undefined;
    const sessionEventEngine = isolatedEventEngine ?? sharedEventEngine;

    const sessionDeps: CreateSessionOptions = personalAccessToken
      ? {
          eventEngine: sessionEventEngine,
          sessionId,
          webApiCache: patWebApiCache.scope(
            hashPat(personalAccessToken).toString('hex'),
          ),
        }
      : {
          eventEngine: sessionEventEngine,
          sessionId,
          authProvider: getSharedAuthProvider(),
          webApiCache: globalWebApiCache,
        };

    const server = createServer(effectiveConfig, sessionDeps);
    return {
      server,
      cleanup: () => {
        if (isolatedEventEngine) {
          isolatedEventEngine.close();
        } else if (sessionId) {
          sharedEventEngine.cleanupSession(sessionId);
        }
      },
    };
  };
}

export function createHttpWebhookHandler(
  eventEngine: EventEngine,
  secret: string,
): (req: IncomingMessage, rawBody: Buffer) => Promise<WebhookHandlerResult> {
  return (req, rawBody) => {
    if (!verifyWebhookAuth(req.headers, rawBody, secret)) {
      return Promise.resolve({
        status: 401,
        body: { error: 'Unauthorized webhook request' },
      });
    }

    const rawText = rawBody.toString('utf8');
    if (rawText.trim().length === 0) {
      return Promise.resolve({
        status: 400,
        body: { error: 'Invalid JSON payload' },
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return Promise.resolve({
        status: 400,
        body: { error: 'Invalid JSON payload' },
      });
    }

    const result = eventEngine.ingestWebhook(parsed);
    if (result.kind === 'test') {
      return Promise.resolve({
        status: 200,
        body: { ok: true, kind: 'test' },
      });
    }
    if (result.kind === 'ignored') {
      return Promise.resolve({
        status: 200,
        body: {
          ok: true,
          kind: 'ignored',
          reason: result.reason,
        },
      });
    }
    return Promise.resolve({
      status: 200,
      body: {
        ok: true,
        kind: 'event',
        cursor: result.entry.cursor,
        event: result.entry.item.name,
      },
    });
  };
}
