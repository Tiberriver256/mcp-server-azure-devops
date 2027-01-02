import { AsyncLocalStorage } from 'node:async_hooks';
import type { WebApi } from 'azure-devops-node-api';
import type { AuthProvider, VerifiedEntraUser } from '../shared/auth/index.ts';
import {
  coalesceInFlight,
  disposeWebApiInstance,
} from '../shared/session/azure-devops-session.ts';
import type {
  SharedMetadataCacheHandle,
  WebApiCacheHandle,
} from '../shared/session/azure-devops-session.ts';
import { hashPat } from './http-policy.ts';

/**
 * Default maximum entries per cache, matching `MAX_CACHED_PROVIDERS` in
 * `src/shared/auth/entra-obo.ts`.
 */
export const DEFAULT_HTTP_CACHE_MAX_ENTRIES = 1_000;
export const DEFAULT_WEB_API_CACHE_TTL_MS = 15 * 60 * 1_000;
export const DEFAULT_METADATA_CACHE_TTL_MS = 5 * 60 * 1_000;

/**
 * Normalize an Azure DevOps organization or collection URL for cache keying so
 * equivalent URLs (trailing slash or host casing differences) share one entry.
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

export interface BoundedLruTtlCacheOptions<V = unknown> {
  readonly maxEntries?: number | undefined;
  readonly defaultTtlMs: number;
  readonly now?: (() => number) | undefined;
  readonly onEvict?: ((value: V, key: string) => void) | undefined;
}

export interface CacheSetOptions {
  readonly ttlMs?: number;
  readonly expiresAt?: number;
}

interface CacheEntry<V> {
  readonly value: V;
  readonly expiresAt: number;
}

/**
 * Bounded in-memory LRU + TTL cache.
 *
 * Uses `Map` insertion order for O(1) LRU promotion and eviction.
 * Expired entries are evicted lazily on read and eagerly during capacity pressure.
 */
export class BoundedLruTtlCache<V> {
  private readonly entries = new Map<string, CacheEntry<V>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private readonly now: () => number;
  private readonly onEvict?: ((value: V, key: string) => void) | undefined;

  constructor(options: BoundedLruTtlCacheOptions<V>) {
    const maxEntries = options.maxEntries ?? DEFAULT_HTTP_CACHE_MAX_ENTRIES;
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
    this.defaultTtlMs = Math.max(0, options.defaultTtlMs);
    this.now = options.now ?? Date.now;
    this.onEvict = options.onEvict;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      this.onEvict?.(entry.value, key);
      return undefined;
    }
    // Promote to MRU position.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, options?: CacheSetOptions): void {
    const nowMs = this.now();
    const ttlMs = options?.ttlMs ?? this.defaultTtlMs;
    const ttlExpiry = nowMs + ttlMs;
    const expiresAt =
      options?.expiresAt !== undefined
        ? Math.min(ttlExpiry, options.expiresAt)
        : ttlExpiry;

    const existing = this.entries.get(key);
    if (expiresAt <= nowMs) {
      if (existing) {
        this.entries.delete(key);
        this.onEvict?.(existing.value, key);
      }
      return;
    }

    if (existing) {
      this.entries.delete(key);
      if (existing.value !== value) {
        this.onEvict?.(existing.value, key);
      }
    } else if (this.entries.size >= this.maxEntries) {
      this.pruneExpired(nowMs);
      while (this.entries.size >= this.maxEntries) {
        const oldest = this.entries.entries().next().value;
        if (oldest === undefined) {
          break;
        }
        const [oldestKey, oldestEntry] = oldest;
        this.entries.delete(oldestKey);
        this.onEvict?.(oldestEntry.value, oldestKey);
      }
    }

    this.entries.set(key, { value, expiresAt });
  }

  delete(key: string, expected?: V): boolean {
    if (expected !== undefined) {
      const current = this.entries.get(key);
      if (!current || current.value !== expected) {
        return false;
      }
    }
    return this.entries.delete(key);
  }

  clear(): void {
    const evicted = this.onEvict ? Array.from(this.entries.entries()) : [];
    this.entries.clear();
    for (const [key, entry] of evicted) {
      this.onEvict?.(entry.value, key);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= nowMs) {
        this.entries.delete(key);
        this.onEvict?.(entry.value, key);
      }
    }
  }
}

export interface HttpCredentialCacheOptions {
  readonly maxEntries?: number | undefined;
  readonly webApiTtlMs?: number | undefined;
  readonly metadataTtlMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface CredentialPartitionInput {
  readonly authProvider?: AuthProvider | undefined;
  readonly user?: VerifiedEntraUser | undefined;
  readonly personalAccessToken?: string | undefined;
  readonly tokenExpiresAt?: number | undefined;
}

export interface ScopedCredentialCaches {
  readonly partitionKey: string;
  readonly webApiCache: WebApiCacheHandle;
  readonly sharedMetadataCache: SharedMetadataCacheHandle;
}

export interface HttpCredentialCacheStats {
  readonly webApiEntries: number;
  readonly metadataEntries: number;
}

function disposeWebApiPromise(pending: Promise<WebApi>): void {
  void pending.then(
    (webApi) => {
      disposeWebApiInstance(webApi);
    },
    () => {
      // Ignore rejected WebApi promises during eviction or shutdown.
    },
  );
}

/**
 * Credential-scoped shared cache store for the HTTP server factory.
 *
 * Partitions all cached `WebApi` connections and dynamic metadata entries by
 * authentication mode so multi-tenant `entra-obo` callers and per-request PAT
 * callers never share cache entries. Raw credentials are never stored in keys.
 */
export class HttpCredentialCacheStore {
  private readonly webApiCache: BoundedLruTtlCache<Promise<WebApi>>;
  private readonly metadataCache: BoundedLruTtlCache<unknown>;
  private readonly metadataInFlight = new Map<string, Promise<unknown>>();
  private readonly coalesceGeneration = new AsyncLocalStorage<number>();
  private readonly providerIds = new WeakMap<AuthProvider, number>();
  private nextProviderId = 0;
  private clearGeneration = 0;

