import { createHash, timingSafeEqual } from 'node:crypto';
import { AzureDevOpsValidationError } from '../shared/errors/azure-devops-errors.ts';

export type StreamableHttpMode = 'stateful' | 'stateless';

export interface HttpJsonResponseSpec {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface HttpJsonRpcErrorSpec {
  readonly status: number;
  readonly code: number;
  readonly message: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface OAuthProtectedResourceConfig {
  readonly authorizationServers: readonly string[];
  readonly scopesSupported: readonly string[];
}

export interface OAuthProtectedResourceMetadata {
  readonly resource: string;
  readonly authorization_servers: readonly string[];
  readonly scopes_supported: readonly string[];
  readonly bearer_methods_supported: readonly ['header'];
}

export interface ResolveRequestOriginInput {
  readonly hostHeader: string | readonly string[] | undefined;
  readonly forwardedProtoHeader?: string | readonly string[] | undefined;
  readonly isFromTrustedProxy: boolean;
  readonly fallbackHost: string;
  readonly fallbackPort: number;
}

export interface HttpTransportConfigInput {
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly path?: string | undefined;
  readonly mode?: StreamableHttpMode | undefined;
  readonly enableJsonResponse?: boolean | undefined;
  readonly authToken?: string | undefined;
  readonly allowPerRequestPat?: boolean | undefined;
  readonly requirePerRequestPat?: boolean | undefined;
  readonly authenticateRequest?: unknown;
  readonly oauthProtectedResource?: OAuthProtectedResourceConfig | undefined;
  readonly allowUnauthenticated?: boolean | undefined;
  readonly maxSessions?: number | undefined;
  readonly maxConcurrentStatelessRequests?: number | undefined;
  readonly sessionIdleTimeoutMs?: number | undefined;
  readonly shutdownDrainMs?: number | undefined;
  readonly webhookSecret?: string | undefined;
  readonly webhookRateLimitPerMinute?: number | undefined;
  readonly webhookAuthFailLimitPerMinute?: number | undefined;
  readonly webhookRateLimitWindowMs?: number | undefined;
  readonly mcpRateLimitPerMinute?: number | undefined;
  readonly mcpAuthFailLimitPerMinute?: number | undefined;
  readonly mcpRateLimitWindowMs?: number | undefined;
  readonly healthRateLimitPerMinute?: number | undefined;
  readonly maxTrackedRateLimitKeys?: number | undefined;
  readonly version: string;
}

export interface ResolvedHttpTransportConfig {
  readonly host: string;
  readonly port: number;
  readonly httpPath: string;
  readonly mode: StreamableHttpMode;
  readonly enableJsonResponse: boolean;
  readonly authToken: string | undefined;
  readonly allowPerRequestPat: boolean;
  readonly requirePerRequestPat: boolean;
  readonly hasAuthenticateRequest: boolean;
  readonly oauthProtectedResource: OAuthProtectedResourceConfig | undefined;
  readonly allowUnauthenticated: boolean;
  readonly maxSessions: number;
  readonly maxConcurrentStatelessRequests: number;
  readonly sessionIdleTimeoutMs: number;
  readonly shutdownDrainMs: number;
  readonly reaperIntervalMs: number;
  readonly webhookSecret: string | undefined;
  readonly webhookRateLimitPerMinute: number;
  readonly webhookAuthFailLimitPerMinute: number;
  readonly webhookRateLimitWindowMs: number;
  readonly mcpRateLimitPerMinute: number;
  readonly mcpAuthFailLimitPerMinute: number;
  readonly mcpRateLimitWindowMs: number;
  readonly healthRateLimitPerMinute: number;
  readonly maxTrackedRateLimitKeys: number;
  readonly version: string;
}

export type HttpRouteKind =
  | 'healthz'
  | 'readyz'
  | 'webhook'
  | 'oauth-protected-resource'
  | 'mcp'
  | 'not-found';

export interface ClassifiedHttpRoute {
  readonly kind: HttpRouteKind;
  readonly pathname: string;
  readonly method: string;
}

export interface HealthEndpointState {
  readonly anonymous: boolean;
  readonly version: string;
  readonly mode: StreamableHttpMode;
  readonly activeSessions: number;
  readonly draining: boolean;
}

export interface PerRequestPatPolicy {
  readonly allowPerRequestPat: boolean;
  readonly requirePerRequestPat: boolean;
}

export type PerRequestPatDecision =
  | { readonly ok: true; readonly pat: string | undefined }
  | { readonly ok: false; readonly error: HttpJsonRpcErrorSpec };

export type SessionPatBindingDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: HttpJsonRpcErrorSpec };

export interface ParseJsonRpcBodyOptions {
  readonly requireInitialize?: boolean;
}

export type ParseJsonRpcBodyResult =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly error: HttpJsonRpcErrorSpec };

