import type { IncomingMessage } from 'node:http';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { ResolvedServerRuntimeOptions } from '../shared/config/index.ts';
import { EventEngine } from '../shared/events/event-engine.ts';
import { verifyWebhookAuth } from '../shared/events/webhook-normalizer.ts';
import { logInfo } from '../shared/logging.ts';
import type { CreateSessionOptions } from '../shared/session/azure-devops-session.ts';
import type { AzureDevOpsConfig } from '../shared/types/index.ts';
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

export function createHttpServerFactory(
  config: AzureDevOpsConfig,
  runtime: Pick<
    ResolvedServerRuntimeOptions,
    'allowPerRequestPat' | 'eventBufferSize' | 'eventPollIntervalMs'
  >,
  sharedEventEngine: EventEngine,
  createServer: ServerFactoryFn,
): (overrides: HttpServerFactoryOverrides) => HttpServerFactoryResult {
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
      const requestEventEngine = new EventEngine({
        bufferSize: runtime.eventBufferSize,
        pollIntervalMs: runtime.eventPollIntervalMs,
      });
      const server = createServer(
        buildEffectiveHttpSessionConfig(config, {
          disabledTools: [...disabledTools, ...ENTRA_OBO_DISABLED_TOOLS],
          supportsTasks,
        }),
        { eventEngine: requestEventEngine, sessionId, authProvider },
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
    const server = createServer(effectiveConfig, {
      eventEngine: sessionEventEngine,
      sessionId,
    });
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
