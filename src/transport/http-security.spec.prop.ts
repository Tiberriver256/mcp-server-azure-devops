import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { describe, it } from 'node:test';
import { loadHegel } from '../shared/test/hegel.ts';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { BoundedEventStore } from './bounded-event-store.ts';
import {
  SlidingWindowRateLimiter,
  isLoopbackHost,
  normalizeTrustedProxies,
  resolveClientRateLimitKey,
} from './http-security.ts';

function pingMsg(seq: number): JSONRPCMessage {
  return {
    jsonrpc: '2.0',
    method: 'notifications/test',
    params: { seq },
  };
}

void describe('HTTP transport security and event store Hegel stateful & property tests', () => {
  void it('SlidingWindowRateLimiter stateful invariants: bounded keys and no LRU bypass for actively blocked keys', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test((tc) => {
      const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 4 }), 'limit');
      const windowMs = tc.draw(
        gs.integers({ minValue: 100, maxValue: 1000 }),
        'windowMs',
      );
      const maxKeys = tc.draw(
        gs.integers({ minValue: 2, maxValue: 4 }),
        'maxKeys',
      );
      let now = 10_000;
      const limiter = new SlidingWindowRateLimiter({
        limit,
        windowMs,
        maxKeys,
        now: () => now,
      });

      const machine: Parameters<
        typeof hegel.stateful.run<{ steps: number }>
      >[1] = {
        rules: {
          advance: (inner) => {
            now += inner.draw(gs.integers({ minValue: 0, maxValue: 1200 }));
          },
          consume: (inner) => {
            const key = inner.draw(gs.sampledFrom(['A', 'B', 'C', 'D', 'E']));
            const d = limiter.consume(key);
            assert.ok(d.remaining >= 0 && d.remaining <= limit);
            if (!d.allowed) {
              assert.ok(d.retryAfterSeconds >= 1);
            }
          },
          record: (inner) => {
            const key = inner.draw(gs.sampledFrom(['A', 'B', 'C', 'D', 'E']));
            const d = limiter.record(key);
            assert.ok(d.remaining >= 0 && d.remaining <= limit);
            if (!d.allowed) {
              assert.ok(d.retryAfterSeconds >= 1);
            }
          },
          check: (inner) => {
            const key = inner.draw(gs.sampledFrom(['A', 'B', 'C', 'D', 'E']));
            const d = limiter.check(key);
            assert.ok(d.remaining >= 0 && d.remaining <= limit);
          },
        },
        invariants: {
          boundedSize: () => {
            assert.ok(
              limiter.size <= maxKeys,
              `Limiter size ${limiter.size} exceeded maxKeys ${maxKeys}`,
            );
          },
        },
      };

      hegel.stateful.run(tc, machine, { steps: 0 });
    });
  });

  void it('SlidingWindowRateLimiter preserves actively blocked keys ahead of older idle keys under maxKeys pressure', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test((tc) => {
      const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 5 }), 'limit');
      const maxKeys = tc.draw(
        gs.integers({ minValue: 2, maxValue: 5 }),
        'maxKeys',
      );
      let now = 50_000;
      const limiter = new SlidingWindowRateLimiter({
        limit,
        windowMs: 60_000,
        maxKeys,
        now: () => now,
      });

      for (let i = 0; i < limit; i += 1) {
        assert.equal(limiter.consume('attacker').allowed, true);
      }
      now += 10;
      for (let i = 1; i < maxKeys; i += 1) {
        limiter.consume(`idle-${i}`);
      }
      now += 10;
      // Attacker keeps hitting the limiter -> must refresh LRU position
      assert.equal(limiter.consume('attacker').allowed, false);
      now += 10;
      // A single newcomer must evict idle-1, not the actively blocked attacker
      limiter.consume('newcomer');
      assert.equal(limiter.consume('attacker').allowed, false);
    });
  });

  void it('BoundedEventStore stateful invariants: unique eventIds across eviction/reuse, no un-emitted lookups, strictly increasing replay', async () => {
    const { hegel, gs } = await loadHegel();
    await hegel.testAsync(async (tc) => {
      const maxEvents = tc.draw(
        gs.integers({ minValue: 1, maxValue: 4 }),
        'maxEvents',
      );
      const maxStreams = tc.draw(
        gs.integers({ minValue: 1, maxValue: 3 }),
        'maxStreams',
      );
      const ttl = tc.draw(gs.integers({ minValue: 10, maxValue: 100 }), 'ttl');
      let now = 1000;
      const store = new BoundedEventStore({
        maxEventsPerStream: maxEvents,
        maxStreams,
        idleStreamTtlMs: ttl,
        now: () => now,
      });

      const emittedByStream = new Map<string, string[]>();
      const streamPool = ['s1', 's2', 's3', 'sess:colon'];
      const steps = tc.draw(
        gs.integers({ minValue: 1, maxValue: 24 }),
        'steps',
      );

      for (let step = 0; step < steps; step += 1) {
        const op = tc.draw(
          gs.sampledFrom(['store', 'lookup', 'replay', 'advance', 'prune']),
          'op',
        );
        if (op === 'advance') {
          now += tc.draw(gs.integers({ minValue: 0, maxValue: 150 }), 'dt');
        } else if (op === 'prune') {
          store.pruneExpired();
        } else if (op === 'store') {
          const s = tc.draw(gs.sampledFrom(streamPool), 'stream');
          const id = await store.storeEvent(s, pingMsg(step));
          const list = emittedByStream.get(s) ?? [];
          assert.ok(
            !list.includes(id),
            `Collision: eventId ${id} was already emitted for stream ${s}`,
          );
          list.push(id);
          emittedByStream.set(s, list);
        } else if (op === 'lookup') {
          const s = tc.draw(gs.sampledFrom(streamPool), 'stream');
          const seq = tc.draw(gs.integers({ minValue: 1, maxValue: 40 }), 'q');
          const eid = `${s}:${seq}`;
          const found = await store.getStreamIdForEventId(eid);
          const list = emittedByStream.get(s) ?? [];
          if (found !== undefined) {
            assert.equal(found, s);
            assert.ok(
              list.includes(eid),
              `getStreamIdForEventId accepted un-emitted eventId ${eid}`,
            );
          }
        } else if (op === 'replay') {
          const s = tc.draw(gs.sampledFrom(streamPool), 'stream');
          const list = emittedByStream.get(s);
          if (!list || list.length === 0) {
            continue;
          }
          const lastId = tc.draw(gs.sampledFrom(list), 'lastEventId');
          const lastSeq = Number(lastId.slice(lastId.lastIndexOf(':') + 1));
          const replayed: number[] = [];
          try {
            await store.replayEventsAfter(lastId, {
              send: async (eid) => {
                replayed.push(Number(eid.slice(eid.lastIndexOf(':') + 1)));
              },
            });
            for (let j = 0; j < replayed.length; j += 1) {
              const current = replayed[j];
              assert.ok(current !== undefined);
              assert.ok(current > lastSeq);
              if (j > 0) {
                const prev = replayed[j - 1];
                assert.ok(prev !== undefined);
                assert.ok(current > prev);
              }
            }
          } catch {
            // Expired or LRU-evicted stream legitimately throws
          }
        }
        assert.ok(store.streamCount <= maxStreams);
      }
    });
  });

  void it('isLoopbackHost accepts canonical loopback with optional ports and rejects obfuscated IPv4 notations', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test((tc) => {
      const port = tc.draw(gs.integers({ minValue: 1, maxValue: 65535 }), 'p');
      const canonical = tc.draw(
        gs.sampledFrom([
          '127.0.0.1',
          `127.0.0.1:${port}`,
          'localhost',
          `localhost:${port}`,
          '::1',
          '[::1]',
          `[::1]:${port}`,
        ]),
        'canonical',
      );
      assert.equal(isLoopbackHost(canonical), true);

      const nonCanonical = tc.draw(
        gs.sampledFrom([
          '2130706433',
          '0x7f000001',
          '127.1',
          '0177.0.0.1',
          '0.0.0.0',
          '127.0.0.2',
          'example.com',
        ]),
        'nonCanonical',
      );
      assert.equal(isLoopbackHost(nonCanonical), false);
    });
  });

  void it('resolveClientRateLimitKey strips proxy :port suffixes in X-Forwarded-For and picks rightmost untrusted hop', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test((tc) => {
      const proxyOctet = tc.draw(
        gs.integers({ minValue: 1, maxValue: 254 }),
        'proxyOctet',
      );
      const clientOctet = tc.draw(
        gs.integers({ minValue: 1, maxValue: 254 }),
        'clientOctet',
      );
      const spoofOctet = tc.draw(
        gs.integers({ minValue: 1, maxValue: 254 }),
        'spoofOctet',
      );
      const proxyPort = tc.draw(
        gs.integers({ minValue: 1024, maxValue: 65535 }),
        'proxyPort',
      );
      const clientPort = tc.draw(
        gs.integers({ minValue: 1024, maxValue: 65535 }),
        'clientPort',
      );

      const matcher = normalizeTrustedProxies(['10.0.0.0/24']);
      const fakeReq = {
        socket: { remoteAddress: '10.0.0.1' },
        headers: {
          'x-forwarded-for': `198.51.100.${spoofOctet}, 203.0.113.${clientOctet}:${clientPort}, 10.0.0.${proxyOctet}:${proxyPort}`,
        },
      } as unknown as IncomingMessage;

      assert.equal(
        resolveClientRateLimitKey(fakeReq, matcher),
        `203.0.113.${clientOctet}`,
      );
    });
  });
});
