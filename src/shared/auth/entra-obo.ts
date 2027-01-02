import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { AzureDevOpsValidationError, redactSecrets } from '../errors/index.ts';
import { logDebug, logWarn } from '../logging.ts';
import { AuthenticationMethod, createAuthProvider } from './auth-factory.ts';
import type { AuthProvider, TokenCredentialLike } from './auth-factory.ts';
import {
  SigningKeyServiceError,
  createJwksKeyResolver,
  verifyRs256Jwt,
} from './entra-jwt.ts';
import type { JwtPayload, SigningKeyResolver } from './entra-jwt.ts';

/**
 * Entra ID on-behalf-of (OBO) support for the Streamable HTTP transport.
 *
 * Each MCP request carries the end user's Entra access token (audience = this
 * server's app registration). The token is validated, then exchanged OBO for an
 * Azure DevOps token, so every Azure DevOps call runs as that user: Azure
 * DevOps enforces the user's own permissions and records them in History.
 */

const DEFAULT_REQUIRED_SCOPE = 'Mcp.Invoke';
const ENTRA_AUTHORITY = 'https://login.microsoftonline.com';
const TOKEN_EXCHANGE_SCOPE = 'api://AzureADTokenExchange/.default';
const CLOCK_TOLERANCE_SECONDS = 60;
const MAX_CACHED_PROVIDERS = 1_000;

export interface EntraOboOptions {
  readonly tenantId: string;
  /** Application (client) ID of this server's app registration. */
  readonly clientId: string;
  /** Accepted `aud` values (v1 `api://...` URI and v2 client ID). */
  readonly audiences: readonly string[];
  /** Delegated scope every caller token must carry in `scp`. */
  readonly requiredScope: string;
  readonly clientSecret?: string | undefined;
  readonly clientCertificatePath?: string | undefined;
  /** Client ID of a user-assigned managed identity holding a federated credential on the app. */
  readonly managedIdentityClientId?: string | undefined;
}

export interface VerifiedEntraUser {
  readonly oid: string;
  readonly tid: string;
  /** UPN or preferred_username, for audit logs only — never for authorization. */
  readonly upn?: string | undefined;
}

export type EntraRequestAuthResult =
  | {
      readonly ok: true;
      readonly user: VerifiedEntraUser;
      readonly authProvider: AuthProvider;
      /** Caller access-token expiry timestamp in milliseconds since the epoch. */
      readonly tokenExpiresAt?: number;
    }
  | {
      readonly ok: false;
      readonly status: 401 | 403 | 502;
      readonly reason: string;
      readonly wwwAuthenticate?: string;
      /** True when the failure is the caller's credential (counts toward the auth-failure lockout). */
      readonly countsAsAuthFailure: boolean;
    };

const GUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireGuid(value: string | undefined, name: string): string {
  const trimmed = value?.trim() ?? '';
  if (!GUID_RE.test(trimmed)) {
    throw new AzureDevOpsValidationError(
      `${name} must be a GUID when AZURE_DEVOPS_AUTH_METHOD=entra-obo`,
    );
  }
  return trimmed.toLowerCase();
}

/**
 * Read and validate OBO settings from the environment.
 * Exactly one of client secret, certificate path or managed identity must be set.
 */
export function resolveEntraOboOptions(
  env: NodeJS.ProcessEnv = process.env,
): EntraOboOptions {
  const tenantId = requireGuid(
    env['AZURE_DEVOPS_OBO_TENANT_ID'],
    'AZURE_DEVOPS_OBO_TENANT_ID',
  );
  const clientId = requireGuid(
    env['AZURE_DEVOPS_OBO_CLIENT_ID'],
    'AZURE_DEVOPS_OBO_CLIENT_ID',
  );
  const audience =
    env['AZURE_DEVOPS_OBO_AUDIENCE']?.trim() || `api://${clientId}`;
  const requiredScope =
    env['AZURE_DEVOPS_OBO_REQUIRED_SCOPE']?.trim() || DEFAULT_REQUIRED_SCOPE;

  const clientSecret =
    env['AZURE_DEVOPS_OBO_CLIENT_SECRET']?.trim() || undefined;
  const clientCertificatePath =
    env['AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH']?.trim() || undefined;
  const rawManagedIdentityClientId =
    env['AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID']?.trim() || undefined;
  const managedIdentityClientId = rawManagedIdentityClientId
    ? requireGuid(
        rawManagedIdentityClientId,
        'AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID',
      )
    : undefined;

  const configured = [
    clientSecret,
    clientCertificatePath,
    managedIdentityClientId,
  ].filter((v) => v !== undefined).length;
  if (configured !== 1) {
    throw new AzureDevOpsValidationError(
      'entra-obo needs exactly one app credential: AZURE_DEVOPS_OBO_CLIENT_SECRET, ' +
        'AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH or AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID',
    );
  }

  return {
    tenantId,
    clientId,
    audiences: Array.from(new Set([audience, clientId])),
    requiredScope,
    clientSecret,
    clientCertificatePath,
    managedIdentityClientId,
  };
}

