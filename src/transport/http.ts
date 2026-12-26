import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import type {
  IncomingMessage,
  Server as HttpServer,
  ServerResponse,
} from 'node:http';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { redactSecrets } from '../shared/errors/index.ts';
import { logDebug, logError, logInfo, logWarn } from '../shared/logging.ts';
import type {
  AuthProvider,
  EntraRequestAuthResult,
  VerifiedEntraUser,
} from '../shared/auth/index.ts';
import { BoundedEventStore } from './bounded-event-store.ts';
import {
  buildOAuthResourceMetadataUrl,
  classifyHttpRoute,
  classifyStatefulMcpRequest,
  evaluateHealthEndpointResponse,
  evaluateOAuthProtectedResourceResponse,
  evaluatePerRequestPat,
  evaluatePostBodySessionGuard,
  formatBearerChallengeWithResourceMetadata,
  formatListenUrl,
  hashPat,
  isJsonContentType,
  parseJsonRpcRequestBody,
  resolveHttpTransportConfig,
  resolveRequestOrigin,
  selectIdleSessionIds,
  verifySessionPatBinding,
} from './http-policy.ts';
import type {
  HttpJsonResponseSpec,
  HttpJsonRpcErrorSpec,
  OAuthProtectedResourceConfig,
  StreamableHttpMode,
} from './http-policy.ts';
import {
  HTTP_LOCKED_OUT_TOOLS,
  MAX_MCP_BODY_BYTES,
  MAX_WEBHOOK_BODY_BYTES,
  SlidingWindowRateLimiter,
  isLoopbackHost,
  isTrustedProxyPeer,
  normalizeTrustedProxies,
  readBoundedBody,
  resolveClientRateLimitKey,
  validateHostAndOrigin,
  validateHttpServerSecurityConfig,
  verifyHttpBearerAuth,
} from './http-security.ts';

export type { OAuthProtectedResourceConfig, StreamableHttpMode };

export interface HttpServerFactoryOverrides {
  personalAccessToken?: string;
  disabledTools: string[];
  sessionId?: string;
  /** Whether MCP Tasks are supported for this server instance (false in stateless HTTP). */
  supportsTasks?: boolean;
  /** Azure DevOps credential bound to the authenticated caller (entra-obo). */
  authProvider?: AuthProvider;
  /** The authenticated caller (entra-obo), for audit logging. */
  user?: VerifiedEntraUser;
  /** Caller access-token expiry timestamp in ms since epoch (entra-obo). */
  tokenExpiresAt?: number;
}

/** Caller identity resolved by `authenticateRequest` for one stateless request. */
interface RequestCaller {
  readonly authProvider: AuthProvider;
  readonly user: VerifiedEntraUser;
  readonly tokenExpiresAt?: number;
}

export interface HttpServerFactoryResult {
  server: Server;
  cleanup?: () => void | Promise<void>;
}

export interface WebhookHandlerResult {
  status: number;
  body: Record<string, unknown>;
}

