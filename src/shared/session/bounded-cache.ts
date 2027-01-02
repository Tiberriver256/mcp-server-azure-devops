export interface BoundedLruMapOptions<V> {
  /**
   * Optional predicate returning `true` when a cached value has expired and
   * should be pruned on read or before evicting live entries.
   */
  readonly isExpired?: ((value: V) => boolean) | undefined;
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
}

/**
 * `Map`-compatible least-recently-used (LRU) cache with a fixed entry ceiling
 * and optional lazy TTL expiration. Uses no background timers so short-lived
 * `stdio` sessions exit cleanly without leaking open event-loop handles.
 */
export class BoundedLruMap<K, V> extends Map<K, V> {
  private readonly maxEntries: number;
  private readonly isExpired?: ((value: V) => boolean) | undefined;

  constructor(maxEntries: number, options: BoundedLruMapOptions<V> = {}) {
    assertPositiveInteger(maxEntries, 'maxEntries');
    super();
    this.maxEntries = maxEntries;
    this.isExpired = options.isExpired;
  }

  /** Maximum number of entries retained by this cache. */
  get capacity(): number {
    return this.maxEntries;
  }

  /**
   * Read an entry without refreshing its LRU recency. Still removes and hides
   * the entry if it is expired.
   */
  peek(key: K): V | undefined {
    const value = super.get(key);
    if (value === undefined) {
      return undefined;
    }
    if (this.isExpired?.(value)) {
      super.delete(key);
      return undefined;
    }
    return value;
  }

  override has(key: K): boolean {
    if (!super.has(key)) {
      return false;
    }
    if (this.isExpired) {
      const value = super.get(key);
      if (value !== undefined && this.isExpired(value)) {
        super.delete(key);
        return false;
      }
    }
    return true;
  }

  override get(key: K): V | undefined {
    const value = super.get(key);
    if (value === undefined) {
      return undefined;
    }
    if (this.isExpired?.(value)) {
      super.delete(key);
      return undefined;
    }
    super.delete(key);
    super.set(key, value);
    return value;
  }

  override set(key: K, value: V): this {
    if (super.has(key)) {
      super.delete(key);
    }
    if (super.size >= this.maxEntries) {
      this.pruneExpired();
    }
    while (super.size >= this.maxEntries) {
      const oldest = super.keys().next();
      if (oldest.done) {
        break;
      }
      super.delete(oldest.value);
    }
    super.set(key, value);
    return this;
  }

  /**
   * Remove all entries currently matching `isExpired` and return the count of
   * pruned entries.
   */
  pruneExpired(): number {
    if (!this.isExpired) {
      return 0;
    }
    let removed = 0;
    for (const [key, value] of super.entries()) {
      if (this.isExpired(value)) {
        super.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}
