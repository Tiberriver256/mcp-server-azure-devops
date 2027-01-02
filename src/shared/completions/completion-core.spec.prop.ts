import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  MCP_MAX_COMPLETION_VALUES,
  filterAndBoundCompletions,
} from './completion-core.ts';

void describe('completion-core property tests', () => {
  void it('enforces prefix matching, deduplication, deterministic order, MCP 100-item cap, total, hasMore, and idempotency', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 0, maxLength: 24 }), {
          minLength: 0,
          maxLength: 150,
        }),
        fc.string({ minLength: 0, maxLength: 6 }),
        fc.integer({ min: -5, max: 150 }),
        (candidates, prefix, maxValues) => {
          const result = filterAndBoundCompletions(
            candidates,
            prefix,
            maxValues,
          );
          const expectedCap = Math.min(
            MCP_MAX_COMPLETION_VALUES,
            Math.max(1, maxValues),
          );

          assert.ok(result.values.length <= MCP_MAX_COMPLETION_VALUES);
          assert.ok(result.values.length <= expectedCap);
          assert.strictEqual(
            result.values.length,
            Math.min(result.total, expectedCap),
          );
          assert.strictEqual(
            result.hasMore,
            result.total > result.values.length,
          );

          // Unique, non-empty, trimmed, and case-insensitive prefix matched
          const seen = new Set<string>();
          const lowerPrefix = prefix.toLowerCase();
          for (const value of result.values) {
            assert.ok(value.length > 0);
            assert.strictEqual(value, value.trim());
            assert.strictEqual(seen.has(value), false);
            seen.add(value);
            assert.ok(value.toLowerCase().startsWith(lowerPrefix));
          }

          // Strict monotonic ordering
          for (let i = 1; i < result.values.length; i += 1) {
            const prev = result.values[i - 1];
            const curr = result.values[i];
            assert.ok(prev !== undefined && curr !== undefined);
            const prevLower = prev.toLowerCase();
            const currLower = curr.toLowerCase();
            if (prevLower === currLower) {
              assert.ok(prev < curr);
            } else {
              assert.ok(prevLower < currLower);
            }
          }

          // Idempotent on bounded values
          const replay = filterAndBoundCompletions(
            result.values,
            prefix,
            expectedCap,
          );
          assert.deepStrictEqual(replay.values, result.values);
          assert.strictEqual(replay.total, result.values.length);
          assert.strictEqual(replay.hasMore, false);
        },
      ),
      { numRuns: 200 },
    );
  });
});