export type StatefulMcpMethod = 'GET' | 'POST' | 'DELETE';

export type StatefulMcpHeaderDecision =
  | { readonly kind: 'error'; readonly error: HttpJsonRpcErrorSpec }
  | { readonly kind: 'initialize' }
  | {
      readonly kind: 'session';
      readonly method: StatefulMcpMethod;
      readonly sessionId: string;
    };

export interface PostBodySessionGuardInput {
  readonly draining: boolean;
  readonly entryCleanedUp: boolean;
  readonly sessionStillExists: boolean;
}

export interface IdleSessionCandidate {
  readonly sessionId: string;
  readonly openResponses: number;
  readonly lastActive: number;
}

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 3000;
export const DEFAULT_PATH = '/mcp';
export const DEFAULT_MAX_SESSIONS = 100;
export const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_SHUTDOWN_DRAIN_MS = 10_000;
export const DEFAULT_WEBHOOK_RATE_LIMIT_PER_MINUTE = 120;
export const DEFAULT_WEBHOOK_AUTH_FAIL_LIMIT_PER_MINUTE = 20;
export const DEFAULT_WEBHOOK_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_MCP_RATE_LIMIT_PER_MINUTE = 600;
export const DEFAULT_MCP_AUTH_FAIL_LIMIT_PER_MINUTE = 20;
export const DEFAULT_MCP_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_HEALTH_RATE_LIMIT_PER_MINUTE = 600;
export const DEFAULT_MAX_TRACKED_RATE_LIMIT_KEYS = 1_024;
export const WEBHOOK_PATH = '/webhooks/ado';
export const HEALTHZ_PATH = '/healthz';
export const READYZ_PATH = '/readyz';
export const OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH =
  '/.well-known/oauth-protected-resource';

export function normalizeHttpPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return DEFAULT_PATH;
  }
  let normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  for (;;) {
    let end = normalized.length;
    while (end > 1 && normalized.charCodeAt(end - 1) === 47) {
      end -= 1;
    }
    const next = normalized.slice(0, end).trimEnd();
    if (next === normalized) {
      return normalized || '/';
    }
    normalized = next.length === 0 ? '/' : next;
  }
}

export function formatHostForUrl(host: string): string {
  const trimmed = host.trim();
  if (trimmed.includes(':') && !trimmed.startsWith('[')) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

export function formatListenUrl(
  host: string,
  port: number,
  httpPath: string,
): string {
  return `http://${formatHostForUrl(host)}:${port}${normalizeHttpPath(httpPath)}`;
}

export function isJsonContentType(
  contentType: string | readonly string[] | undefined,
): boolean {
  if (typeof contentType !== 'string') {
    return false;
  }
  const essence = (contentType.split(';', 1)[0] ?? '').trim().toLowerCase();
  return essence === 'application/json';
}

export function getRequestPathname(rawUrl: string | undefined): string {
  try {
    return new URL(rawUrl ?? '/', 'http://localhost').pathname;
  } catch {
    return '/';
  }
}

export function isInitializePayload(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return false;
  }
  return 'method' in body && body.method === 'initialize';
}

interface NumericTransportOptions {
  readonly port: number;
  readonly maxSessions: number;
  readonly maxConcurrentStatelessRequests: number;
  readonly sessionIdleTimeoutMs: number;
  readonly shutdownDrainMs: number;
  readonly webhookRateLimitPerMinute: number;
  readonly webhookAuthFailLimitPerMinute: number;
  readonly webhookRateLimitWindowMs: number;
  readonly mcpRateLimitPerMinute: number;
  readonly mcpAuthFailLimitPerMinute: number;
  readonly mcpRateLimitWindowMs: number;
  readonly healthRateLimitPerMinute: number;
  readonly maxTrackedRateLimitKeys: number;
}