/**
 * Derive RFC 9728 OAuth Protected Resource Metadata configuration from
 * validated Entra ID OBO options so discovery stays in lockstep with JWT validation.
 */
export function buildEntraOboProtectedResourceConfig(
  options: EntraOboOptions,
): {
  readonly authorizationServers: readonly string[];
  readonly scopesSupported: readonly string[];
} {
  return {
    authorizationServers: [`${ENTRA_AUTHORITY}/${options.tenantId}/v2.0`],
    scopesSupported: [`${options.audiences[0]}/${options.requiredScope}`],
  };
}

/** Extract the token from `Authorization: Bearer <token>`; undefined when absent or malformed. */
export function extractBearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== 'string') {
    return undefined;
  }
  const match = /^Bearer[ \t]+(\S+)\s*$/i.exec(header.trim());
  return match?.[1];
}

export interface EntraTokenVerifierDeps {
  /** Key resolver override (tests). Defaults to the tenant's JWKS endpoint. */
  readonly getKey?: SigningKeyResolver;
  /** Clock override in milliseconds since the epoch (tests). */
  readonly now?: () => number;
}

/**
 * Validate an Entra access token issued to this server: signature (tenant
 * JWKS), issuer (v1 or v2 for the configured tenant), audience, expiry, and a
 * delegated (user) token carrying the required scope. App-only tokens are
 * rejected — on-behalf-of needs a user.
 */
export function createEntraUserTokenVerifier(
  options: EntraOboOptions,
  deps: EntraTokenVerifierDeps = {},
): (token: string) => Promise<VerifiedEntraUser> {
  const getKey =
    deps.getKey ??
    createJwksKeyResolver(
      `${ENTRA_AUTHORITY}/${options.tenantId}/discovery/v2.0/keys`,
    );
  const now = deps.now ?? Date.now;
  const issuers = [
    `${ENTRA_AUTHORITY}/${options.tenantId}/v2.0`,
    `https://sts.windows.net/${options.tenantId}/`,
  ];

  return async (token: string): Promise<VerifiedEntraUser> => {
    const payload = await verifyRs256Jwt(token, getKey, {
      issuers,
      audiences: options.audiences,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
      nowSeconds: Math.floor(now() / 1000),
    });
    return assertDelegatedUser(payload, options);
  };
}

