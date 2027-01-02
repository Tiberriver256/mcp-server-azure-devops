import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import type { Build } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import {
  normalizeMyPipelineRuns,
  normalizePipelineBranchFilter,
} from './my-pipeline-runs.ts';

void describe('my-pipeline-runs property tests', () => {
  void it('normalizes branches idempotently to refs/*', async () => {
    await fc.assert(
      fc.property(
        fc
          .string({ minLength: 1, maxLength: 40 })
          .filter((s) => s.trim().length > 0),
        (raw) => {
          const once = normalizePipelineBranchFilter(raw);
          assert.ok(once !== undefined && once.startsWith('refs/'));
          assert.strictEqual(normalizePipelineBranchFilter(once), once);
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('sorts pipeline runs deterministically regardless of input permutation', async () => {
    const buildArb: fc.Arbitrary<Build> = fc
      .record({
        id: fc.integer({ min: 1, max: 50_000 }),
        status: fc.constantFrom(1, 2, 32),
        queueTime: fc.option(
          fc
            .integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })
            .map((ms) => new Date(ms)),
          { nil: undefined },
        ),
      })
      .map(({ id, status, queueTime }) => ({
        id,
        status,
        ...(queueTime !== undefined ? { queueTime } : {}),
      }));

    await fc.assert(
      fc.property(
        fc.uniqueArray(buildArb, {
          selector: (b) => b.id ?? 0,
          maxLength: 25,
        }),
        fc.integer({ min: 1, max: 25 }),
        (builds, top) => {
          const forward = normalizeMyPipelineRuns(builds, {
            userId: 'u1',
            projectId: 'Demo',
            top,
          });
          const reversed = normalizeMyPipelineRuns([...builds].reverse(), {
            userId: 'u1',
            projectId: 'Demo',
            top,
          });
          assert.deepStrictEqual(
            forward.runs.map((r) => r.id),
            reversed.runs.map((r) => r.id),
          );
          assert.strictEqual(forward.count, forward.runs.length);
          assert.ok(forward.runs.length <= top);
        },
      ),
      { numRuns: 100 },
    );
  });
});
