import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  MAX_BUILD_CHANGES_TOP,
  normalizeBuildChanges,
  validateBuildChangesInput,
} from './build-changes-core.ts';

void describe('build-changes-core property tests', () => {
  void it('validateBuildChangesInput accepts all positive buildIds and top in 1..200', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: MAX_BUILD_CHANGES_TOP }),
        fc.boolean(),
        (buildId, top, includeSourceChange) => {
          const out = validateBuildChangesInput({
            buildId,
            top,
            includeSourceChange,
          });
          assert.strictEqual(out.buildId, buildId);
          assert.strictEqual(out.top, top);
          assert.strictEqual(out.includeSourceChange, includeSourceChange);
        },
      ),
    );
  });

  void it('normalizeBuildChanges preserves count equal to input length', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.string({ minLength: 4, maxLength: 40 }),
            message: fc.string({ maxLength: 80 }),
          }),
          { maxLength: 50 },
        ),
        (rawChanges) => {
          const result = normalizeBuildChanges(rawChanges, {
            projectId: 'Proj',
            buildId: 7,
          });
          assert.strictEqual(result.count, rawChanges.length);
          assert.strictEqual(result.changes.length, rawChanges.length);
        },
      ),
    );
  });
});
