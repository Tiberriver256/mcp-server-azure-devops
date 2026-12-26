import type { IncomingMessage } from 'node:http';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { KNOWN_TOOLS_BY_TOOLSET } from '../features/toolset-loader.ts';
import {
  AuthenticationMethod,
  createAuthProvider,
} from '../shared/auth/index.ts';
import type { AuthProvider } from '../shared/auth/index.ts';
import { resolveSelectedToolsets } from '../shared/config/index.ts';
import type { ResolvedServerRuntimeOptions } from '../shared/config/index.ts';
import { EventEngine } from '../shared/events/event-engine.ts';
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

function hasEnabledEventTools(config: AzureDevOpsConfig): boolean {
  let selectedToolsets: readonly string[];
  try {
    selectedToolsets = resolveSelectedToolsets(config.toolsets);
  } catch {
    // Let createServer surface invalid toolset validation errors.
    return false;
  }
  if (!selectedToolsets.includes('events')) {
    return false;
  }
  const enabledSet =
    config.enabledTools && config.enabledTools.length > 0
      ? new Set(config.enabledTools.map((t) => t.trim()))
      : undefined;
  const disabledSet =
    config.disabledTools && config.disabledTools.length > 0
      ? new Set(config.disabledTools.map((t) => t.trim()))
      : undefined;

  return KNOWN_TOOLS_BY_TOOLSET.events.some((toolName) => {
    if (enabledSet && !enabledSet.has(toolName)) {
      return false;
    }
    if (disabledSet && disabledSet.has(toolName)) {
      return false;
    }
    return true;
  });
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
  sharedEventEngine: EventEngine,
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

      const effectiveConfig = buildEffectiveHttpSessionConfig(config, {
        personalAccessToken,
        disabledTools,
        supportsTasks,
      });
      const { webApiCache, sharedMetadataCache } =
        credentialCaches.createScopedHandles({
          personalAccessToken,
        });

      const eventsEnabled = hasEnabledEventTools(effectiveConfig);
      const isolatedEventEngine =
        eventsEnabled && runtime.allowPerRequestPat && personalAccessToken
          ? new EventEngine({
              bufferSize: runtime.eventBufferSize,
              pollIntervalMs: runtime.eventPollIntervalMs,
            })
          : undefined;
      const sessionEventEngine = eventsEnabled
        ? (isolatedEventEngine ?? sharedEventEngine)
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
          if (isolatedEventEngine) {
            isolatedEventEngine.close();
          } else if (eventsEnabled && sessionId) {
            sharedEventEngine.cleanupSession(sessionId);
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
