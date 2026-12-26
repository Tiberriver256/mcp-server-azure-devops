import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BoundedLruMap } from './bounded-cache.ts';

void describe('BoundedLruMap', () => {
  void it('validates maxEntries as a positive integer', () => {
    assert.throws(() => new BoundedLruMap(0), RangeError);
    assert.throws(() => new BoundedLruMap(-5), RangeError);
    assert.throws(() => new BoundedLruMap(1.5), RangeError);
    assert.throws(() => new BoundedLruMap(Number.NaN), RangeError);
    assert.throws(
      () => new BoundedLruMap(Number.POSITIVE_INFINITY),
      RangeError,
    );
  });

  void it('implements the Map contract and reports capacity', () => {
    const cache = new BoundedLruMap<string, number>(3);
    assert.strictEqual(Object.prototype.toString.call(cache), '[object Map]');
    assert.strictEqual(cache.capacity, 3);

    cache.set('a', 1).set('b', 2);
    assert.strictEqual(cache.size, 2);
    assert.strictEqual(cache.has('a'), true);
    assert.strictEqual(cache.get('a'), 1);
    assert.deepStrictEqual(Array.from(cache.keys()), ['b', 'a']);

    assert.strictEqual(cache.delete('b'), true);
    assert.strictEqual(cache.size, 1);

    cache.clear();
    assert.strictEqual(cache.size, 0);
  });

  void it('evicts the least-recently-used key when capacity is exceeded', () => {
    const cache = new BoundedLruMap<string, number>(3);
    cache.set('a', 1).set('b', 2).set('c', 3);

    // Refresh 'a' via get() so 'b' becomes the least-recently-used key
    assert.strictEqual(cache.get('a'), 1);

    cache.set('d', 4);
    assert.strictEqual(cache.size, 3);
    assert.strictEqual(cache.has('b'), false);
    assert.deepStrictEqual(Array.from(cache.keys()), ['c', 'a', 'd']);
  });

  void it('refreshes recency on set() for an existing key without evicting others', () => {
    const cache = new BoundedLruMap<string, number>(3);
    cache.set('a', 1).set('b', 2).set('c', 3);

    // Update 'a' in place; it becomes most-recently-used and 'b' is now oldest
    cache.set('a', 10);
    assert.strictEqual(cache.size, 3);
    assert.strictEqual(cache.get('a'), 10);
    assert.deepStrictEqual(Array.from(cache.keys()), ['b', 'c', 'a']);

    cache.set('d', 4);
    assert.strictEqual(cache.has('b'), false);
    assert.deepStrictEqual(Array.from(cache.keys()), ['c', 'a', 'd']);
  });

  void it('reads values via peek() without refreshing LRU order', () => {
    const cache = new BoundedLruMap<string, number>(2);
    cache.set('a', 1).set('b', 2);

    assert.strictEqual(cache.peek('a'), 1);
    cache.set('c', 3);

    assert.strictEqual(cache.has('a'), false);
    assert.deepStrictEqual(Array.from(cache.keys()), ['b', 'c']);
  });

  void it('deletes expired entries on get(), has(), and peek()', () => {
    let now = 1_000;
    const cache = new BoundedLruMap<string, { expiresAtMs: number }>(4, {
      isExpired: (entry) => entry.expiresAtMs <= now,
    });

    cache.set('a', { expiresAtMs: 1_500 });
    cache.set('b', { expiresAtMs: 1_500 });
    cache.set('c', { expiresAtMs: 1_500 });
    cache.set('fresh', { expiresAtMs: 5_000 });

    now = 1_500;
    assert.strictEqual(cache.get('a'), undefined);
    assert.strictEqual(cache.has('b'), false);
    assert.strictEqual(cache.peek('c'), undefined);
    assert.strictEqual(cache.size, 1);
    assert.deepStrictEqual(cache.get('fresh'), { expiresAtMs: 5_000 });
  });

  void it('prunes expired entries before evicting the oldest live entry on set()', () => {
    let now = 1_000;
    const cache = new BoundedLruMap<
      string,
      { label: string; expiresAtMs?: number }
    >(3, {
      isExpired: (entry) =>
        typeof entry.expiresAtMs === 'number' && entry.expiresAtMs <= now,
    });

    cache.set('live-oldest', { label: 'keep-me' });
    cache.set('expired-middle', { label: 'stale', expiresAtMs: 1_200 });
    cache.set('live-newest', { label: 'fresh', expiresAtMs: 5_000 });

    now = 1_200;
    cache.set('incoming', { label: 'new' });

    assert.strictEqual(cache.size, 3);
    assert.strictEqual(cache.has('expired-middle'), false);
    assert.strictEqual(cache.has('live-oldest'), true);
    assert.strictEqual(cache.has('live-newest'), true);
    assert.strictEqual(cache.has('incoming'), true);
  });

  void it('prunes expired entries explicitly via pruneExpired()', () => {
    let now = 100;
    const cache = new BoundedLruMap<string, { expiresAtMs: number }>(5, {
      isExpired: (entry) => entry.expiresAtMs <= now,
    });

    cache.set('a', { expiresAtMs: 200 });
    cache.set('b', { expiresAtMs: 300 });
    cache.set('c', { expiresAtMs: 400 });

    now = 300;
    assert.strictEqual(cache.pruneExpired(), 2);
    assert.strictEqual(cache.size, 1);
    assert.strictEqual(cache.has('c'), true);
  });

  void it('supports keys stored with undefined values in has() and evicts cleanly', () => {
    const cache = new BoundedLruMap<string, undefined>(2);
    cache.set('a', undefined);
    cache.set('b', undefined);

    assert.strictEqual(cache.has('a'), true);
    assert.strictEqual(cache.get('a'), undefined);
    cache.set('c', undefined);
    assert.strictEqual(cache.size, 2);
    assert.strictEqual(cache.has('c'), true);
  });

  void it('never exceeds maxEntries under repeated inserts', () => {
    const maxEntries = 16;
    const cache = new BoundedLruMap<string, number>(maxEntries);

    for (let i = 0; i < 500; i += 1) {
      cache.set(`key-${i}`, i);
      assert.ok(cache.size <= maxEntries);
    }
    assert.strictEqual(cache.size, maxEntries);
  });
});
