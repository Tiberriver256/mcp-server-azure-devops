import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { CompleteResultSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  MCP_MAX_COMPLETION_VALUES,
  filterAndBoundCompletions,
} from './completion-core.ts';

/**
 * Independent reference oracle for completion filtering, deduplication,
 * deterministic case-insensitive ranking, and 100-item MCP pagination.
 */
function oracleFilterAndBoundCompletions(
  candidates: readonly string[],
  prefix: string,
  maxValues = 100,
): {
  readonly values: readonly string[];
  readonly total: number;
  readonly hasMore: boolean;
} {
  const cap = Number.isFinite(maxValues)
    ? Math.min(100, Math.max(1, Math.trunc(maxValues)))
    : 100;
  const lowerPrefix = prefix.toLowerCase();

  const deduped: string[] = [];
  for (const item of candidates) {
    const clean = item.trim();
    if (clean === '') {
      continue;
    }
    if (!clean.toLowerCase().startsWith(lowerPrefix)) {
      continue;
    }
    if (!deduped.includes(clean)) {
      deduped.push(clean);
    }
  }

  deduped.sort((left, right) => {
    const l = left.toLowerCase();
    const r = right.toLowerCase();
    if (l < r) {
      return -1;
    }
    if (l > r) {
      return 1;
    }
    if (left < right) {
      return -1;
    }
    if (left > right) {
      return 1;
    }
    return 0;
  });

  const values = deduped.slice(0, cap);
  return {
    values,
    total: deduped.length,
    hasMore: deduped.length > values.length,
  };
}

void describe('completion-core differential tests vs reference oracle and CompleteResultSchema', () => {
  void it('matches the independent reference oracle and official MCP CompleteResultSchema across fuzzed candidate lists', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 0, maxLength: 20 }), {
          minLength: 0,
          maxLength: 140,
        }),
        fc.string({ minLength: 0, maxLength: 5 }),
        fc.oneof(
          fc.integer({ min: -10, max: 140 }),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY),
        ),
        (candidates, prefix, maxValues) => {
          const sut = filterAndBoundCompletions(candidates, prefix, maxValues);
          const oracle = oracleFilterAndBoundCompletions(
            candidates,
            prefix,
            maxValues,
          );

          assert.deepStrictEqual(sut, oracle);
          assert.ok(sut.values.length <= MCP_MAX_COMPLETION_VALUES);

          const parsed = CompleteResultSchema.parse({
            completion: {
              values: [...sut.values],
              total: sut.total,
              hasMore: sut.hasMore,
            },
          });
          assert.deepStrictEqual(parsed.completion.values, [...oracle.values]);
          assert.strictEqual(parsed.completion.total, oracle.total);
          assert.strictEqual(parsed.completion.hasMore, oracle.hasMore);
        },
      ),
      { numRuns: 200 },
    );
  });
});
