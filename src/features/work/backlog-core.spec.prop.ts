import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  MAX_BACKLOG_TOP,
  normalizeBacklogLevels,
  normalizeBacklogWorkItems,
  validateReorderRequest,
} from './backlog-core.ts';

const linkArb = fc.record({
  target: fc.record({ id: fc.integer({ min: 1, max: 60 }) }),
  source: fc.option(fc.record({ id: fc.integer({ min: 61, max: 90 }) }), {
    nil: undefined,
  }),
});

void describe('backlog-core properties', () => {
  void it('pages partition the deduplicated backlog without gaps or overlap', async () => {
    await fc.assert(
      fc.property(
        fc.array(linkArb, { maxLength: 80 }),
        fc.integer({ min: 1, max: MAX_BACKLOG_TOP }),
        (links, top) => {
          const raw = {
            workItems: links.map((link) =>
              link.source !== undefined
                ? { target: link.target, source: link.source }
                : { target: link.target },
            ),
          };
          const unique = [...new Set(links.map((link) => link.target.id))];
          const collected: number[] = [];
          let skip = 0;
          for (let guard = 0; guard < 100; guard += 1) {
            const page = normalizeBacklogWorkItems(raw, 'b', { top, skip });
            assert.strictEqual(page.total, unique.length);
            assert.strictEqual(page.count, page.workItemIds.length);
            assert.ok(page.count <= top);
            collected.push(...page.workItemIds);
            if (!page.hasMore) {
              assert.strictEqual(page.nextSkip, undefined);
              break;
            }
            assert.strictEqual(page.nextSkip, skip + page.count);
            skip = page.nextSkip ?? skip;
          }
          assert.deepStrictEqual(collected, unique);
        },
      ),
    );
  });

  void it('accepts a reorder request exactly when ids are unique positive integers and an anchor exists', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: -2, max: 12 }), { maxLength: 8 }),
        fc.option(fc.integer({ min: 0, max: 12 }), { nil: undefined }),
        (ids, previousId) => {
          const valid =
            ids.length >= 1 &&
            ids.every((id) => id >= 1) &&
            new Set(ids).size === ids.length &&
            previousId !== undefined &&
            !ids.includes(previousId);
          if (valid) {
            assert.deepStrictEqual(
              validateReorderRequest({ ids, previousId }).ids,
              ids,
            );
          } else {
            assert.throws(() => validateReorderRequest({ ids, previousId }));
          }
        },
      ),
    );
  });

  void it('normalized levels are sorted by rank descending with ids unique to the input', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            id: fc
              .string({ minLength: 1, maxLength: 6 })
              .filter((s) => s.trim() === s && s.length > 0),
            name: fc.string({ maxLength: 6 }),
            rank: fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }),
          }),
          { selector: (level) => level.id, maxLength: 12 },
        ),
        (levels) => {
          const out = normalizeBacklogLevels(
            levels.map((level) => ({
              id: level.id,
              name: level.name,
              ...(level.rank !== undefined ? { rank: level.rank } : {}),
            })),
          );
          assert.strictEqual(out.length, levels.length);
          for (let i = 1; i < out.length; i += 1) {
            const prevItem = out[i - 1];
            const nextItem = out[i];
            assert.ok(prevItem && nextItem);
            const prev = prevItem.rank ?? Number.NEGATIVE_INFINITY;
            const next = nextItem.rank ?? Number.NEGATIVE_INFINITY;
            assert.ok(prev >= next);
          }
        },
      ),
    );
  });
});