export interface StreamableHttpTransportOptions {
  /** Bind address (default: '127.0.0.1'). */
  host?: string;
  /** Bind port (default: 3000; 0 selects an ephemeral port). */
  port?: number;
  /** MCP endpoint path (default: '/mcp'). */
  path?: string;
  /** Session mode: 'stateful' (default) or 'stateless'. */
  mode?: StreamableHttpMode;
  /** Return application/json responses instead of SSE when possible (default: false). */
  enableJsonResponse?: boolean;
  /** Additional allowed Host header hostnames beyond loopback defaults. */
  allowedHosts?: string[];
  /** Additional allowed Origin header origins beyond loopback defaults. */
  allowedOrigins?: string[];
  /**
   * Operator-declared reverse-proxy IPs whose `X-Forwarded-For` header may be
   * parsed right-to-left (picking the rightmost untrusted hop) for per-client
   * rate limiting and auth-failure lockouts. Empty by default.
   */
  trustedProxies?: string[];
  /** Optional Bearer / X-API-Key authentication token for the MCP endpoint. */
  authToken?: string;
  /** Opt-in support for per-request/session `X-Azure-DevOps-PAT` header (default: false). */
  allowPerRequestPat?: boolean;
  /**
   * When true (with `allowPerRequestPat: true`), fail closed with HTTP 401 if a
   * request omits `X-Azure-DevOps-PAT` (e.g. PAT auth mode started without a global PAT).
   */
  requirePerRequestPat?: boolean;
  /**
   * Per-request caller authentication (entra-obo). Replaces the shared
   * `authToken` gate: every request must carry the caller's own token, and the
   * MCP server for that request acts as that caller. Requires stateless mode
   * and cannot be combined with `authToken` or per-request PATs.
   */
  authenticateRequest?: (
    req: IncomingMessage,
  ) => Promise<EntraRequestAuthResult>;
  /**
   * RFC 9728 OAuth Protected Resource Metadata configuration (active when
   * `entra-obo` authentication is enabled). Serves `GET /.well-known/oauth-protected-resource`
   * and appends `resource_metadata` to 401 Bearer challenges.
   */
  oauthProtectedResource?: OAuthProtectedResourceConfig;
  /** Explicit unsafe opt-in allowing non-loopback binds without authToken (default: false). */
  allowUnauthenticated?: boolean;
  /** Maximum concurrent stateful MCP sessions (default: 100). */
  maxSessions?: number;
  /** Maximum concurrent in-flight stateless MCP requests (default: maxSessions, i.e. 100). */
  maxConcurrentStatelessRequests?: number;
  /** Idle timeout in milliseconds before reaping stateful sessions (default: 30 min). */
  sessionIdleTimeoutMs?: number;
  /** Graceful shutdown drain timeout in milliseconds (default: 10s). */
  shutdownDrainMs?: number;
  /** Shared secret enabling POST /webhooks/ado (endpoint returns 404 when unset). */
  webhookSecret?: string;
  /** Maximum webhook requests per client IP per rate-limit window (default: 120). */
  webhookRateLimitPerMinute?: number;
  /** Maximum failed webhook auth attempts per client IP per rate-limit window (default: 20). */
  webhookAuthFailLimitPerMinute?: number;
  /** Sliding window duration in milliseconds for webhook rate limiting (default: 60000). */
  webhookRateLimitWindowMs?: number;
  /** Maximum MCP HTTP requests per client IP per rate-limit window (default: 600). */
  mcpRateLimitPerMinute?: number;
  /** Maximum failed MCP Bearer/API-key auth attempts per client IP per rate-limit window (default: 20). */
  mcpAuthFailLimitPerMinute?: number;
  /** Sliding window duration in milliseconds for MCP HTTP rate limiting (default: 60000). */
  mcpRateLimitWindowMs?: number;
  /** Maximum /healthz & /readyz probes per client IP per window (separate from /mcp budget; default: 600). */
  healthRateLimitPerMinute?: number;
  /** Maximum distinct client IP keys tracked by each rate limiter (default: 1024). */
  maxTrackedRateLimitKeys?: number;
  /** Server version reported by GET /healthz. */
  version: string;
  /** Factory creating an isolated MCP Server instance per session or stateless request. */
  createServer: ((
    overrides: HttpServerFactoryOverrides,
  ) => HttpServerFactoryResult | Promise<HttpServerFactoryResult>) & {
    clearCaches?: () => void;
  };
  /** Optional Azure DevOps Service Hook handler for POST /webhooks/ado. */
  onWebhookRequest?: (
    req: IncomingMessage,
    rawBody: Buffer,
  ) => Promise<WebhookHandlerResult>;
}

export interface StartedHttpTransport {
  server: HttpServer;
  port: number;
  url: string;
  close: () => Promise<void>;
}

interface StatefulSessionEntry {
  readonly sessionId: string;
  readonly server: Server;
  readonly transport: StreamableHTTPServerTransport;
  readonly eventStore: BoundedEventStore;
  readonly cleanup?: () => void | Promise<void>;
  readonly patDigest?: Buffer;
  openResponses: number;
  lastActive: number;
  cleanedUp: boolean;
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    ...extraHeaders,
  });
  res.end(body);
}

function sendJsonSpec(res: ServerResponse, spec: HttpJsonResponseSpec): void {
  sendJson(res, spec.status, spec.body, spec.headers);
}

