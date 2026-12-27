import type { IncomingMessage } from 'node:http';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { hasEnabledEventTools } from '../features/toolset-loader.ts';
import {
  AuthenticationMethod,
  createAuthProvider,
} from '../shared/auth/index.ts';
import type { AuthProvider } from '../shared/auth/index.ts';
import type { ResolvedServerRuntimeOptions } from '../shared/config/index.ts';
import type { EventEngine } from '../shared/events/event-engine.ts';
import { verifyWebhookAuth } from '../shared/events/webhook-normalizer.ts';
import { logInfo } from '../shared/logging.ts';
import type { CreateSessionOptions } from '../shared/session/azure-devops-session.ts';
import type { AzureDevOpsConfig } from '../shared/types/index.ts';
import { HttpCredentialCacheStore } from './http-credential-cache.ts';
import type {
  HttpCredentialCacheOptions,
  HttpCredentialCacheStats,
} from './http-credential-cache.ts';
import type {
  HttpServerFactoryOverrides,
  HttpServerFactoryResult,
  WebhookHandlerResult,
} from './http.ts';
import {
  ENTRA_OBO_DISABLED_TOOLS,
  buildEffectiveHttpSessionConfig,
} from './http-session-config.ts';

export type ServerFactoryFn = (
  config: AzureDevOpsConfig,
  sessionDeps?: CreateSessionOptions,
) => Server;

export interface HttpServerFactoryFn {
  (overrides: HttpServerFactoryOverrides): HttpServerFactoryResult;
  /** Clear all credential-scoped WebApi and metadata caches held by this factory. */
  clearCaches(): void;
  /** Return current cache entry counts (for diagnostics and tests). */
  getCacheStats(): HttpCredentialCacheStats;
}

export interface HttpServerFactoryOptions extends HttpCredentialCacheOptions {
  /** Override auth provider creation for the default shared mode (for tests). */
  readonly createAuthProvider?: typeof createAuthProvider;
}

export function createHttpServerFactory(
  config: AzureDevOpsConfig,
  runtime: Pick<
    ResolvedServerRuntimeOptions,
    'allowPerRequestPat' | 'eventBufferSize' | 'eventPollIntervalMs'
  >,
  sharedEventEngine: EventEngine | undefined,
  createServer: ServerFactoryFn,
  cacheOptions?: HttpServerFactoryOptions,
): HttpServerFactoryFn {
  const credentialCaches = new HttpCredentialCacheStore(cacheOptions);
  const createProvider = cacheOptions?.createAuthProvider ?? createAuthProvider;
  let sharedAuthProvider: AuthProvider | undefined;
  const getSharedAuthProvider = (): AuthProvider => {
    sharedAuthProvider ??= createProvider({
      method: config.authMethod ?? AuthenticationMethod.AzureIdentity,
      organizationUrl: config.organizationUrl,
      personalAccessToken: config.personalAccessToken,
    });
    return sharedAuthProvider;
  };

  const factory: HttpServerFactoryFn = Object.assign(
    ({
      personalAccessToken,
      disabledTools,
      sessionId,
      supportsTasks,
      authProvider,
      user,
      tokenExpiresAt,
    }: HttpServerFactoryOverrides): HttpServerFactoryResult => {
      if (authProvider) {
        // entra-obo: one isolated server per request, acting as the caller.
        // Event tools are disabled via ENTRA_OBO_DISABLED_TOOLS, so no EventEngine is allocated.
        logInfo(
          `entra-obo request: oid=${user?.oid ?? 'unknown'} upn=${user?.upn ?? 'unknown'}`,
        );
        const { webApiCache, sharedMetadataCache } =
          credentialCaches.createScopedHandles({
            authProvider,
            user,
            tokenExpiresAt,
          });
        const server = createServer(
          buildEffectiveHttpSessionConfig(config, {
            disabledTools: [...disabledTools, ...ENTRA_OBO_DISABLED_TOOLS],
            supportsTasks,
          }),
          {
            sessionId,
            authProvider,
            webApiCache,
            sharedMetadataCache,
          },
        );
        return { server };
      }

      const effectiveConfig: AzureDevOpsConfig = {
        ...buildEffectiveHttpSessionConfig(config, {
          personalAccessToken,
          disabledTools,
          supportsTasks,
        }),
        eventBufferSize: config.eventBufferSize ?? runtime.eventBufferSize,
        eventPollIntervalMs:
          config.eventPollIntervalMs ?? runtime.eventPollIntervalMs,
      };
      const { webApiCache, sharedMetadataCache } =
        credentialCaches.createScopedHandles({
          personalAccessToken,
        });

      const eventsEnabled = hasEnabledEventTools(effectiveConfig);
      const useIsolatedEventEngine =
        eventsEnabled &&
        runtime.allowPerRequestPat &&
        Boolean(personalAccessToken);
      const sessionEventEngine =
        eventsEnabled && !useIsolatedEventEngine
          ? sharedEventEngine
          : undefined;
      const defaultAuthProvider = personalAccessToken
        ? undefined
        : getSharedAuthProvider();
      const server = createServer(effectiveConfig, {
        ...(sessionEventEngine ? { eventEngine: sessionEventEngine } : {}),
        ...(defaultAuthProvider ? { authProvider: defaultAuthProvider } : {}),
        sessionId,
        webApiCache,
        sharedMetadataCache,
      });
      return {
        server,
        cleanup: () => {
          if (useIsolatedEventEngine) {
            server.onclose?.();
          } else if (eventsEnabled && sessionId) {
            sharedEventEngine?.cleanupSession(sessionId);
          }
        },
      };
    },
    {
      clearCaches: () => {
        credentialCaches.clear();
        sharedAuthProvider = undefined;
      },
      getCacheStats: () => credentialCaches.getStats(),
    },
  );

  return factory;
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