  constructor(options: HttpCredentialCacheOptions = {}) {
    const maxEntries = options.maxEntries ?? DEFAULT_HTTP_CACHE_MAX_ENTRIES;
    this.webApiCache = new BoundedLruTtlCache<Promise<WebApi>>({
      maxEntries,
      defaultTtlMs: options.webApiTtlMs ?? DEFAULT_WEB_API_CACHE_TTL_MS,
      now: options.now,
      onEvict: disposeWebApiPromise,
    });
    this.metadataCache = new BoundedLruTtlCache<unknown>({
      maxEntries,
      defaultTtlMs: options.metadataTtlMs ?? DEFAULT_METADATA_CACHE_TTL_MS,
      now: options.now,
    });
  }

  buildPartitionKey(input: CredentialPartitionInput): string {
    if (input.authProvider) {
      const providerId = this.getProviderId(input.authProvider);
      const tid = input.user?.tid ?? 'unknown';
      const oid = input.user?.oid ?? 'unknown';
      return `entra-obo:${tid}:${oid}:${providerId}`;
    }
    if (input.personalAccessToken) {
      const patHash = hashPat(input.personalAccessToken).toString('hex');
      return `pat:${patHash}`;
    }
    return 'default';
  }

  createScopedHandles(input: CredentialPartitionInput): ScopedCredentialCaches {
    const partitionKey = this.buildPartitionKey(input);
    const keyPrefix = `${partitionKey}\0`;
    const setOptions: CacheSetOptions | undefined =
      input.authProvider && input.tokenExpiresAt !== undefined
        ? { expiresAt: input.tokenExpiresAt }
        : undefined;
    const isStaleCoalescedWrite = (): boolean => {
      const activeGen = this.coalesceGeneration.getStore();
      return activeGen !== undefined && activeGen !== this.clearGeneration;
    };

    const webApiCache: WebApiCacheHandle = {
      get: (key: string) =>
        this.webApiCache.get(`${keyPrefix}${normalizeWebApiCacheUrl(key)}`),
      set: (key: string, value: Promise<WebApi>) => {
        if (isStaleCoalescedWrite()) {
          disposeWebApiPromise(value);
          return;
        }
        this.webApiCache.set(
          `${keyPrefix}${normalizeWebApiCacheUrl(key)}`,
          value,
          setOptions,
        );
      },
      delete: (key: string, expected?: Promise<WebApi>) =>
        this.webApiCache.delete(
          `${keyPrefix}${normalizeWebApiCacheUrl(key)}`,
          expected,
        ),
      getOrLoad: (
        key: string,
        loader: () => Promise<WebApi>,
      ): Promise<WebApi> => {
        const normalizedKey = `${keyPrefix}${normalizeWebApiCacheUrl(key)}`;
        const existing = this.webApiCache.get(normalizedKey);
        if (existing) {
          return existing;
        }
        let pending: Promise<WebApi>;
        try {
          pending = loader();
        } catch (error: unknown) {
          return Promise.reject(error);
        }
        const tracked = pending.catch((error: unknown) => {
          this.webApiCache.delete(normalizedKey, tracked);
          throw error;
        });
        if (isStaleCoalescedWrite()) {
          disposeWebApiPromise(tracked);
          return tracked;
        }
        this.webApiCache.set(normalizedKey, tracked, setOptions);
        if (this.webApiCache.get(normalizedKey) !== tracked) {
          disposeWebApiPromise(tracked);
        }
        return tracked;
      },
    };

    const sharedMetadataCache: SharedMetadataCacheHandle = {
      get: (key: string) => this.metadataCache.get(`${keyPrefix}${key}`),
      set: (key: string, value: unknown) => {
        if (isStaleCoalescedWrite()) {
          return;
        }
        this.metadataCache.set(`${keyPrefix}${key}`, value, setOptions);
      },
      delete: (key: string) => this.metadataCache.delete(`${keyPrefix}${key}`),
      coalesce: <T>(key: string, loader: () => Promise<T>): Promise<T> => {
        const callGeneration = this.clearGeneration;
        return coalesceInFlight(
          this.metadataInFlight,
          `${keyPrefix}${key}`,
          () => this.coalesceGeneration.run(callGeneration, loader),
        );
      },
    };

    return {
      partitionKey,
      webApiCache,
      sharedMetadataCache,
    };
  }

  clear(): void {
    this.clearGeneration += 1;
    this.webApiCache.clear();
    this.metadataCache.clear();
    this.metadataInFlight.clear();
  }

  getStats(): HttpCredentialCacheStats {
    return {
      webApiEntries: this.webApiCache.size,
      metadataEntries: this.metadataCache.size,
    };
  }

  private getProviderId(provider: AuthProvider): number {
    let id = this.providerIds.get(provider);
    if (id === undefined) {
      this.nextProviderId += 1;
      id = this.nextProviderId;
      this.providerIds.set(provider, id);
    }
    return id;
  }
}
