import type { IncomingMessage } from 'node:http';
import {
  HTTP_LOCKED_OUT_TOOLS,
  MAX_MCP_BODY_BYTES,
  MAX_WEBHOOK_BODY_BYTES,
  compileHostOriginPolicy,
  isLoopbackHost,
  isTrustedProxyPeer,
  normalizeClientIp,
  normalizeTrustedProxies,
  parseIpAddress,
  resolveClientRateLimitKeyFromParts,
  timingSafeTokenEqual,
  validateHostAndOriginHeaders,
  validateHttpServerSecurityConfig,
  verifyHttpBearerAuthHeaders,
} from './http-security-policy.ts';
import type {
  CompiledHostOriginPolicy,
  HostAndOriginValidationOptions,
  HostAndOriginValidationResult,
  HttpHeaderBag,
  HttpServerSecurityConfig,
  ParsedIpAddress,
  TrustedProxyMatcher,
} from './http-security-policy.ts';

export {
  HTTP_LOCKED_OUT_TOOLS,
  MAX_MCP_BODY_BYTES,
  MAX_WEBHOOK_BODY_BYTES,
  compileHostOriginPolicy,
  isLoopbackHost,
  isTrustedProxyPeer,
  normalizeClientIp,
  normalizeTrustedProxies,
  parseIpAddress,
  resolveClientRateLimitKeyFromParts,
  timingSafeTokenEqual,
  validateHostAndOriginHeaders,
  validateHttpServerSecurityConfig,
  verifyHttpBearerAuthHeaders,
};
export type {
  CompiledHostOriginPolicy,
  HostAndOriginValidationOptions,
  HostAndOriginValidationResult,
  HttpHeaderBag,
  HttpServerSecurityConfig,
  ParsedIpAddress,
  TrustedProxyMatcher,
};

export type ReadBoundedBodyResult =
  | { readonly ok: true; readonly rawBody: Buffer; readonly text: string }
  | { readonly ok: false; readonly status: 400 | 413; readonly reason: string };

/**
 * Validates HTTP `Host` (port-agnostic against loopback + custom allowlist)
 * and `Origin` (when present, port-agnostic scheme+hostname check against
 * loopback + custom allowlist) to prevent DNS rebinding and cross-site attacks.
 *
 * Call this BEFORE reading the request body.
 */
export function validateHostAndOrigin(
  req: IncomingMessage,
  options?: HostAndOriginValidationOptions | CompiledHostOriginPolicy,
): HostAndOriginValidationResult {
  return validateHostAndOriginHeaders(req.headers, options);
}

/**
 * Verifies HTTP request credentials using constant-time comparison
 * against `Authorization: Bearer <token>` or `X-API-Key: <token>`.
 */
export function verifyHttpBearerAuth(
  req: IncomingMessage,
  authToken: string,
): boolean {
  return verifyHttpBearerAuthHeaders(req.headers, authToken);
}

/**
 * A declared body up to this multiple of the limit is read and discarded before
 * the 413 is sent, so the client can finish uploading and read the response.
 */
const MAX_DRAINED_BODY_FACTOR = 4;

/**
 * Upper bound in milliseconds for draining a modestly oversized request body
 * before replying 413, preventing slowloris clients from stalling the socket.
 */
const OVERSIZED_BODY_DRAIN_TIMEOUT_MS = 2_000;

/**
 * Streams an HTTP request body up to `maxBytes` without buffering unbounded memory.
 * Returns `{ ok: false, status: 413, reason }` if the declared `Content-Length`
 * or streamed byte count exceeds `maxBytes`.
 */
