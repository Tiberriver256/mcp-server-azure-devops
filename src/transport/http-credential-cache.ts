import type { WebApi } from 'azure-devops-node-api';
import type { AuthProvider, VerifiedEntraUser } from '../shared/auth/index.ts';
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

export interface BoundedLruTtlCacheOptions {
  readonly maxEntries?: number;
  readonly defaultTtlMs: number;
  readonly now?: () => number;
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

  constructor(options: BoundedLruTtlCacheOptions) {
    const maxEntries = options.maxEntries ?? DEFAULT_HTTP_CACHE_MAX_ENTRIES;
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
    this.defaultTtlMs = Math.max(0, options.defaultTtlMs);
    this.now = options.now ?? Date.now;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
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

    if (expiresAt <= nowMs) {
      this.entries.delete(key);
      return;
    }

    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      this.pruneExpired(nowMs);
      while (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        this.entries.delete(oldestKey);
      }
    }

    this.entries.set(key, { value, expiresAt });
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= nowMs) {
        this.entries.delete(key);
      }
    }
  }
}

export interface HttpCredentialCacheOptions {
  readonly maxEntries?: number;
  readonly webApiTtlMs?: number;
  readonly metadataTtlMs?: number;
  readonly now?: () => number;
}

export interface CredentialPartitionInput {
  readonly authProvider?: AuthProvider;
  readonly user?: VerifiedEntraUser;
  readonly personalAccessToken?: string;
  readonly tokenExpiresAt?: number;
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
  private readonly providerIds = new WeakMap<AuthProvider, number>();
  private nextProviderId = 0;

  constructor(options: HttpCredentialCacheOptions = {}) {
    const maxEntries = options.maxEntries ?? DEFAULT_HTTP_CACHE_MAX_ENTRIES;
    this.webApiCache = new BoundedLruTtlCache<Promise<WebApi>>({
      maxEntries,
      defaultTtlMs: options.webApiTtlMs ?? DEFAULT_WEB_API_CACHE_TTL_MS,
      now: options.now,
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

    const webApiCache: WebApiCacheHandle = {
      get: (key: string) => this.webApiCache.get(`${keyPrefix}${key}`),
      set: (key: string, value: Promise<WebApi>) => {
        this.webApiCache.set(`${keyPrefix}${key}`, value, setOptions);
      },
      delete: (key: string) => this.webApiCache.delete(`${keyPrefix}${key}`),
    };

    const sharedMetadataCache: SharedMetadataCacheHandle = {
      get: (key: string) => this.metadataCache.get(`${keyPrefix}${key}`),
      set: (key: string, value: unknown) => {
        this.metadataCache.set(`${keyPrefix}${key}`, value, setOptions);
      },
      delete: (key: string) => this.metadataCache.delete(`${keyPrefix}${key}`),
    };

    return {
      partitionKey,
      webApiCache,
      sharedMetadataCache,
    };
  }

  clear(): void {
    this.webApiCache.clear();
    this.metadataCache.clear();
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
