import type { WebApi } from 'azure-devops-node-api';

export const DEFAULT_WEB_API_CACHE_MAX_ENTRIES = 64;
export const DEFAULT_WEB_API_CACHE_TTL_MS = 15 * 60 * 1000;

/**
 * Cache interface for `WebApi` initialization promises, keyed by target
 * organization URL. Supports conditional deletion so a rejected promise only
 * removes its own entry.
 */
export interface WebApiCache {
  get(targetUrl: string): Promise<WebApi> | undefined;
  set(targetUrl: string, pending: Promise<WebApi>): void;
  delete(targetUrl: string, expected?: Promise<WebApi>): void;
}

export interface BoundedWebApiCacheOptions {
  /** Maximum number of entries retained in the cache (default: 64). */
  readonly maxEntries?: number;
  /** Time-to-live in milliseconds for each cached entry (default: 15 minutes). */
  readonly ttlMs?: number;
  /** Clock override in milliseconds since the epoch (for tests). */
  readonly now?: () => number;
}

interface CacheEntry {
  readonly value: Promise<WebApi>;
  readonly expiresAt: number;
}

/**
 * Normalize an Azure DevOps organization/collection URL for cache keying so
 * equivalent URLs (e.g. trailing slash or host casing differences) share one
 * cached `WebApi` entry.
 */
export function normalizeWebApiCacheUrl(targetUrl: string): string {
  const trimmed = targetUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${pathname}`;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * Bounded LRU + TTL cache for `WebApi` promises.
 *
 * - Expired entries are evicted lazily on `get` and swept before LRU eviction
 *   on `set`.
 * - Accessing or inserting an entry refreshes its recency in the LRU order.
 * - `scope(scopeKey)` returns a `WebApiCache` view backed by the same bounded
 *   entry pool, prefixing keys with `scopeKey` (e.g. a SHA-256 PAT digest) so
 *   distinct callers never share entries while total memory remains capped.
 */
export class BoundedWebApiCache implements WebApiCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: BoundedWebApiCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_WEB_API_CACHE_MAX_ENTRIES;
    this.ttlMs = options.ttlMs ?? DEFAULT_WEB_API_CACHE_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }

  get(targetUrl: string): Promise<WebApi> | undefined {
    return this.getRaw(normalizeWebApiCacheUrl(targetUrl));
  }

  set(targetUrl: string, pending: Promise<WebApi>): void {
    this.setRaw(normalizeWebApiCacheUrl(targetUrl), pending);
  }

  delete(targetUrl: string, expected?: Promise<WebApi>): void {
    this.deleteRaw(normalizeWebApiCacheUrl(targetUrl), expected);
  }

  /**
   * Return a `WebApiCache` view scoped to an isolated caller key (such as a
   * SHA-256 PAT digest) backed by this cache's bounded capacity and TTL.
   */
  scope(scopeKey: string): WebApiCache {
    const prefix = `${scopeKey}\0`;
    return {
      get: (targetUrl: string) =>
        this.getRaw(`${prefix}${normalizeWebApiCacheUrl(targetUrl)}`),
      set: (targetUrl: string, pending: Promise<WebApi>) => {
        this.setRaw(`${prefix}${normalizeWebApiCacheUrl(targetUrl)}`, pending);
      },
      delete: (targetUrl: string, expected?: Promise<WebApi>) => {
        this.deleteRaw(
          `${prefix}${normalizeWebApiCacheUrl(targetUrl)}`,
          expected,
        );
      },
    };
  }

  private getRaw(key: string): Promise<WebApi> | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh LRU recency by re-inserting at the tail of the Map.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  private setRaw(key: string, value: Promise<WebApi>): void {
    if (this.maxEntries <= 0 || this.ttlMs <= 0) {
      return;
    }
    const currentNow = this.now();
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      for (const [existingKey, existingEntry] of this.entries) {
        if (existingEntry.expiresAt <= currentNow) {
          this.entries.delete(existingKey);
        }
      }
      while (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, {
      value,
      expiresAt: currentNow + this.ttlMs,
    });
  }

  private deleteRaw(key: string, expected?: Promise<WebApi>): void {
    if (expected !== undefined) {
      if (this.entries.get(key)?.value === expected) {
        this.entries.delete(key);
      }
      return;
    }
    this.entries.delete(key);
  }
}

/**
 * Unbounded session-local `WebApiCache` used when no shared cache is injected
 * (e.g. stdio transport or standalone sessions).
 */
export function createLocalWebApiCache(): WebApiCache {
  const entries = new Map<string, Promise<WebApi>>();
  return {
    get: (targetUrl: string) => entries.get(normalizeWebApiCacheUrl(targetUrl)),
    set: (targetUrl: string, pending: Promise<WebApi>) => {
      entries.set(normalizeWebApiCacheUrl(targetUrl), pending);
    },
    delete: (targetUrl: string, expected?: Promise<WebApi>) => {
      const key = normalizeWebApiCacheUrl(targetUrl);
      if (expected !== undefined) {
        if (entries.get(key) === expected) {
          entries.delete(key);
        }
        return;
      }
      entries.delete(key);
    },
  };
}
