import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  WorkItemLink,
  WorkItemQueryResult,
  WorkItemReference,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import fc from 'fast-check';
import {
  DEFAULT_WORK_ITEM_FIELDS,
  MAX_WIQL_TOP,
  MAX_WORK_ITEM_BATCH_SIZE,
  chunkWorkItemIds,
  computeWiqlTop,
  constructDefaultWiql,
  escapeWiqlString,
  getQueryWorkItemRefs,
  isLinkWiqlQuery,
  mergeWorkItemFields,
  paginateWorkItemIds,
} from './query-result.ts';

const positiveIdArb = fc.integer({ min: 1, max: 1000 });

const workItemRefArb: fc.Arbitrary<WorkItemReference> = fc.record({
  id: fc.option(positiveIdArb, { nil: undefined }),
  url: fc.option(fc.constant('https://dev.azure.com/org/_apis/wit/workItems'), {
    nil: undefined,
  }),
});

const relationArb: fc.Arbitrary<WorkItemLink> = fc.record({
  rel: fc.option(
    fc.constantFrom(
      'System.LinkTypes.Hierarchy-Forward',
      'System.LinkTypes.Related',
      'System.LinkTypes.Dependency-Forward',
    ),
    { nil: undefined },
  ),
  source: fc.option(workItemRefArb, { nil: undefined }),
  target: fc.option(workItemRefArb, { nil: undefined }),
});