export function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<ReadBoundedBodyResult> {
  if (!Number.isInteger(maxBytes) || maxBytes < 0) {
    return Promise.reject(
      new RangeError(
        `maxBytes must be a non-negative integer, got ${maxBytes}`,
      ),
    );
  }

  // A closed request will never emit 'end' again; waiting for it would hang.
  if (req.destroyed || req.readableEnded) {
    return Promise.resolve({
      ok: false,
      status: 400,
      reason: 'Bad Request: the client closed the connection',
    });
  }

  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string') {
    const declaredLength = Number(contentLengthHeader.trim());
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      const tooLarge: ReadBoundedBodyResult = {
        ok: false,
        status: 413,
        reason: `Payload Too Large: request body exceeds limit of ${maxBytes} bytes`,
      };
      // Replying while the client is still uploading lets the connection close
      // under it (EPIPE/ECONNRESET) before it reads the 413. Discard a modestly
      // oversized body first so the client finishes and sees the response; a
      // body far over the limit is refused immediately instead of being read.
      if (declaredLength > maxBytes * MAX_DRAINED_BODY_FACTOR) {
        req.pause();
        return Promise.resolve(tooLarge);
      }
      return new Promise<ReadBoundedBodyResult>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) {
            return;
          }
          done = true;
          clearTimeout(drainTimer);
          req.off('end', finish);
          req.off('close', finish);
          req.off('error', finish);
          req.pause();
          resolve(tooLarge);
        };
        const drainTimer = setTimeout(finish, OVERSIZED_BODY_DRAIN_TIMEOUT_MS);
        drainTimer.unref();
        req.on('end', finish);
        req.on('close', finish);
        req.on('error', finish);
        req.resume();
      });
    }
  }

  return new Promise<ReadBoundedBodyResult>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
    };

    const onData = (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        settled = true;
        chunks.length = 0;
        cleanup();
        req.pause();
        resolve({
          ok: false,
          status: 413,
          reason: `Payload Too Large: request body exceeds limit of ${maxBytes} bytes`,
        });
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      const singleChunk = chunks.length === 1 ? chunks[0] : undefined;
      const rawBody = singleChunk ?? Buffer.concat(chunks, totalBytes);
      resolve({
        ok: true,
        rawBody,
        text: rawBody.toString('utf8'),
      });
    };

    const onError = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      chunks.length = 0;
      cleanup();
      reject(error);
    };

    const onAborted = () => {
      if (settled) {
        return;
      }
      settled = true;
      chunks.length = 0;
      cleanup();
      reject(new Error('Request aborted before body completed'));
    };

    const onClose = () => {
      if (settled || req.complete) {
        return;
      }
      settled = true;
      chunks.length = 0;
      cleanup();
      reject(new Error('Request closed before body completed'));
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

export interface SlidingWindowRateLimiterOptions {
  /** Maximum events permitted per key within `windowMs` (integer >= 1). */
  readonly limit: number;
  /** Sliding window duration in milliseconds (finite number >= 1). */
  readonly windowMs: number;
  /** Maximum distinct keys retained in memory (integer >= 1). */
  readonly maxKeys: number;
  /** Optional clock provider (defaults to `Date.now`). */
  readonly now?: () => number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

/**
 * Zero-dependency, bounded-memory sliding-window rate limiter keyed by client
 * identifier (e.g., `req.socket.remoteAddress`). Evicts expired keys before
 * oldest keys whenever `maxKeys` is reached so attackers cannot exhaust memory.
 */
export class SlidingWindowRateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new RangeError(
        `limit must be an integer >= 1, got ${options.limit}`,
      );
    }
    if (!Number.isFinite(options.windowMs) || options.windowMs < 1) {
      throw new RangeError(
        `windowMs must be a finite number >= 1, got ${options.windowMs}`,
      );
    }
    if (!Number.isInteger(options.maxKeys) || options.maxKeys < 1) {
      throw new RangeError(
        `maxKeys must be an integer >= 1, got ${options.maxKeys}`,
      );
    }
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.buckets.size;
  }

  clear(): void {
    this.buckets.clear();
  }

  /**
   * Inspects whether `key` is currently within its quota without consuming a slot.
   */
  check(key: string): RateLimitDecision {
    const now = this.now();
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);
    if (!existing) {
      return { allowed: true, remaining: this.limit, retryAfterSeconds: 0 };
    }

    const active = this.pruneTimestamps(existing, cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
      return { allowed: true, remaining: this.limit, retryAfterSeconds: 0 };
    }
    if (active !== existing) {
      this.buckets.set(key, active);
    }

    if (active.length >= this.limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: this.computeRetryAfterSeconds(active[0] ?? now, now),
      };
    }

    return {
      allowed: true,
      remaining: this.limit - active.length,
      retryAfterSeconds: 0,
    };
  }

  /**
   * Checks quota for `key` and, if allowed, records a new event in the current window.
   */
  consume(key: string): RateLimitDecision {
    const now = this.now();
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);
    const active = existing ? this.pruneTimestamps(existing, cutoff) : [];

    if (active.length >= this.limit) {
      // Refresh LRU position so actively rate-limited keys are not evicted ahead
      // of older idle keys when `maxKeys` is reached.
      this.buckets.delete(key);
      this.buckets.set(key, active);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: this.computeRetryAfterSeconds(active[0] ?? now, now),
      };
    }

    if (!existing) {
      this.evictIfFull(cutoff);
    }

    active.push(now);
    if (this.buckets.size > 1) {
      this.buckets.delete(key);
      this.buckets.set(key, active);
    } else if (!existing || active !== existing) {
      this.buckets.set(key, active);
    }

    return {
      allowed: true,
      remaining: this.limit - active.length,
      retryAfterSeconds: 0,
    };
  }

  /**
   * Unconditionally records an event for `key` (for example, an authentication
   * failure) while capping stored timestamps per key to `limit`.
   */
  record(key: string): RateLimitDecision {
    const now = this.now();
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);
    const active = existing ? this.pruneTimestamps(existing, cutoff) : [];

    if (!existing) {
      this.evictIfFull(cutoff);
    }

    active.push(now);
    const bounded =
      active.length > this.limit
        ? active.slice(active.length - this.limit)
        : active;

    if (this.buckets.size > 1) {
      this.buckets.delete(key);
      this.buckets.set(key, bounded);
    } else if (!existing || bounded !== existing) {
      this.buckets.set(key, bounded);
    }

    if (bounded.length >= this.limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: this.computeRetryAfterSeconds(
          bounded[0] ?? now,
          now,
        ),
      };
    }

    return {
      allowed: true,
      remaining: this.limit - bounded.length,
      retryAfterSeconds: 0,
    };
  }

  private pruneTimestamps(timestamps: number[], cutoff: number): number[] {
    let firstValid = 0;
    while (firstValid < timestamps.length) {
      const ts = timestamps[firstValid];
      if (ts === undefined || ts > cutoff) {
        break;
      }
      firstValid += 1;
    }
    return firstValid === 0 ? timestamps : timestamps.slice(firstValid);
  }

  private computeRetryAfterSeconds(
    oldestTimestamp: number,
    now: number,
  ): number {
    const remainingMs = oldestTimestamp + this.windowMs - now;
    return Math.max(1, Math.ceil(remainingMs / 1000));
  }

  private evictIfFull(cutoff: number): void {
    if (this.buckets.size < this.maxKeys) {
      return;
    }
    for (const [k, timestamps] of this.buckets) {
      const latest = timestamps[timestamps.length - 1];
      if (latest === undefined || latest <= cutoff) {
        this.buckets.delete(k);
      }
    }
    while (this.buckets.size >= this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.buckets.delete(oldestKey);
    }
  }
}

/**
 * Resolves the per-client rate-limit key for an incoming HTTP request.
 *
 * - By default (`trustedProxies` empty or `remoteAddress` not in `trustedProxies`),
 *   strictly uses `req.socket.remoteAddress` and ignores spoofable `X-Forwarded-For`.
 * - When `remoteAddress` IS an operator-declared trusted proxy, walks `X-Forwarded-For`
 *   right-to-left and returns the rightmost IP not in `trustedProxies` so a client
 *   cannot spoof its rate-limit key by prepending fake addresses, while clients behind
 *   a reverse proxy get independent rate-limit and auth-lockout buckets.
 */
export function resolveClientRateLimitKey(
  req: IncomingMessage,
  trustedProxies?: TrustedProxyMatcher,
): string {
  return resolveClientRateLimitKeyFromParts(
    req.socket?.remoteAddress,
    req.headers['x-forwarded-for'],
    trustedProxies,
  );
}
