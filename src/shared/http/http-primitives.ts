import { timingSafeEqual } from 'node:crypto';

/**
 * Pure HTTP URL, header, and token comparison primitives (zero network, zero I/O, zero globals).
 */

/**
 * Sanitize a URL for safe inclusion in error messages (strips credentials and query strings).
 */
export function sanitizeUrlForError(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '(invalid url)';
  }
}

/**
 * Return true iff both URLs are valid http/https URLs sharing the exact same
 * scheme, hostname, and effective port (RFC 6454 origin equality).
 * Guards pagination tokens, @odata.nextLink, and attachment downloads against SSRF
 * or Authorization header forwarding to untrusted hosts.
 */
export function isSameOrigin(targetUrl: string, baseUrl: string): boolean {
  try {
    const target = new URL(targetUrl);
    const base = new URL(baseUrl);
    if (
      (target.protocol !== 'http:' && target.protocol !== 'https:') ||
      (base.protocol !== 'http:' && base.protocol !== 'https:') ||
      target.username !== '' ||
      target.password !== '' ||
      base.username !== '' ||
      base.password !== ''
    ) {
      return false;
    }
    return target.origin === base.origin;
  } catch {
    return false;
  }
}

function isHeadersLike(
  value: unknown,
): value is { get: (name: string) => string | null } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'get' in value &&
    typeof value.get === 'function'
  );
}

/**
 * Case-insensitive header lookup over plain records or Fetch Headers.
 */
export function extractHeader(
  headers: unknown,
  name: string,
): string | undefined {
  if (typeof headers !== 'object' || headers === null) {
    return undefined;
  }

  if (isHeadersLike(headers)) {
    const val = headers.get(name);
    return val ?? undefined;
  }

  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (typeof value === 'string') {
        return value;
      }
      if (Array.isArray(value) && typeof value[0] === 'string') {
        return value[0];
      }
    }
  }
  return undefined;
}

/**
 * Case-insensitive extraction of Azure DevOps `x-ms-continuationtoken` response header.
 */
export function extractContinuationToken(
  headers?: unknown,
): string | undefined {
  const token = extractHeader(headers, 'x-ms-continuationtoken')?.trim();
  return token && token.length > 0 ? token : undefined;
}

/**
 * Case-insensitive extraction of HTTP ETag header preserving weak validator prefix (`W/"..."`)
 * for safe conditional request headers (`If-Match`).
 */
export function extractRawETag(headers?: unknown): string | undefined {
  const raw = extractHeader(headers, 'etag')?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

/**
 * Case-insensitive extraction of HTTP ETag header with surrounding quotes stripped.
 */
export function extractETag(headers?: unknown): string | undefined {
  const raw = extractHeader(headers, 'etag');
  if (!raw) {
    return undefined;
  }
  const stripped = raw.replace(/^W\//, '').replace(/"/g, '').trim();
  return stripped.length > 0 ? stripped : undefined;
}

/**
 * Append query parameters to a URL while preserving existing path encoding
 * and existing query parameters.
 */
export function buildRequestUrl(
  baseUrl: string,
  query?: Record<string, string | number | boolean | undefined>,
): string {
  if (!query) {
    return baseUrl;
  }

  const pairs: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      pairs.push(
        `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`,
      );
    }
  }

  if (pairs.length === 0) {
    return baseUrl;
  }

  const hashIndex = baseUrl.indexOf('#');
  const withoutHash = hashIndex === -1 ? baseUrl : baseUrl.slice(0, hashIndex);
  const hashSuffix = hashIndex === -1 ? '' : baseUrl.slice(hashIndex);
  const separator =
    withoutHash.endsWith('?') || withoutHash.endsWith('&')
      ? ''
      : withoutHash.includes('?')
        ? '&'
        : '?';
  return `${withoutHash}${separator}${pairs.join('&')}${hashSuffix}`;
}

const MAX_RETRY_AFTER_SECONDS = 86_400; // 24 hours
const MAX_RETRY_AFTER_MS = MAX_RETRY_AFTER_SECONDS * 1000;
const DEFAULT_RETRY_AFTER_MS = 60_000;

/**
 * Parse a raw HTTP `Retry-After` header value (RFC 9110 §10.2.3) into a
 * guaranteed valid, bounded `Date` in `[nowMs, nowMs + 24h]`, falling back
 * to `nowMs + 60s` when absent or malformed.
 */
export function parseRetryAfterValue(
  rawValue: string | undefined,
  nowMs: number,
): Date {
  const raw = rawValue?.trim();
  if (raw && raw.length > 0) {
    if (/^\d+$/.test(raw)) {
      const seconds = Number(raw);
      const boundedSeconds =
        Number.isFinite(seconds) && seconds <= MAX_RETRY_AFTER_SECONDS
          ? seconds
          : MAX_RETRY_AFTER_SECONDS;
      return new Date(nowMs + boundedSeconds * 1000);
    }
    // Reject negative or scientific-notation numeric strings before Date.parse()
    if (/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) {
      return new Date(nowMs + DEFAULT_RETRY_AFTER_MS);
    }
    const parsedDate = Date.parse(raw);
    if (Number.isFinite(parsedDate)) {
      const clamped = Math.min(
        nowMs + MAX_RETRY_AFTER_MS,
        Math.max(nowMs, parsedDate),
      );
      return new Date(clamped);
    }
  }
  return new Date(nowMs + DEFAULT_RETRY_AFTER_MS);
}

/**
 * Constant-time, length-safe UTF-8 string comparison using zero-padded buffers
 * so `timingSafeEqual` never receives mismatched lengths or leaks secret bytes.
 */
export function timingSafeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  const maxLen = Math.max(bufA.length, bufB.length, 1);
  const padA = Buffer.alloc(maxLen);
  const padB = Buffer.alloc(maxLen);
  bufA.copy(padA);
  bufB.copy(padB);
  const bytesEqual = timingSafeEqual(padA, padB);
  return bytesEqual && bufA.length === bufB.length;
}
