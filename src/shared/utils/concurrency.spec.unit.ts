import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { probeFirstWithConcurrency } from './concurrency.ts';

void describe('probeFirstWithConcurrency', () => {
  void it('returns null for empty candidate lists', async () => {
    let calls = 0;
    const result = await probeFirstWithConcurrency(
      [],
      () => {
        calls += 1;
        return Promise.resolve('unexpected');
      },
      { concurrency: 3 },
    );

    assert.strictEqual(result, null);
    assert.strictEqual(calls, 0);
  });

  void it('probes only the primary candidate when it succeeds', async () => {
    const visited: number[] = [];
    const result = await probeFirstWithConcurrency(
      ['primary', 'fallback-1', 'fallback-2', 'fallback-3'],
      (candidate, index) => {
        visited.push(index);
        return Promise.resolve(candidate === 'primary' ? 'hit-primary' : null);
      },
      { concurrency: 3 },
    );

    assert.strictEqual(result, 'hit-primary');
    assert.deepStrictEqual(visited, [0]);
  });

  void it('bounds fallback concurrency and returns the highest-priority match while discarding losers', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const discarded: string[] = [];

    const result = await probeFirstWithConcurrency(
      ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'],
      async (candidate) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          if (candidate === 'c0') {
            return null;
          }
          if (candidate === 'c1') {
            await delay(40);
            return 'win-c1';
          }
          if (candidate === 'c2') {
            await delay(10);
            return 'lose-c2';
          }
          if (candidate === 'c3') {
            await delay(20);
            return 'lose-c3';
          }
          await delay(10);
          return `lose-${candidate}`;
        } finally {
          inFlight -= 1;
        }
      },
      {
        concurrency: 3,
        onDiscard: (value) => {
          discarded.push(value);
        },
      },
    );

    assert.strictEqual(result, 'win-c1');
    assert.strictEqual(peakInFlight, 3);
    assert.deepStrictEqual(discarded.sort(), ['lose-c2', 'lose-c3']);
  });

  void it('stops launching new probes and discards in-flight matches when a fatal error is thrown', async () => {
    const visited: string[] = [];
    const discarded: string[] = [];

    await assert.rejects(
      () =>
        probeFirstWithConcurrency(
          ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'],
          async (candidate) => {
            visited.push(candidate);
            if (candidate === 'c0') {
              return null;
            }
            if (candidate === 'c1') {
              await delay(25);
              throw new Error('403 Forbidden');
            }
            if (candidate === 'c2') {
              await delay(5);
              return 'match-c2';
            }
            if (candidate === 'c3') {
              await delay(35);
              return 'match-c3';
            }
            return 'should-not-run';
          },
          {
            concurrency: 3,
            onDiscard: (value) => {
              discarded.push(value);
            },
          },
        ),
      /403 Forbidden/,
    );

    assert.ok(!visited.includes('c4'));
    assert.ok(!visited.includes('c5'));
    assert.deepStrictEqual(discarded.sort(), ['match-c2', 'match-c3']);
  });

  void it('returns higher-priority candidate 1 when concurrent lower-priority candidate 2 throws a fatal error', async () => {
    const discarded: string[] = [];

    // Ordering A: c2 throws before c1 resolves
    const resultA = await probeFirstWithConcurrency(
      ['c0', 'c1', 'c2', 'c3'],
      async (candidate) => {
        if (candidate === 'c0') {
          return null;
        }
        if (candidate === 'c1') {
          await delay(25);
          return 'win-c1';
        }
        if (candidate === 'c2') {
          await delay(5);
          throw new Error('500 Transient lower-priority failure');
        }
        await delay(10);
        return 'lose-c3';
      },
      {
        concurrency: 3,
        onDiscard: (value) => {
          discarded.push(value);
        },
      },
    );
    assert.strictEqual(resultA, 'win-c1');
    assert.deepStrictEqual(discarded, ['lose-c3']);

    // Ordering B: c1 resolves before c2 throws
    const resultB = await probeFirstWithConcurrency(
      ['c0', 'c1', 'c2'],
      async (candidate) => {
        if (candidate === 'c0') {
          return null;
        }
        if (candidate === 'c1') {
          await delay(5);
          return 'win-c1-fast';
        }
        await delay(25);
        throw new Error('500 Late lower-priority failure');
      },
      { concurrency: 2 },
    );
    assert.strictEqual(resultB, 'win-c1-fast');
  });
});