function validateNumericOptions(opts: NumericTransportOptions): void {
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new AzureDevOpsValidationError(
      `Invalid HTTP port "${opts.port}". Port must be an integer between 0 and 65535.`,
    );
  }
  if (!Number.isInteger(opts.maxSessions) || opts.maxSessions < 1) {
    throw new AzureDevOpsValidationError(
      `Invalid maxSessions "${opts.maxSessions}". Must be an integer >= 1.`,
    );
  }
  if (
    !Number.isInteger(opts.maxConcurrentStatelessRequests) ||
    opts.maxConcurrentStatelessRequests < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid maxConcurrentStatelessRequests "${opts.maxConcurrentStatelessRequests}". Must be an integer >= 1.`,
    );
  }
  if (
    !Number.isFinite(opts.sessionIdleTimeoutMs) ||
    opts.sessionIdleTimeoutMs < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid sessionIdleTimeoutMs "${opts.sessionIdleTimeoutMs}". Must be > 0.`,
    );
  }
  if (!Number.isFinite(opts.shutdownDrainMs) || opts.shutdownDrainMs < 0) {
    throw new AzureDevOpsValidationError(
      `Invalid shutdownDrainMs "${opts.shutdownDrainMs}". Must be >= 0.`,
    );
  }
  if (
    !Number.isInteger(opts.webhookRateLimitPerMinute) ||
    opts.webhookRateLimitPerMinute < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid webhookRateLimitPerMinute "${opts.webhookRateLimitPerMinute}". Must be an integer >= 1.`,
    );
  }
  if (
    !Number.isInteger(opts.webhookAuthFailLimitPerMinute) ||
    opts.webhookAuthFailLimitPerMinute < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid webhookAuthFailLimitPerMinute "${opts.webhookAuthFailLimitPerMinute}". Must be an integer >= 1.`,
    );
  }
  if (
    !Number.isFinite(opts.webhookRateLimitWindowMs) ||
    opts.webhookRateLimitWindowMs < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid webhookRateLimitWindowMs "${opts.webhookRateLimitWindowMs}". Must be > 0.`,
    );
  }
  if (
    !Number.isInteger(opts.mcpRateLimitPerMinute) ||
    opts.mcpRateLimitPerMinute < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid mcpRateLimitPerMinute "${opts.mcpRateLimitPerMinute}". Must be an integer >= 1.`,
    );
  }
  if (
    !Number.isInteger(opts.mcpAuthFailLimitPerMinute) ||
    opts.mcpAuthFailLimitPerMinute < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid mcpAuthFailLimitPerMinute "${opts.mcpAuthFailLimitPerMinute}". Must be an integer >= 1.`,
    );
  }
  if (
    !Number.isFinite(opts.mcpRateLimitWindowMs) ||
    opts.mcpRateLimitWindowMs < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid mcpRateLimitWindowMs "${opts.mcpRateLimitWindowMs}". Must be > 0.`,
    );
  }
  if (
    !Number.isInteger(opts.healthRateLimitPerMinute) ||
    opts.healthRateLimitPerMinute < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid healthRateLimitPerMinute "${opts.healthRateLimitPerMinute}". Must be an integer >= 1.`,
    );
  }
  if (
    !Number.isInteger(opts.maxTrackedRateLimitKeys) ||
    opts.maxTrackedRateLimitKeys < 1
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid maxTrackedRateLimitKeys "${opts.maxTrackedRateLimitKeys}". Must be an integer >= 1.`,
    );
  }
}

function hasControlCharsOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