function sendJsonRpcError(
  res: ServerResponse,
  status: number,
  code: number,
  message: string,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  sendJson(
    res,
    status,
    {
      jsonrpc: '2.0',
      error: { code, message },
      id: null,
    },
    extraHeaders,
  );
}

function sendJsonRpcErrorSpec(
  res: ServerResponse,
  spec: HttpJsonRpcErrorSpec,
): void {
  sendJsonRpcError(res, spec.status, spec.code, spec.message, spec.headers);
}

/**
 * Starts the zero-Express Streamable HTTP MCP transport over Node's built-in
 * `node:http` server + `@modelcontextprotocol/sdk`'s `StreamableHTTPServerTransport`.
 */
export async function startStreamableHttpServer(
  options: StreamableHttpTransportOptions,
): Promise<StartedHttpTransport> {
  const config = resolveHttpTransportConfig(options);
  const authenticateRequest = options.authenticateRequest;

  if (!authenticateRequest) {
    validateHttpServerSecurityConfig({
      host: config.host,
      authToken: config.authToken,
      allowUnauthenticated: config.allowUnauthenticated,
    });
  }

  if (!isLoopbackHost(config.host)) {
    logWarn(
      `SECURITY WARNING: Streamable HTTP server is binding to non-loopback host "${config.host}" over plaintext HTTP without TLS. ` +
        'Authorization, X-API-Key, and X-Azure-DevOps-PAT credentials will travel unencrypted unless terminated behind a TLS-enforcing reverse proxy.',
    );
  }

  const sessions = new Map<string, StatefulSessionEntry>();
  const activeStatelessCleanups = new Set<() => Promise<void>>();
  const trustedProxySet = normalizeTrustedProxies(options.trustedProxies);
  const webhookRequestLimiter = new SlidingWindowRateLimiter({
    limit: config.webhookRateLimitPerMinute,
    windowMs: config.webhookRateLimitWindowMs,
    maxKeys: config.maxTrackedRateLimitKeys,
  });
  const webhookAuthFailLimiter = new SlidingWindowRateLimiter({
    limit: config.webhookAuthFailLimitPerMinute,
    windowMs: config.webhookRateLimitWindowMs,
    maxKeys: config.maxTrackedRateLimitKeys,
  });
  const mcpRequestLimiter = new SlidingWindowRateLimiter({
    limit: config.mcpRateLimitPerMinute,
    windowMs: config.mcpRateLimitWindowMs,
    maxKeys: config.maxTrackedRateLimitKeys,
  });
  const mcpAuthFailLimiter = new SlidingWindowRateLimiter({
    limit: config.mcpAuthFailLimitPerMinute,
    windowMs: config.mcpRateLimitWindowMs,
    maxKeys: config.maxTrackedRateLimitKeys,
  });
  const healthRequestLimiter = new SlidingWindowRateLimiter({
    limit: config.healthRateLimitPerMinute,
    windowMs: config.mcpRateLimitWindowMs,
    maxKeys: config.maxTrackedRateLimitKeys,
  });
  let pendingSessions = 0;
  let activeStatelessRequests = 0;
  let draining = false;
  let closePromise: Promise<void> | undefined;
  let boundPort = config.port;

  function resolvePublicOrigin(req: IncomingMessage): string {
    return resolveRequestOrigin({
      hostHeader: req.headers.host,
      forwardedProtoHeader: req.headers['x-forwarded-proto'],
      isFromTrustedProxy: isTrustedProxyPeer(
        req.socket.remoteAddress,
        trustedProxySet,
      ),
      fallbackHost: config.host,
      fallbackPort: boundPort,
    });
  }

  async function finalizeSession(
    entry: StatefulSessionEntry,
    opts: { skipTransportClose?: boolean } = {},
  ): Promise<void> {
    if (entry.cleanedUp) {
      return;
    }
    entry.cleanedUp = true;
    sessions.delete(entry.sessionId);

    if (!opts.skipTransportClose) {
      try {
        await entry.transport.close();
      } catch {
        // Ignore cleanup errors on already-closed transports.
      }
    }
    try {
      await entry.server.close();
    } catch {
      // Ignore cleanup errors on already-closed servers.
    }
    try {
      await entry.cleanup?.();
    } catch (error) {
      logError(
        `Session cleanup error (${entry.sessionId}): ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }
    entry.eventStore.clear();
  }

  function trackSessionResponse(
    entry: StatefulSessionEntry,
    res: ServerResponse,
  ): void {
    entry.openResponses += 1;
    entry.lastActive = Date.now();
    let released = false;
    const release = () => {
      if (released) {
        return;
      }
      released = true;
      entry.openResponses = Math.max(0, entry.openResponses - 1);
      entry.lastActive = Date.now();
    };
    res.once('close', release);
    res.once('finish', release);
  }

  async function reapIdleSessions(): Promise<void> {
    const staleIds = selectIdleSessionIds(
      sessions.values(),
      Date.now(),
      config.sessionIdleTimeoutMs,
    );
    for (const sessionId of staleIds) {
      const entry = sessions.get(sessionId);
      if (!entry) {
        continue;
      }
      logDebug(`Reaping idle MCP session ${entry.sessionId}`);
      await finalizeSession(entry);
    }
  }

  let reaperTimer: ReturnType<typeof setInterval> | undefined;

  async function handleWebhookRoute(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!config.webhookSecret || !options.onWebhookRequest) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }

    // 1. DNS rebinding / Host & Origin protection BEFORE reading body
    const securityResult = validateHostAndOrigin(req, {
      allowedHosts: options.allowedHosts,
      allowedOrigins: options.allowedOrigins,
    });
    if (!securityResult.ok) {
      sendJson(
        res,
        securityResult.status,
        { error: securityResult.reason },
        { Connection: 'close' },
      );
      return;
    }

    if (draining) {
      sendJson(res, 503, { error: 'Server is shutting down' });
      return;
    }
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'POST' });
      return;
    }

    // 2. Per-IP sliding-window rate limits BEFORE reading body or running HMAC
    // Uses socket remoteAddress by default; only consults X-Forwarded-For when
    // the immediate peer is an operator-declared trusted proxy.
    const clientKey = resolveClientRateLimitKey(req, trustedProxySet);
    const authLockout = webhookAuthFailLimiter.check(clientKey);
    if (!authLockout.allowed) {
      sendJson(
        res,
        429,
        {
          error:
            'Too Many Requests: webhook authentication failure limit reached',
        },
        { 'Retry-After': String(authLockout.retryAfterSeconds) },
      );
      return;
    }

    const rateLimit = webhookRequestLimiter.consume(clientKey);
    if (!rateLimit.allowed) {
      sendJson(
        res,
        429,
        { error: 'Too Many Requests: webhook rate limit exceeded' },
        { 'Retry-After': String(rateLimit.retryAfterSeconds) },
      );
      return;
    }

    if (!isJsonContentType(req.headers['content-type'])) {
      sendJson(res, 415, {
        error: 'Unsupported Media Type: Content-Type must be application/json',
      });
      return;
    }

    const bodyResult = await readBoundedBody(req, MAX_WEBHOOK_BODY_BYTES);
    if (!bodyResult.ok) {
      sendJson(
        res,
        bodyResult.status,
        { error: bodyResult.reason },
        { Connection: 'close' },
      );
      return;
    }

    if (draining) {
      sendJson(res, 503, { error: 'Server is shutting down' });
      return;
    }

    const result = await options.onWebhookRequest(req, bodyResult.rawBody);
    if (result.status === 401) {
      webhookAuthFailLimiter.record(clientKey);
    }
    sendJson(res, result.status, result.body);
  }

  async function handleStatelessMcp(
    req: IncomingMessage,
    res: ServerResponse,
    personalAccessToken: string | undefined,
    caller?: RequestCaller,
  ): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'POST') {
      sendJsonRpcError(
        res,
        405,
        -32000,
        'Method not allowed in stateless mode',
        { Allow: 'POST' },
      );
      return;
    }

    if (activeStatelessRequests >= config.maxConcurrentStatelessRequests) {
      sendJsonRpcError(
        res,
        503,
        -32000,
        'Service Unavailable: concurrent stateless request limit reached',
      );
      return;
    }
    activeStatelessRequests += 1;

    try {
      const bodyResult = await readBoundedBody(req, MAX_MCP_BODY_BYTES);
      if (!bodyResult.ok) {
        sendJsonRpcError(res, bodyResult.status, -32000, bodyResult.reason, {
          Connection: 'close',
        });
        return;
      }

      if (draining) {
        sendJsonRpcError(
          res,
          503,
          -32000,
          'Service Unavailable: server is shutting down',
        );
        return;
      }

      const parsed = parseJsonRpcRequestBody(
        req.headers['content-type'],
        bodyResult.text,
      );
      if (!parsed.ok) {
        sendJsonRpcErrorSpec(res, parsed.error);
        return;
      }

      const created = await options.createServer({
        personalAccessToken,
        disabledTools: [...HTTP_LOCKED_OUT_TOOLS],
        supportsTasks: false,
        ...(caller
          ? {
              authProvider: caller.authProvider,
              user: caller.user,
              ...(caller.tokenExpiresAt !== undefined
                ? { tokenExpiresAt: caller.tokenExpiresAt }
                : {}),
            }
          : {}),
      });

      if (draining) {
        await Promise.allSettled([
          Promise.resolve().then(() => created.server.close()),
          Promise.resolve().then(() => created.cleanup?.()),
        ]);
        sendJsonRpcError(
          res,
          503,
          -32000,
          'Service Unavailable: server is shutting down',
        );
        return;
      }

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: config.enableJsonResponse,
      });

      let cleaned = false;
      const cleanupRequest = async (): Promise<void> => {
        if (cleaned) {
          return;
        }
        cleaned = true;
        activeStatelessCleanups.delete(cleanupRequest);
        try {
          await transport.close();
        } catch {
          // Ignore close errors.
        }
        try {
          await created.server.close();
        } catch {
          // Ignore close errors.
        }
        try {
          await created.cleanup?.();
        } catch (error) {
          logError(
            `Stateless request cleanup error: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
          );
        }
      };

      activeStatelessCleanups.add(cleanupRequest);
      res.once('close', () => {
        void cleanupRequest();
      });

      try {
        await created.server.connect(transport);
        if (draining) {
          await cleanupRequest();
          sendJsonRpcError(
            res,
            503,
            -32000,
            'Service Unavailable: server is shutting down',
          );
          return;
        }
        await transport.handleRequest(req, res, parsed.body);
      } catch (error) {
        await cleanupRequest();
        throw error;
      }
    } finally {
      activeStatelessRequests = Math.max(0, activeStatelessRequests - 1);
    }
  }

  async function handleStatefulMcp(
    req: IncomingMessage,
    res: ServerResponse,
    incomingPat: string | undefined,
  ): Promise<void> {
    const headerDecision = classifyStatefulMcpRequest(
      req.method,
      req.headers['mcp-session-id'],
    );
    if (headerDecision.kind === 'error') {
      sendJsonRpcErrorSpec(res, headerDecision.error);
      return;
    }

    if (headerDecision.kind === 'initialize') {
      // Enforce session capacity BEFORE buffering request body so slow uploads
      // cannot accumulate unbounded memory past maxSessions.
      if (sessions.size + pendingSessions >= config.maxSessions) {
        await reapIdleSessions();
      }
      if (draining) {
        sendJsonRpcError(
          res,
          503,
          -32000,
          'Service Unavailable: server is shutting down',
        );
        return;
      }
      if (sessions.size + pendingSessions >= config.maxSessions) {
        sendJsonRpcError(
          res,
          503,
          -32000,
          'Service Unavailable: Maximum active MCP sessions reached',
          { Connection: 'close' },
        );
        return;
      }

      pendingSessions += 1;
      const sessionId = randomUUID();
      const eventStore = new BoundedEventStore();
      let entry: StatefulSessionEntry | undefined;

      try {
        const bodyResult = await readBoundedBody(req, MAX_MCP_BODY_BYTES);
        if (!bodyResult.ok) {
          sendJsonRpcError(res, bodyResult.status, -32000, bodyResult.reason, {
            Connection: 'close',
          });
          return;
        }

        if (draining) {
          sendJsonRpcError(
            res,
            503,
            -32000,
            'Service Unavailable: server is shutting down',
          );
          return;
        }

        const parsed = parseJsonRpcRequestBody(
          req.headers['content-type'],
          bodyResult.text,
          { requireInitialize: true },
        );
        if (!parsed.ok) {
          sendJsonRpcErrorSpec(res, parsed.error);
          return;
        }

        const created = await options.createServer({
          personalAccessToken: incomingPat,
          disabledTools: [...HTTP_LOCKED_OUT_TOOLS],
          sessionId,
          supportsTasks: true,
        });

        if (draining) {
          await Promise.allSettled([
            Promise.resolve().then(() => created.server.close()),
            Promise.resolve().then(() => created.cleanup?.()),
          ]);
          eventStore.clear();
          sendJsonRpcError(
            res,
            503,
            -32000,
            'Service Unavailable: server is shutting down',
          );
          return;
        }

        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => sessionId,
          eventStore,
          enableJsonResponse: config.enableJsonResponse,
          onsessioninitialized: (initializedId) => {
            if (entry && !draining) {
              sessions.set(initializedId, entry);
            }
          },
          onsessionclosed: (closedId) => {
            sessions.delete(closedId);
          },
        });

        entry = {
          sessionId,
          server: created.server,
          transport,
          eventStore,
          cleanup: created.cleanup,
          patDigest: incomingPat ? hashPat(incomingPat) : undefined,
          openResponses: 0,
          lastActive: Date.now(),
          cleanedUp: false,
        };

        await created.server.connect(transport);
        if (draining) {
          await finalizeSession(entry);
          sendJsonRpcError(
            res,
            503,
            -32000,
            'Service Unavailable: server is shutting down',
          );
          return;
        }
        trackSessionResponse(entry, res);
        await transport.handleRequest(req, res, parsed.body);

        if (!transport.sessionId || draining) {
          await finalizeSession(entry);
        }
      } catch (error) {
        if (entry) {
          await finalizeSession(entry);
        } else {
          eventStore.clear();
        }
        throw error;
      } finally {
        pendingSessions = Math.max(0, pendingSessions - 1);
      }
      return;
    }

    const { method, sessionId: incomingSessionId } = headerDecision;
    const entry = sessions.get(incomingSessionId);
    if (!entry) {
      sendJsonRpcError(res, 404, -32001, 'Session not found');
      return;
    }

    const patBinding = verifySessionPatBinding(
      config.allowPerRequestPat,
      entry.patDigest,
      incomingPat,
    );
    if (!patBinding.ok) {
      sendJsonRpcErrorSpec(res, patBinding.error);
      return;
    }

    if (method === 'DELETE') {
      try {
        await entry.transport.handleRequest(req, res);
      } finally {
        if (!sessions.has(incomingSessionId)) {
          await finalizeSession(entry, { skipTransportClose: true });
        }
      }
      return;
    }

    if (method === 'GET') {
      trackSessionResponse(entry, res);
      await entry.transport.handleRequest(req, res);
      return;
    }

    // Stateful POST with existing Mcp-Session-Id:
    // Mark the session active BEFORE awaiting body upload so the idle reaper
    // cannot reap this session mid-upload.
    trackSessionResponse(entry, res);

    const bodyResult = await readBoundedBody(req, MAX_MCP_BODY_BYTES);
    if (!bodyResult.ok) {
      sendJsonRpcError(res, bodyResult.status, -32000, bodyResult.reason, {
        Connection: 'close',
      });
      return;
    }

    const guardError = evaluatePostBodySessionGuard({
      draining,
      entryCleanedUp: entry.cleanedUp,
      sessionStillExists: sessions.has(incomingSessionId),
    });
    if (guardError) {
      sendJsonRpcErrorSpec(res, guardError);
      return;
    }

    const parsed = parseJsonRpcRequestBody(
      req.headers['content-type'],
      bodyResult.text,
    );
    if (!parsed.ok) {
      sendJsonRpcErrorSpec(res, parsed.error);
      return;
    }

    await entry.transport.handleRequest(req, res, parsed.body);
  }

  async function handleMcpRoute(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    // 1. DNS rebinding / Host & Origin protection BEFORE reading body
    const securityResult = validateHostAndOrigin(req, {
      allowedHosts: options.allowedHosts,
      allowedOrigins: options.allowedOrigins,
    });
    if (!securityResult.ok) {
      sendJsonRpcError(
        res,
        securityResult.status,
        -32000,
        securityResult.reason,
        { Connection: 'close' },
      );
      return;
    }

    // 2. Per-IP sliding-window rate limits & auth-failure lockout BEFORE auth/body read
    // Uses socket remoteAddress by default; only consults X-Forwarded-For when
    // the immediate peer is an operator-declared trusted proxy.
    const clientKey = resolveClientRateLimitKey(req, trustedProxySet);
    const authLockout = mcpAuthFailLimiter.check(clientKey);
    if (!authLockout.allowed) {
      sendJsonRpcError(
        res,
        429,
        -32000,
        'Too Many Requests: authentication failure limit reached',
        { 'Retry-After': String(authLockout.retryAfterSeconds) },
      );
      return;
    }

    const rateLimit = mcpRequestLimiter.consume(clientKey);
    if (!rateLimit.allowed) {
      sendJsonRpcError(
        res,
        429,
        -32000,
        'Too Many Requests: MCP request rate limit exceeded',
        { 'Retry-After': String(rateLimit.retryAfterSeconds) },
      );
      return;
    }

    // 3a. Per-user authentication (entra-obo) BEFORE reading body
    let caller: RequestCaller | undefined;
    if (authenticateRequest) {
      // Token validation and the OBO exchange call Entra, so they count
      // against the stateless concurrency limit like the request itself.
      if (activeStatelessRequests >= config.maxConcurrentStatelessRequests) {
        sendJsonRpcError(
          res,
          503,
          -32000,
          'Service Unavailable: concurrent stateless request limit reached',
        );
        return;
      }
      activeStatelessRequests += 1;
      let authResult: EntraRequestAuthResult;
      try {
        authResult = await authenticateRequest(req);
      } finally {
        activeStatelessRequests -= 1;
      }
      if (!authResult.ok) {
        if (authResult.countsAsAuthFailure) {
          mcpAuthFailLimiter.record(clientKey);
          // Shows operators which peer the lockout is keyed on: if every caller
          // shares one ingress address, set --trusted-proxies to its range.
          logDebug(
            `MCP auth failure: client key=${clientKey} peer=${req.socket.remoteAddress ?? 'unknown'}`,
          );
        }
        const wwwAuthenticate =
          config.oauthProtectedResource && authResult.status === 401
            ? formatBearerChallengeWithResourceMetadata(
                authResult.wwwAuthenticate,
                buildOAuthResourceMetadataUrl(resolvePublicOrigin(req)),
              )
            : authResult.wwwAuthenticate;
        sendJsonRpcError(
          res,
          authResult.status,
          -32000,
          authResult.reason,
          wwwAuthenticate ? { 'WWW-Authenticate': wwwAuthenticate } : undefined,
        );
        return;
      }
      caller = {
        authProvider: authResult.authProvider,
        user: authResult.user,
        ...(authResult.tokenExpiresAt !== undefined
          ? { tokenExpiresAt: authResult.tokenExpiresAt }
          : {}),
      };
      // The caller may have gone away while Entra was being called; its body
      // events have already fired, so reading it would never settle.
      if (req.destroyed) {
        return;
      }
    }

    // 3. Bearer / X-API-Key authentication BEFORE reading body
    if (config.authToken && !verifyHttpBearerAuth(req, config.authToken)) {
      mcpAuthFailLimiter.record(clientKey);
      sendJsonRpcError(res, 401, -32000, 'Unauthorized', {
        'WWW-Authenticate': 'Bearer',
      });
      return;
    }

    // 4. Per-request PAT extraction & fail-closed requirement BEFORE reading body
    const patDecision = evaluatePerRequestPat(
      req.headers['x-azure-devops-pat'],
      {
        allowPerRequestPat: config.allowPerRequestPat,
        requirePerRequestPat: config.requirePerRequestPat,
      },
    );
    if (!patDecision.ok) {
      sendJsonRpcErrorSpec(res, patDecision.error);
      return;
    }

    // 5. Reject new work while draining
    if (draining) {
      sendJsonRpcError(res, 503, -32000, 'Server is shutting down');
      return;
    }

    if (config.mode === 'stateless') {
      await handleStatelessMcp(req, res, patDecision.pat, caller);
    } else {
      await handleStatefulMcp(req, res, patDecision.pat);
    }
  }

  function guardHealthEndpoint(
    req: IncomingMessage,
    res: ServerResponse,
  ): boolean {
    const securityResult = validateHostAndOrigin(req, {
      allowedHosts: options.allowedHosts,
      allowedOrigins: options.allowedOrigins,
    });
    if (!securityResult.ok) {
      sendJson(
        res,
        securityResult.status,
        { error: securityResult.reason },
        { Connection: 'close' },
      );
      return false;
    }

    const clientKey = resolveClientRateLimitKey(req, trustedProxySet);
    const rateLimit = healthRequestLimiter.consume(clientKey);
    if (!rateLimit.allowed) {
      sendJson(
        res,
        429,
        { error: 'Too Many Requests: health endpoint rate limit exceeded' },
        { 'Retry-After': String(rateLimit.retryAfterSeconds) },
      );
      return false;
    }

    return true;
  }

  async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const route = classifyHttpRoute(req.url, req.method, config.httpPath);

    if (route.kind === 'healthz' || route.kind === 'readyz') {
      if (!guardHealthEndpoint(req, res)) {
        return;
      }
      sendJsonSpec(
        res,
        evaluateHealthEndpointResponse(route.kind, route.method, {
          anonymous: config.hasAuthenticateRequest,
          version: config.version,
          mode: config.mode,
          activeSessions: sessions.size,
          draining,
        }),
      );
      return;
    }

    if (route.kind === 'oauth-protected-resource') {
      if (!config.oauthProtectedResource) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }
      if (!guardHealthEndpoint(req, res)) {
        return;
      }
      sendJsonSpec(
        res,
        evaluateOAuthProtectedResourceResponse(
          route.method,
          resolvePublicOrigin(req),
          config.httpPath,
          config.oauthProtectedResource,
        ),
      );
      return;
    }

    if (route.kind === 'webhook') {
      await handleWebhookRoute(req, res);
      return;
    }

    if (route.kind === 'mcp') {
      await handleMcpRoute(req, res);
      return;
    }

    sendJson(res, 404, { error: 'Not Found' });
  }

  const httpServer = createHttpServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      const safeMessage = redactSecrets(
        error instanceof Error ? error.message : String(error),
      );
      logError(`HTTP request error: ${safeMessage}`);
      if (!res.headersSent && !res.writableEnded) {
        sendJsonRpcError(res, 500, -32603, 'Internal server error');
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      httpServer.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      httpServer.off('error', onError);
      resolve();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(config.port, config.host);
  });

  const address = httpServer.address();
  boundPort =
    address && typeof address === 'object' ? address.port : config.port;
  const url = formatListenUrl(config.host, boundPort, config.httpPath);

  if (config.mode === 'stateful') {
    reaperTimer = setInterval(() => {
      void reapIdleSessions();
    }, config.reaperIntervalMs);
    reaperTimer.unref();
  }

  logInfo(
    `Azure DevOps MCP Server listening on ${url} (mode=${config.mode}, jsonResponse=${config.enableJsonResponse})`,
  );

  const close = (): Promise<void> => {
    if (closePromise) {
      return closePromise;
    }

    closePromise = (async () => {
      draining = true;
      if (reaperTimer) {
        clearInterval(reaperTimer);
      }

      const sessionEntries = Array.from(sessions.values());
      const statelessCleanups = Array.from(activeStatelessCleanups);
      await Promise.allSettled([
        ...sessionEntries.map((entry) => finalizeSession(entry)),
        ...statelessCleanups.map((cleanupFn) => cleanupFn()),
      ]);

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(drainTimer);
          resolve();
        };

        const drainTimer = setTimeout(() => {
          httpServer.closeAllConnections();
          finish();
        }, config.shutdownDrainMs);
        drainTimer.unref();

        httpServer.close(() => {
          finish();
        });
        httpServer.closeIdleConnections();
      });

      options.createServer.clearCaches?.();
      webhookRequestLimiter.clear();
      webhookAuthFailLimiter.clear();
      mcpRequestLimiter.clear();
      mcpAuthFailLimiter.clear();
      healthRequestLimiter.clear();
    })();

    return closePromise;
  };

  return {
    server: httpServer,
    port: boundPort,
    url,
    close,
  };
}
