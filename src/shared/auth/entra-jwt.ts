import { createPublicKey, verify as verifySignature } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

/**
 * Minimal RS256 JWT verification and JWKS key resolution for Entra ID access
 * tokens, built on `node:crypto` so the package keeps its small runtime
 * dependency set.
 */

/** Decoded JWT claims. */
export type JwtPayload = Readonly<Record<string, unknown>>;

/** Resolves the public key for a token's `kid`. */
export type SigningKeyResolver = (kid: string) => Promise<KeyObject>;

/**
 * The signing keys could not be obtained (timeout, network error, non-200 or
 * unusable response). This is a server-side outage, not a bad caller token.
 */
export class SigningKeyServiceError extends Error {
  readonly code = 'ERR_SIGNING_KEYS_UNAVAILABLE';

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SigningKeyServiceError';
  }
}

const JWKS_TIMEOUT_MS = 5_000;
/** Minimum gap between refetches triggered by an unknown `kid`. */
const JWKS_REFRESH_COOLDOWN_MS = 30_000;
const JWKS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export interface JwksKeyResolverDeps {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseKeySet(body: unknown): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  const entries =
    isRecord(body) && Array.isArray(body['keys']) ? body['keys'] : [];
  for (const entry of entries) {
    if (
      !isRecord(entry) ||
      entry['kty'] !== 'RSA' ||
      typeof entry['kid'] !== 'string' ||
      (entry['use'] !== undefined && entry['use'] !== 'sig') ||
      typeof entry['n'] !== 'string' ||
      typeof entry['e'] !== 'string'
    ) {
      continue;
    }
    try {
      keys.set(
        entry['kid'],
        createPublicKey({
          key: { kty: 'RSA', n: entry['n'], e: entry['e'] },
          format: 'jwk',
        }),
      );
    } catch {
      // Skip malformed keys; the rest of the set may still be usable.
    }
  }
  return keys;
}

/**
 * Fetches and caches a JWKS. An unknown `kid` triggers at most one refetch per
 * cooldown window (key rotation); keys are refetched after 24 hours.
 */
export function createJwksKeyResolver(
  jwksUrl: string,
  deps: JwksKeyResolverDeps = {},
): SigningKeyResolver {
  const fetchImpl = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  let keys = new Map<string, KeyObject>();
  let fetchedAt: number | null = null;
  let inFlight: Promise<void> | null = null;

  const load = async (): Promise<void> => {
    let response: Response;
    try {
      response = await fetchImpl(jwksUrl, {
        signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
      });
    } catch (error) {
      throw new SigningKeyServiceError(
        `could not fetch signing keys: ${errorMessage(error)}`,
        { cause: error },
      );
    }
    if (!response.ok) {
      throw new SigningKeyServiceError(
        `signing keys endpoint returned HTTP ${response.status}`,
      );
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw new SigningKeyServiceError(
        'signing keys response is not valid JSON',
        { cause: error },
      );
    }
    const next = parseKeySet(body);
    if (next.size === 0) {
      throw new SigningKeyServiceError(
        'signing keys response contains no usable RSA keys',
      );
    }
    keys = next;
    fetchedAt = now();
  };

  const refresh = async (): Promise<void> => {
    inFlight ??= load().finally(() => {
      inFlight = null;
    });
    await inFlight;
  };

  return async (kid: string): Promise<KeyObject> => {
    if (fetchedAt === null || now() - fetchedAt > JWKS_MAX_AGE_MS) {
      await refresh();
    }
    let key = keys.get(kid);
    if (
      !key &&
      (fetchedAt === null || now() - fetchedAt > JWKS_REFRESH_COOLDOWN_MS)
    ) {
      await refresh();
      key = keys.get(kid);
    }
    if (!key) {
      // The keys are available; this token names none of them.
      throw new Error(`no signing key matches kid ${JSON.stringify(kid)}`);
    }
    return key;
  };
}

function decodeSegment(
  segment: string,
  label: string,
): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  } catch {
    throw new Error(`token ${label} is not valid JSON`);
  }
  if (!isRecord(value)) {
    throw new Error(`token ${label} is not a JSON object`);
  }
  return value;
}

export interface JwtExpectations {
  readonly issuers: readonly string[];
  readonly audiences: readonly string[];
  readonly clockToleranceSeconds: number;
  /** Current time in seconds since the epoch. */
  readonly nowSeconds: number;
}

/**
 * Verify a compact RS256 JWT: signature with the key for its `kid`, then
 * `exp` (required), `nbf` (if present), `iss` and `aud`. Only RS256 is
 * accepted, so `alg: none` and HMAC confusion are rejected outright.
 */
export async function verifyRs256Jwt(
  token: string,
  getKey: SigningKeyResolver,
  expected: JwtExpectations,
): Promise<JwtPayload> {
  const parts = token.split('.');
  if (
    parts.length !== 3 ||
    !parts.every(
      (part) =>
        BASE64URL_RE.test(part) &&
        Buffer.from(part, 'base64url').toString('base64url') === part,
    )
  ) {
    throw new Error('token is not a compact JWT');
  }
  const [headerPart, payloadPart, signaturePart] = parts;
  if (
    headerPart === undefined ||
    payloadPart === undefined ||
    signaturePart === undefined
  ) {
    throw new Error('token is not a compact JWT');
  }
  const header = decodeSegment(headerPart, 'header');
  if (header['alg'] !== 'RS256') {
    throw new Error('token algorithm must be RS256');
  }
  if (typeof header['kid'] !== 'string' || header['kid'].length === 0) {
    throw new Error('token header has no kid');
  }

  const key = await getKey(header['kid']);
  const signed = Buffer.from(`${headerPart}.${payloadPart}`, 'utf8');
  const signature = Buffer.from(signaturePart, 'base64url');
  if (!verifySignature('RSA-SHA256', signed, key, signature)) {
    throw new Error('token signature is invalid');
  }

  const payload = decodeSegment(payloadPart, 'payload');
  const tolerance = expected.clockToleranceSeconds;
  if (typeof payload['exp'] !== 'number') {
    throw new Error('token has no exp claim');
  }
  if (payload['exp'] + tolerance <= expected.nowSeconds) {
    throw new Error('token has expired');
  }
  if (payload['nbf'] !== undefined) {
    if (typeof payload['nbf'] !== 'number') {
      throw new Error('token nbf claim is not a number');
    }
    if (payload['nbf'] - tolerance > expected.nowSeconds) {
      throw new Error('token is not yet valid');
    }
  }
  if (
    typeof payload['iss'] !== 'string' ||
    !expected.issuers.includes(payload['iss'])
  ) {
    throw new Error('token issuer is not accepted');
  }
  const audiences = Array.isArray(payload['aud'])
    ? payload['aud']
    : [payload['aud']];
  if (
    !audiences.some(
      (aud) => typeof aud === 'string' && expected.audiences.includes(aud),
    )
  ) {
    throw new Error('token audience is not accepted');
  }
  return payload;
}