function validateOAuthProtectedResourceConfig(
  input: OAuthProtectedResourceConfig,
): OAuthProtectedResourceConfig {
  const authorizationServerSet = new Set<string>();
  for (const rawServer of input.authorizationServers) {
    const trimmed = rawServer.trim();
    if (!trimmed || hasControlCharsOrWhitespace(trimmed)) {
      throw new AzureDevOpsValidationError(
        `Invalid OAuth authorization server URL "${rawServer}".`,
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new AzureDevOpsValidationError(
        `Invalid OAuth authorization server URL "${rawServer}".`,
      );
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new AzureDevOpsValidationError(
        `Invalid OAuth authorization server URL "${rawServer}". Must use https or http.`,
      );
    }
    authorizationServerSet.add(trimmed);
  }
  const authorizationServers = [...authorizationServerSet];
  if (authorizationServers.length === 0) {
    throw new AzureDevOpsValidationError(
      'OAuth protected resource metadata requires at least one authorization server URL.',
    );
  }

  const scopesSupportedSet = new Set<string>();
  for (const rawScope of input.scopesSupported) {
    const trimmed = rawScope.trim();
    if (!trimmed || hasControlCharsOrWhitespace(trimmed)) {
      throw new AzureDevOpsValidationError(
        `Invalid OAuth scope "${rawScope}".`,
      );
    }
    scopesSupportedSet.add(trimmed);
  }
  const scopesSupported = [...scopesSupportedSet];
  if (scopesSupported.length === 0) {
    throw new AzureDevOpsValidationError(
      'OAuth protected resource metadata requires at least one supported scope.',
    );
  }

  return {
    authorizationServers,
    scopesSupported,
  };
}

export function resolveHttpTransportConfig(
  options: HttpTransportConfigInput,
): ResolvedHttpTransportConfig {
  const host = options.host?.trim() || DEFAULT_HOST;
  const port = options.port ?? DEFAULT_PORT;
  const httpPath = normalizeHttpPath(options.path ?? DEFAULT_PATH);
  const mode: StreamableHttpMode = options.mode ?? 'stateful';
  const enableJsonResponse = options.enableJsonResponse ?? false;
  const authToken = options.authToken?.trim() || undefined;
  const allowPerRequestPat = options.allowPerRequestPat ?? false;
  const requirePerRequestPat =
    allowPerRequestPat && (options.requirePerRequestPat ?? false);
  const hasAuthenticateRequest = Boolean(options.authenticateRequest);
  const allowUnauthenticated = options.allowUnauthenticated ?? false;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const maxConcurrentStatelessRequests =
    options.maxConcurrentStatelessRequests ?? maxSessions;
  const sessionIdleTimeoutMs =
    options.sessionIdleTimeoutMs ?? DEFAULT_SESSION_IDLE_TIMEOUT_MS;
  const shutdownDrainMs = options.shutdownDrainMs ?? DEFAULT_SHUTDOWN_DRAIN_MS;
  const webhookSecret = options.webhookSecret?.trim() || undefined;
  const webhookRateLimitPerMinute =
    options.webhookRateLimitPerMinute ?? DEFAULT_WEBHOOK_RATE_LIMIT_PER_MINUTE;
  const webhookAuthFailLimitPerMinute =
    options.webhookAuthFailLimitPerMinute ??
    DEFAULT_WEBHOOK_AUTH_FAIL_LIMIT_PER_MINUTE;
  const webhookRateLimitWindowMs =
    options.webhookRateLimitWindowMs ?? DEFAULT_WEBHOOK_RATE_LIMIT_WINDOW_MS;
  const mcpRateLimitPerMinute =
    options.mcpRateLimitPerMinute ?? DEFAULT_MCP_RATE_LIMIT_PER_MINUTE;
  const mcpAuthFailLimitPerMinute =
    options.mcpAuthFailLimitPerMinute ?? DEFAULT_MCP_AUTH_FAIL_LIMIT_PER_MINUTE;
  const mcpRateLimitWindowMs =
    options.mcpRateLimitWindowMs ?? DEFAULT_MCP_RATE_LIMIT_WINDOW_MS;
  const healthRateLimitPerMinute =
    options.healthRateLimitPerMinute ?? DEFAULT_HEALTH_RATE_LIMIT_PER_MINUTE;
  const maxTrackedRateLimitKeys =
    options.maxTrackedRateLimitKeys ?? DEFAULT_MAX_TRACKED_RATE_LIMIT_KEYS;
  const version = options.version;

  validateNumericOptions({
    port,
    maxSessions,
    maxConcurrentStatelessRequests,
    sessionIdleTimeoutMs,
    shutdownDrainMs,
    webhookRateLimitPerMinute,
    webhookAuthFailLimitPerMinute,
    webhookRateLimitWindowMs,
    mcpRateLimitPerMinute,
    mcpAuthFailLimitPerMinute,
    mcpRateLimitWindowMs,
    healthRateLimitPerMinute,
    maxTrackedRateLimitKeys,
  });

  if (hasAuthenticateRequest) {
    if (mode !== 'stateless') {
      throw new AzureDevOpsValidationError(
        "Per-user (entra-obo) authentication requires --http-mode stateless: a stateful session would pin the first request's user token past its expiry",
      );
    }
    if (authToken || allowPerRequestPat) {
      throw new AzureDevOpsValidationError(
        'Per-user (entra-obo) authentication cannot be combined with --http-auth-token or per-request PATs',
      );
    }
  }

  let oauthProtectedResource: OAuthProtectedResourceConfig | undefined;
  if (options.oauthProtectedResource !== undefined) {
    if (!hasAuthenticateRequest) {
      throw new AzureDevOpsValidationError(
        'OAuth protected resource metadata requires per-user (entra-obo) authentication.',
      );
    }
    oauthProtectedResource = validateOAuthProtectedResourceConfig(
      options.oauthProtectedResource,
    );
  }

  const reaperIntervalMs = Math.min(
    Math.max(Math.floor(sessionIdleTimeoutMs / 4), 1000),
    60_000,
  );

  return {
    host,
    port,
    httpPath,
    mode,
    enableJsonResponse,
    authToken,
    allowPerRequestPat,
    requirePerRequestPat,
    hasAuthenticateRequest,
    oauthProtectedResource,
    allowUnauthenticated,
    maxSessions,
    maxConcurrentStatelessRequests,
    sessionIdleTimeoutMs,
    shutdownDrainMs,
    reaperIntervalMs,
    webhookSecret,
    webhookRateLimitPerMinute,
    webhookAuthFailLimitPerMinute,
    webhookRateLimitWindowMs,
    mcpRateLimitPerMinute,
    mcpAuthFailLimitPerMinute,
    mcpRateLimitWindowMs,
    healthRateLimitPerMinute,
    maxTrackedRateLimitKeys,
    version,
  };
}

export function classifyHttpRoute(
  rawUrl: string | undefined,
  rawMethod: string | undefined,
  mcpPath: string,
): ClassifiedHttpRoute {
  const pathname = getRequestPathname(rawUrl);
  const method = (rawMethod ?? 'GET').toUpperCase();

  if (pathname === HEALTHZ_PATH) {
    return { kind: 'healthz', pathname, method };
  }
  if (pathname === READYZ_PATH) {
    return { kind: 'readyz', pathname, method };
  }
  if (pathname === WEBHOOK_PATH) {
    return { kind: 'webhook', pathname, method };
  }
  const normalizedMcpPath = normalizeHttpPath(mcpPath);
  if (
    pathname === OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH ||
    (normalizedMcpPath !== '/' &&
      pathname ===
        `${OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH}${normalizedMcpPath}`)
  ) {
    return { kind: 'oauth-protected-resource', pathname, method };
  }
  if (pathname === mcpPath) {
    return { kind: 'mcp', pathname, method };
  }
  return { kind: 'not-found', pathname, method };
}

/**
 * Resolve the canonical public `scheme://host[:port]` origin for an incoming
 * HTTP request. Only honors `X-Forwarded-Proto` when the immediate peer is an
 * operator-declared trusted reverse proxy.
 */
export function resolveRequestOrigin(input: ResolveRequestOriginInput): string {
  let scheme: 'http' | 'https' = 'http';
  if (input.isFromTrustedProxy && input.forwardedProtoHeader !== undefined) {
    const rawProto: unknown = Array.isArray(input.forwardedProtoHeader)
      ? input.forwardedProtoHeader[0]
      : input.forwardedProtoHeader;
    if (typeof rawProto === 'string') {
      const firstProto = (rawProto.split(',', 1)[0] ?? '').trim().toLowerCase();
      if (firstProto === 'https' || firstProto === 'http') {
        scheme = firstProto;
      }
    }
  }

  if (typeof input.hostHeader === 'string') {
    const trimmedHost = input.hostHeader.trim();
    if (trimmedHost.length > 0 && !/[\s/@?#\\]/.test(trimmedHost)) {
      const colonCount = (trimmedHost.match(/:/g) ?? []).length;
      const candidate =
        !trimmedHost.startsWith('[') && colonCount > 1
          ? `[${trimmedHost}]`
          : trimmedHost;
      try {
        return new URL(`${scheme}://${candidate}`).origin;
      } catch {
        // Fall through to configured listen host and port.
      }
    }
  }

  const fallbackAuthority = `${formatHostForUrl(input.fallbackHost)}:${input.fallbackPort}`;
  return new URL(`${scheme}://${fallbackAuthority}`).origin;
}

export function buildOAuthResourceMetadataUrl(origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}${OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH}`;
}

export function buildOAuthProtectedResourceMetadata(
  origin: string,
  httpPath: string,
  config: OAuthProtectedResourceConfig,
): OAuthProtectedResourceMetadata {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const normalizedPath = normalizeHttpPath(httpPath);
  const resource =
    normalizedPath === '/' ? cleanOrigin : `${cleanOrigin}${normalizedPath}`;
  return {
    resource,
    authorization_servers: [...config.authorizationServers],
    scopes_supported: [...config.scopesSupported],
    bearer_methods_supported: ['header'],
  };
}

export function evaluateOAuthProtectedResourceResponse(
  method: string,
  origin: string,
  httpPath: string,
  config: OAuthProtectedResourceConfig | undefined,
): HttpJsonResponseSpec {
  if (!config) {
    return {
      status: 404,
      body: { error: 'Not Found' },
    };
  }
  if (method.toUpperCase() !== 'GET') {
    return {
      status: 405,
      body: { error: 'Method Not Allowed' },
      headers: { Allow: 'GET' },
    };
  }
  return {
    status: 200,
    body: buildOAuthProtectedResourceMetadata(origin, httpPath, config),
    headers: { 'Cache-Control': 'no-store' },
  };
}

function escapeQuotedStringValue(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }
    const ch = value[i];
    if (ch === '\\' || ch === '"') {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Append RFC 9728 `resource_metadata="<url>"` to an HTTP `WWW-Authenticate`
 * Bearer challenge without duplicating it or corrupting non-Bearer schemes.
 */
export function formatBearerChallengeWithResourceMetadata(
  existingChallenge: string | undefined,
  resourceMetadataUrl: string,
): string {
  const metadataParam = `resource_metadata="${escapeQuotedStringValue(resourceMetadataUrl)}"`;
  const trimmed = existingChallenge?.trim() ?? '';
  if (trimmed.length === 0) {
    return `Bearer ${metadataParam}`;
  }
  if (!/^Bearer(?:\s|$)/i.test(trimmed)) {
    return trimmed;
  }
  if (/(?:^|[\s,])resource_metadata=/i.test(trimmed)) {
    return trimmed;
  }
  const rest = trimmed.slice(6).trim();
  return rest.length === 0
    ? `Bearer ${metadataParam}`
    : `Bearer ${rest}, ${metadataParam}`;
}

export function evaluateHealthEndpointResponse(
  route: 'healthz' | 'readyz',
  method: string,
  state: HealthEndpointState,
): HttpJsonResponseSpec {
  if (method.toUpperCase() !== 'GET') {
    return {
      status: 405,
      body: { error: 'Method Not Allowed' },
      headers: { Allow: 'GET' },
    };
  }

  if (route === 'healthz') {
    return {
      status: 200,
      body: state.anonymous
        ? { status: 'ok' }
        : { status: 'ok', version: state.version },
    };
  }

  if (state.draining) {
    return {
      status: 503,
      body: state.anonymous
        ? { status: 'draining' }
        : {
            status: 'draining',
            mode: state.mode,
            activeSessions: state.activeSessions,
          },
      headers: { Connection: 'close' },
    };
  }

  return {
    status: 200,
    body: state.anonymous
      ? { status: 'ready' }
      : {
          status: 'ready',
          mode: state.mode,
          activeSessions: state.activeSessions,
        },
  };
}

export function evaluatePerRequestPat(
  patHeader: string | readonly string[] | undefined,
  policy: PerRequestPatPolicy,
): PerRequestPatDecision {
  if (!policy.allowPerRequestPat) {
    return { ok: true, pat: undefined };
  }
  if (Array.isArray(patHeader)) {
    return {
      ok: false,
      error: {
        status: 401,
        code: -32000,
        message:
          'Unauthorized: Duplicate X-Azure-DevOps-PAT headers are not allowed',
      },
    };
  }
  const pat =
    typeof patHeader === 'string' && patHeader.trim().length > 0
      ? patHeader.trim()
      : undefined;
  if (policy.requirePerRequestPat && pat === undefined) {
    return {
      ok: false,
      error: {
        status: 401,
        code: -32000,
        message: 'Unauthorized: X-Azure-DevOps-PAT header is required',
      },
    };
  }
  return { ok: true, pat };
}

export function hashPat(pat: string): Buffer {
  return createHash('sha256').update(pat, 'utf8').digest();
}

export function verifySessionPatBinding(
  allowPerRequestPat: boolean,
  boundDigest: Buffer | undefined,
  incomingPat: string | undefined,
): SessionPatBindingDecision {
  if (!allowPerRequestPat) {
    return { ok: true };
  }
  let matches: boolean;
  if (boundDigest === undefined) {
    matches = incomingPat === undefined;
  } else if (incomingPat === undefined) {
    matches = false;
  } else {
    const incomingDigest = hashPat(incomingPat);
    matches =
      incomingDigest.length === boundDigest.length &&
      timingSafeEqual(incomingDigest, boundDigest);
  }
  if (!matches) {
    return {
      ok: false,
      error: {
        status: 401,
        code: -32000,
        message:
          'Unauthorized: X-Azure-DevOps-PAT does not match session credential',
      },
    };
  }
  return { ok: true };
}

export function parseJsonRpcRequestBody(
  contentType: string | readonly string[] | undefined,
  rawText: string,
  options: ParseJsonRpcBodyOptions = {},
): ParseJsonRpcBodyResult {
  if (!isJsonContentType(contentType)) {
    return {
      ok: false,
      error: {
        status: 415,
        code: -32000,
        message:
          'Unsupported Media Type: Content-Type must be application/json',
      },
    };
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      error: {
        status: 400,
        code: -32700,
        message: 'Parse error: Invalid JSON',
      },
    };
  }

  if (options.requireInitialize && !isInitializePayload(parsedBody)) {
    return {
      ok: false,
      error: {
        status: 400,
        code: -32000,
        message: 'Bad Request: Mcp-Session-Id header is required',
      },
    };
  }

  return { ok: true, body: parsedBody };
}

export function classifyStatefulMcpRequest(
  rawMethod: string | undefined,
  sessionIdHeader: string | readonly string[] | undefined,
): StatefulMcpHeaderDecision {
  const method = (rawMethod ?? 'GET').toUpperCase();
  if (method !== 'POST' && method !== 'GET' && method !== 'DELETE') {
    return {
      kind: 'error',
      error: {
        status: 405,
        code: -32000,
        message: 'Method not allowed.',
        headers: { Allow: 'GET, POST, DELETE' },
      },
    };
  }

  if (Array.isArray(sessionIdHeader)) {
    return {
      kind: 'error',
      error: {
        status: 400,
        code: -32000,
        message:
          'Bad Request: Duplicate Mcp-Session-Id headers are not allowed',
      },
    };
  }

  const sessionId =
    typeof sessionIdHeader === 'string' && sessionIdHeader.trim().length > 0
      ? sessionIdHeader.trim()
      : undefined;

  if (!sessionId) {
    if (method !== 'POST') {
      return {
        kind: 'error',
        error: {
          status: 400,
          code: -32000,
          message: 'Bad Request: Mcp-Session-Id header is required',
        },
      };
    }
    return { kind: 'initialize' };
  }

  return { kind: 'session', method, sessionId };
}

export function evaluatePostBodySessionGuard(
  state: PostBodySessionGuardInput,
): HttpJsonRpcErrorSpec | undefined {
  if (state.draining) {
    return {
      status: 503,
      code: -32000,
      message: 'Server is shutting down',
      headers: { Connection: 'close' },
    };
  }
  if (state.entryCleanedUp || !state.sessionStillExists) {
    return {
      status: 404,
      code: -32001,
      message: 'Session not found',
    };
  }
  return undefined;
}

export function selectIdleSessionIds(
  sessions: Iterable<IdleSessionCandidate>,
  nowMs: number,
  idleTimeoutMs: number,
): string[] {
  const cutoff = nowMs - idleTimeoutMs;
  const staleIds: string[] = [];
  for (const entry of sessions) {
    if (entry.openResponses === 0 && entry.lastActive <= cutoff) {
      staleIds.push(entry.sessionId);
    }
  }
  return staleIds;
}
