import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import type { UpdateWorkItemOptions } from './types.ts';
import {
  buildUpdatePatchDocument,
  mergeTags,
  parseTags,
  requiresCurrentTags,
} from './work-item-patch-core.ts';

const tagArb = fc.string({ maxLength: 8 });
const tagsArb = fc.array(tagArb, { maxLength: 6 });
const cleanTagArb = fc
  .string({ minLength: 1, maxLength: 8 })
  .filter((t) => !t.includes(';') && t.trim() === t && t.length > 0);

const optionsArb: fc.Arbitrary<UpdateWorkItemOptions> = fc.record(
  {
    title: fc.string({ maxLength: 8 }),
    description: fc.string({ maxLength: 8 }),
    descriptionFormat: fc.constantFrom('html' as const, 'markdown' as const),
    assignedTo: fc.string({ maxLength: 8 }),
    areaPath: fc.string({ maxLength: 8 }),
    iterationPath: fc.string({ maxLength: 8 }),
    priority: fc.integer({ min: 0, max: 4 }),
    state: fc.string({ maxLength: 8 }),
    tags: tagsArb,
    tagsToAdd: tagsArb,
    tagsToRemove: tagsArb,
  },
  { requiredKeys: [] },
);

void describe('work-item-patch-core property tests', () => {
  void it('parseTags returns trimmed, non-empty, semicolon-free tags', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (raw) => {
        for (const tag of parseTags(raw)) {
          assert.ok(tag.length > 0);
          assert.equal(tag, tag.trim());
          assert.ok(!tag.includes(';'));
        }
      }),
      { numRuns: 150 },
    );
  });

  void it('parseTags round-trips a joined list of clean tags', async () => {
    await fc.assert(
      fc.property(fc.array(cleanTagArb, { maxLength: 6 }), (tags) => {
        assert.deepEqual(parseTags(tags.join('; ')), tags);
      }),
      { numRuns: 150 },
    );
  });

  void it('parseTags ignores non-string input', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer(),
          fc.boolean(),
          fc.constant(null),
          fc.constant(undefined),
        ),
        (raw) => {
          assert.deepEqual(parseTags(raw), []);
        },
      ),
      { numRuns: 50 },
    );
  });

  void it('mergeTags never mutates its inputs', async () => {
    await fc.assert(
      fc.property(tagsArb, tagsArb, tagsArb, (current, add, remove) => {
        const c = [...current];
        const a = [...add];
        const r = [...remove];
        mergeTags(c, a, r);
        assert.deepEqual(c, current);
        assert.deepEqual(a, add);
        assert.deepEqual(r, remove);
      }),
      { numRuns: 150 },
    );
  });

  void it('mergeTags removes every tag listed in tagsToRemove, ignoring case', async () => {
    await fc.assert(
      fc.property(tagsArb, tagsArb, tagsArb, (current, add, remove) => {
        const result = mergeTags(current, add, remove);
        const removed = new Set(remove.map((t) => t.trim().toLowerCase()));
        for (const tag of result) {
          assert.ok(!removed.has(tag.toLowerCase()));
        }
      }),
      { numRuns: 150 },
    );
  });

  void it('mergeTags keeps every added tag that is not also removed', async () => {
    await fc.assert(
      fc.property(tagsArb, tagsArb, tagsArb, (current, add, remove) => {
        const result = new Set(
          mergeTags(current, add, remove).map((t) => t.toLowerCase()),
        );
        const removed = new Set(remove.map((t) => t.trim().toLowerCase()));
        for (const tag of add) {
          const key = tag.trim().toLowerCase();
          if (key && !removed.has(key)) {
            assert.ok(result.has(key));
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  void it('mergeTags is idempotent when only adding', async () => {
    await fc.assert(
      fc.property(tagsArb, tagsArb, (current, add) => {
        const once = mergeTags(current, add, undefined);
        assert.deepEqual(mergeTags(once, add, undefined), once);
      }),
      { numRuns: 150 },
    );
  });

  void it('buildUpdatePatchDocument is empty exactly when nothing is updatable', async () => {
    await fc.assert(
      fc.property(optionsArb, fc.string({ maxLength: 12 }), (options, raw) => {
        const doc = buildUpdatePatchDocument(options, raw);
        const hasScalar =
          Boolean(options.title) ||
          Boolean(options.description) ||
          options.descriptionFormat === 'markdown' ||
          Boolean(options.assignedTo) ||
          Boolean(options.areaPath) ||
          Boolean(options.iterationPath) ||
          Boolean(options.priority) ||
          Boolean(options.state);
        assert.equal(
          doc.length === 0,
          !hasScalar && !requiresCurrentTags(options),
        );
      }),
      { numRuns: 150 },
    );
  });

  void it('buildUpdatePatchDocument emits at most one System.Tags operation, with replace iff tags already exist', async () => {
    await fc.assert(
      fc.property(optionsArb, fc.string({ maxLength: 12 }), (options, raw) => {
        const tagOps = buildUpdatePatchDocument(options, raw).filter(
          (op) => op.path === '/fields/System.Tags',
        );
        assert.equal(tagOps.length, requiresCurrentTags(options) ? 1 : 0);
        for (const op of tagOps) {
          assert.equal(op.op, raw === '' ? 'add' : 'replace');
        }
      }),
      { numRuns: 150 },
    );
  });

  void it('buildUpdatePatchDocument is deterministic and does not mutate options', async () => {
    await fc.assert(
      fc.property(optionsArb, fc.string({ maxLength: 12 }), (options, raw) => {
        const snapshot = JSON.stringify(options);
        const first = buildUpdatePatchDocument(options, raw);
        const second = buildUpdatePatchDocument(options, raw);
        assert.deepEqual(first, second);
        assert.equal(JSON.stringify(options), snapshot);
      }),
      { numRuns: 150 },
    );
  });

  void it('buildUpdatePatchDocument appends additional fields last, in key order', async () => {
    await fc.assert(
      fc.property(
        fc.dictionary(
          fc.stringMatching(/^[A-Za-z][A-Za-z0-9.]{0,8}$/),
          fc.oneof(
            fc.string({ maxLength: 4 }),
            fc.integer(),
            fc.boolean(),
            fc.constant(null),
          ),
          { maxKeys: 5 },
        ),
        (additionalFields) => {
          const doc = buildUpdatePatchDocument({
            title: 'x',
            additionalFields,
          });
          assert.deepEqual(
            doc.slice(1),
            Object.entries(additionalFields).map(([key, value]) => ({
              op: 'add',
              path: `/fields/${key}`,
              value,
            })),
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});