function claimString(payload: JwtPayload, name: string): string | undefined {
  const value = payload[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function assertDelegatedUser(
  payload: JwtPayload,
  options: EntraOboOptions,
): VerifiedEntraUser {
  const tid = claimString(payload, 'tid')?.toLowerCase();
  if (tid !== options.tenantId.toLowerCase()) {
    throw new Error('token tenant does not match the configured tenant');
  }
  const oid = claimString(payload, 'oid');
  if (!oid) {
    throw new Error('token has no oid claim');
  }
  if (claimString(payload, 'idtyp') === 'app') {
    throw new Error('app-only tokens are not accepted');
  }
  const scopes = (claimString(payload, 'scp') ?? '').split(' ');
  if (!scopes.includes(options.requiredScope)) {
    throw new Error(
      `token is missing the delegated scope '${options.requiredScope}'`,
    );
  }
  return {
    oid,
    tid,
    upn:
      claimString(payload, 'upn') ?? claimString(payload, 'preferred_username'),
  };
}

export type OboCredentialFactory = (
  userAssertionToken: string,
) => Promise<TokenCredentialLike>;

/** Build OnBehalfOfCredential instances using the one configured app credential. */
export function createOboCredentialFactory(
  options: EntraOboOptions,
): OboCredentialFactory {
  let managedIdentity: TokenCredentialLike | undefined;

  return async (userAssertionToken: string) => {
    const identity = await import('@azure/identity');
    const base = {
      tenantId: options.tenantId,
      clientId: options.clientId,
      userAssertionToken,
    };
    if (options.clientSecret) {
      return new identity.OnBehalfOfCredential({
        ...base,
        clientSecret: options.clientSecret,
      });
    }
    if (options.clientCertificatePath) {
      return new identity.OnBehalfOfCredential({
        ...base,
        certificatePath: options.clientCertificatePath,
      });
    }
    managedIdentity ??= options.managedIdentityClientId
      ? new identity.ManagedIdentityCredential({
          clientId: options.managedIdentityClientId,
        })
      : new identity.ManagedIdentityCredential();
    const mi = managedIdentity;
    return new identity.OnBehalfOfCredential({
      ...base,
      getAssertion: async () => {
        const token = await mi.getToken(TOKEN_EXCHANGE_SCOPE);
        if (!token?.token) {
          throw new Error('managed identity returned no federated assertion');
        }
        return token.token;
      },
    });
  };
}

interface CachedProvider {
  /** In-flight or settled creation, shared by concurrent requests with the same token. */
  readonly provider: Promise<AuthProvider>;
  readonly expiresAt: number;
}

export interface EntraRequestAuthenticatorDeps {
  readonly verifyToken?: (token: string) => Promise<VerifiedEntraUser>;
  readonly createCredential?: OboCredentialFactory;
  readonly now?: () => number;
}

/**
 * Per-request authenticator for the HTTP transport: validates the caller's
 * token, then returns an Azure DevOps AuthProvider bound to that user. The OBO
 * exchange runs here, before any MCP work, so a consent or Conditional Access
 * failure becomes an HTTP 401/403 the client can act on instead of a tool error.
 */
export function createEntraRequestAuthenticator(
  options: EntraOboOptions,
  organizationUrl: string,
  deps: EntraRequestAuthenticatorDeps = {},
): (req: IncomingMessage) => Promise<EntraRequestAuthResult> {
  const verifyToken = deps.verifyToken ?? createEntraUserTokenVerifier(options);
  const createCredential =
    deps.createCredential ?? createOboCredentialFactory(options);
  const now = deps.now ?? Date.now;
  // ponytail: in-process Map keyed by user-token hash, capped at 1k entries.
  // Each replica exchanges on its own; move to a shared cache only if OBO
  // latency or Entra throttling shows up across many replicas.
  const providers = new Map<string, CachedProvider>();
  const challenge = `Bearer error="invalid_token", scope="${options.audiences[0]}/${options.requiredScope}"`;

  const getProvider = (
    assertion: string,
    expiresAt: number,
  ): Promise<AuthProvider> => {
    const key = createHash('sha256').update(assertion, 'utf8').digest('hex');
    const validUntil = expiresAt + CLOCK_TOLERANCE_SECONDS * 1000;
    const cached = providers.get(key);
    if (cached && cached.expiresAt > now()) {
      return cached.provider;
    }
    if (providers.size >= MAX_CACHED_PROVIDERS) {
      for (const [k, v] of providers) {
        if (v.expiresAt <= now()) {
          providers.delete(k);
        }
      }
      while (providers.size >= MAX_CACHED_PROVIDERS) {
        const oldest = providers.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        providers.delete(oldest);
      }
    }
    // Stored before any await: the size check and the insert happen together,
    // and concurrent requests with this token reuse the same creation.
    const provider = createCredential(assertion).then((credential) =>
      createAuthProvider({
        method: AuthenticationMethod.EntraObo,
        organizationUrl,
        credential,
      }),
    );
    provider.catch(() => {
      if (providers.get(key)?.provider === provider) {
        providers.delete(key);
      }
    });
    providers.set(key, { provider, expiresAt: validUntil });
    return provider;
  };

  return async (req) => {
    const token = extractBearerToken(req);
    if (!token) {
      return {
        ok: false,
        status: 401,
        reason: 'Unauthorized: an Entra ID bearer token is required',
        wwwAuthenticate: `Bearer scope="${options.audiences[0]}/${options.requiredScope}"`,
        countsAsAuthFailure: true,
      };
    }

    let user: VerifiedEntraUser;
    let expiresAt: number;
    try {
      user = await verifyToken(token);
      expiresAt = readExpiry(token);
    } catch (error) {
      if (isSigningKeyServiceFailure(error)) {
        logWarn(
          `Entra signing keys unavailable: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
        );
        return {
          ok: false,
          status: 502,
          reason:
            'Bad Gateway: could not fetch Entra ID signing keys to validate the token',
          countsAsAuthFailure: false,
        };
      }
      logDebug(
        `Entra token rejected: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
      );
      return {
        ok: false,
        status: 401,
        reason: 'Unauthorized: invalid or expired Entra ID token',
        wwwAuthenticate: challenge,
        countsAsAuthFailure: true,
      };
    }

    try {
      const authProvider = await getProvider(token, expiresAt);
      // Exchange now (cached afterwards) so OBO failures surface as HTTP errors.
      await authProvider.getBearerToken();
      return { ok: true, user, authProvider, tokenExpiresAt: expiresAt };
    } catch (error) {
      return mapOboFailure(error, user, challenge);
    }
  };
}

/**
 * True when token validation failed because the tenant's signing keys could
 * not be obtained (timeout, network error, non-200 or unusable JWKS response)
 * rather than because the caller's token is bad.
 */
export function isSigningKeyServiceFailure(error: unknown): boolean {
  return error instanceof SigningKeyServiceError;
}

function readExpiry(token: string): number {
  const [, payloadPart] = token.split('.');
  const payload: unknown = JSON.parse(
    Buffer.from(payloadPart ?? '', 'base64url').toString('utf8'),
  );
  const exp =
    typeof payload === 'object' && payload !== null && 'exp' in payload
      ? payload.exp
      : undefined;
  if (typeof exp !== 'number') {
    throw new Error('token has no exp claim');
  }
  return exp * 1000;
}

function findClaimsChallenge(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (typeof current === 'object' && current !== null) {
      const claims = (current as { claims?: unknown }).claims;
      if (typeof claims === 'string' && claims.length > 0) {
        return claims;
      }
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return undefined;
}

/** Map an OBO exchange failure to the HTTP response the MCP client should see. */
export function mapOboFailure(
  error: unknown,
  user: VerifiedEntraUser,
  challenge: string,
): EntraRequestAuthResult {
  const message = redactSecrets(
    error instanceof Error ? error.message : String(error),
  );
  logWarn(`OBO exchange failed for oid=${user.oid}: ${message}`);

  // AADSTS65001: no consent for Azure DevOps on the server app.
  if (/consent_required|AADSTS65001/i.test(message)) {
    return {
      ok: false,
      status: 403,
      reason:
        'Forbidden: the server app has no consent for Azure DevOps; an admin must grant it',
      countsAsAuthFailure: false,
    };
  }

  // MFA / Conditional Access step-up (e.g. AADSTS50076, AADSTS50079, AADSTS53003).
  if (/interaction_required|AADSTS500?7[69]|AADSTS53003/i.test(message)) {
    const claims = findClaimsChallenge(error);
    return {
      ok: false,
      status: 401,
      reason:
        'Unauthorized: Conditional Access requires the user to sign in again',
      wwwAuthenticate: claims
        ? `Bearer error="insufficient_claims", claims="${Buffer.from(claims, 'utf8').toString('base64')}"`
        : challenge,
      countsAsAuthFailure: false,
    };
  }

  // AADSTS50013 / invalid_grant on an expired-but-not-yet-rejected assertion.
  if (/invalid_grant|AADSTS50013|AADSTS700024/i.test(message)) {
    return {
      ok: false,
      status: 401,
      reason: 'Unauthorized: the Entra ID token cannot be exchanged',
      wwwAuthenticate: challenge,
      countsAsAuthFailure: true,
    };
  }

  return {
    ok: false,
    status: 502,
    reason: 'Bad Gateway: could not obtain an Azure DevOps token for the user',
    countsAsAuthFailure: false,
  };
}