void describe('list-work-items query-result properties', () => {
  void it('getQueryWorkItemRefs deduplicates relation targets, preserves first-appearance order, and is idempotent', () => {
    fc.assert(
      fc.property(
        fc.array(relationArb, { minLength: 0, maxLength: 60 }),
        (relations) => {
          const queryResult: WorkItemQueryResult = {
            queryResultType: 2,
            workItemRelations: relations,
          };

          const refs = getQueryWorkItemRefs(queryResult);
          const ids = refs.map((r) => r.id);

          // Every extracted ref must have a valid finite numeric ID with zero duplicates
          for (const id of ids) {
            assert.strictEqual(typeof id, 'number');
            assert.strictEqual(Number.isFinite(id), true);
          }
          assert.strictEqual(new Set(ids).size, ids.length);

          // Exact set equality against all valid target IDs in relations
          const expectedOrder: number[] = [];
          const seen = new Set<number>();
          for (const rel of relations) {
            const id = rel.target?.id;
            if (typeof id === 'number' && !seen.has(id)) {
              seen.add(id);
              expectedOrder.push(id);
            }
          }
          assert.deepStrictEqual(ids, expectedOrder);

          // Idempotence: feeding extracted refs back as root relations yields identical refs
          const reExtracted = getQueryWorkItemRefs({
            queryResultType: 2,
            workItemRelations: refs.map((target) => ({ target })),
          });
          assert.deepStrictEqual(reExtracted, refs);
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('getQueryWorkItemRefs tolerates runtime null relations and null target/id fields without throwing', () => {
    const noisyRelationArb = fc.oneof(
      relationArb,
      fc.constant(null as unknown as WorkItemLink),
      fc.constant({ target: null } as unknown as WorkItemLink),
      fc.constant({ target: { id: null } } as unknown as WorkItemLink),
      fc.constant({ target: { id: Number.NaN } }),
    );

    fc.assert(
      fc.property(
        fc.array(noisyRelationArb, { minLength: 0, maxLength: 40 }),
        (relations) => {
          const refs = getQueryWorkItemRefs({
            workItemRelations: relations,
          });
          for (const ref of refs) {
            assert.strictEqual(typeof ref.id, 'number');
            assert.strictEqual(Number.isFinite(ref.id), true);
          }
          assert.strictEqual(new Set(refs.map((r) => r.id)).size, refs.length);
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('getQueryWorkItemRefs prefers non-empty flat workItems and falls back to workItemRelations when workItems is empty or missing', () => {
    fc.assert(
      fc.property(
        fc.array(
          positiveIdArb.map((id) => ({ id })),
          { minLength: 1, maxLength: 20 },
        ),
        fc.array(relationArb, { minLength: 0, maxLength: 20 }),
        (flatItems, relations) => {
          assert.deepStrictEqual(
            getQueryWorkItemRefs({
              workItems: flatItems,
              workItemRelations: relations,
            }),
            flatItems,
          );

          assert.deepStrictEqual(
            getQueryWorkItemRefs({
              workItems: [],
              workItemRelations: relations,
            }),
            getQueryWorkItemRefs({
              workItemRelations: relations,
            }),
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('paginateWorkItemIds and chunkWorkItemIds obey exact slice bounds and 200-ID batch caps', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.integer({ min: 1, max: 10000 }).map((id) => ({ id })),
          { minLength: 0, maxLength: 520 },
        ),
        fc.option(fc.integer({ min: 0, max: 600 }), { nil: undefined }),
        fc.option(fc.integer({ min: 0, max: 600 }), { nil: undefined }),
        (refs, skip, top) => {
          const ids = paginateWorkItemIds(refs, { skip, top });
          const effectiveSkip = skip ?? 0;
          const effectiveTop = top ?? MAX_WORK_ITEM_BATCH_SIZE;
          const expectedCount = Math.max(
            0,
            Math.min(effectiveTop, Math.max(0, refs.length - effectiveSkip)),
          );

          assert.strictEqual(ids.length, expectedCount);

          const batches = chunkWorkItemIds(ids);
          assert.deepStrictEqual(batches.flat(), ids);

          if (ids.length === 0) {
            assert.deepStrictEqual(batches, []);
          } else {
            for (let i = 0; i < batches.length; i++) {
              const batch = batches[i];
              assert.ok(batch.length >= 1);
              assert.ok(batch.length <= MAX_WORK_ITEM_BATCH_SIZE);
              if (i < batches.length - 1) {
                assert.strictEqual(batch.length, MAX_WORK_ITEM_BATCH_SIZE);
              }
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('constructDefaultWiql and escapeWiqlString round-trip arbitrary project names losslessly', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 80 }), (projectId) => {
        const wiql = constructDefaultWiql(projectId);
        const prefix =
          "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '";
        const suffix = "' ORDER BY [System.Id]";
        assert.strictEqual(wiql.startsWith(prefix), true);
        assert.strictEqual(wiql.endsWith(suffix), true);

        const rawLiteral = wiql.slice(prefix.length, -suffix.length);
        assert.strictEqual(rawLiteral, escapeWiqlString(projectId));
        // Unescaping doubled single quotes recovers the exact original projectId
        assert.strictEqual(rawLiteral.replace(/''/g, "'"), projectId);
      }),
      { numRuns: 200 },
    );
  });

  void it('mergeWorkItemFields keeps all default fields first, includes every requested field, and removes duplicates', () => {
    const fieldNameArb = fc.oneof(
      fc.constantFrom(...DEFAULT_WORK_ITEM_FIELDS),
      fc.stringMatching(/^[A-Za-z][A-Za-z0-9.]{1,30}$/),
    );

    fc.assert(
      fc.property(
        fc.option(fc.array(fieldNameArb, { minLength: 0, maxLength: 20 }), {
          nil: undefined,
        }),
        (requested) => {
          const merged = mergeWorkItemFields(requested);
          assert.deepStrictEqual(
            merged.slice(0, DEFAULT_WORK_ITEM_FIELDS.length),
            [...DEFAULT_WORK_ITEM_FIELDS],
          );
          assert.strictEqual(new Set(merged).size, merged.length);
          for (const field of requested ?? []) {
            assert.strictEqual(merged.includes(field), true);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('computeWiqlTop caps flat WIQL queries at skip + top up to MAX_WIQL_TOP and omits top for link queries or out-of-range values', () => {
    fc.assert(
      fc.property(
        fc.option(fc.integer({ min: -50, max: 25000 }), { nil: undefined }),
        fc.option(fc.integer({ min: -50, max: 25000 }), { nil: undefined }),
        (skip, top) => {
          const flatQuery =
            'SELECT [System.Id] FROM WorkItems ORDER BY [System.Id]';
          const linkQuery =
            'SELECT [System.Id] FROM WorkItemLinks MODE (MustContain)';

          assert.strictEqual(isLinkWiqlQuery(flatQuery), false);
          assert.strictEqual(isLinkWiqlQuery(linkQuery), true);
          assert.strictEqual(
            computeWiqlTop(linkQuery, { skip, top }),
            undefined,
          );

          const effectiveSkip = skip ?? 0;
          const effectiveTop = top ?? MAX_WORK_ITEM_BATCH_SIZE;
          const expected =
            effectiveSkip >= 0 &&
            effectiveTop > 0 &&
            effectiveSkip + effectiveTop <= MAX_WIQL_TOP
              ? effectiveSkip + effectiveTop
              : undefined;
          assert.strictEqual(
            computeWiqlTop(flatQuery, { skip, top }),
            expected,
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});
