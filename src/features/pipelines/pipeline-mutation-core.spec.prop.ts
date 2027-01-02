import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  normalizePipelineFolder,
  validatePipelineName,
} from './pipeline-mutation-core.ts';

const safeSegmentArb = fc
  .stringMatching(/^[A-Za-z0-9 _-]{1,20}$/)
  .filter((s) => s.trim().length > 0 && s.trim() !== '.' && s.trim() !== '..');

void describe('pipeline-mutation-core property tests', () => {
  void it('normalizePipelineFolder is idempotent and always begins with backslash', async () => {
    await fc.assert(
      fc.property(
        fc.array(safeSegmentArb, { minLength: 0, maxLength: 5 }),
        fc.constantFrom('/', '\\'),
        (segments, sep) => {
          const raw = segments.join(sep);
          const once = normalizePipelineFolder(raw);
          const twice = normalizePipelineFolder(once);
          assert.strictEqual(twice, once);
          assert.ok(once.startsWith('\\'));
          assert.strictEqual(once.includes('/'), false);
        },
      ),
    );
  });

  void it('validatePipelineName is idempotent for all valid names', async () => {
    await fc.assert(
      fc.property(safeSegmentArb, (name) => {
        const once = validatePipelineName(name);
        const twice = validatePipelineName(once);
        assert.strictEqual(twice, once);
        assert.strictEqual(once, name.trim());
      }),
    );
  });
});
