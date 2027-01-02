import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  SAVED_QUERY_EXPAND_VALUES,
  normalizeQueryItem,
  planQueryExecution,
  planSavedQuery,
} from './saved-query-core.ts';
import type {
  QueryItemLike,
  SavedQueryExpand,
  SavedQueryItem,
} from './saved-query-core.ts';

const NUM_RUNS = 100;

const expandArb = fc.constantFrom<SavedQueryExpand>(
  'none',
  'wiql',
  'clauses',
  'all',
  'minimal',
);

const paddingArb = fc.constantFrom('', ' ', '\t', '\n  ');
const nonBlankArb = fc
  .string({ minLength: 1, maxLength: 20 })
  .filter((s) => s.trim().length > 0);

function hasKeyWithUndefined(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasKeyWithUndefined);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).some(
      (v) => v === undefined || hasKeyWithUndefined(v),
    );
  }
  return false;
}

const clauseArb = fc.oneof(
  fc.constant(null),
  fc.string({ maxLength: 8 }),
  fc.integer(),
  fc.boolean(),
  fc.array(fc.integer(), { maxLength: 3 }),
);

const dateArb = fc.oneof(
  fc.date({ noInvalidDate: true }),
  fc.string({ maxLength: 12 }),
);

const queryItemArb: fc.Arbitrary<QueryItemLike> = fc.letrec<{
  item: QueryItemLike;
}>((tie) => ({
  item: fc.record(
    {
      id: fc.string({ maxLength: 12 }),
      name: fc.string({ maxLength: 12 }),
      path: fc.string({ maxLength: 12 }),
      isFolder: fc.boolean(),
      isPublic: fc.boolean(),
      isInvalidSyntax: fc.boolean(),
      hasChildren: fc.boolean(),
      queryType: fc.integer({ min: -3, max: 8 }),
      wiql: fc.string({ maxLength: 20 }),
      columns: fc.array(
        fc.record(
          { referenceName: fc.string({ maxLength: 8 }) },
          { requiredKeys: [] },
        ),
        { maxLength: 4 },
      ),
      sortColumns: fc.array(
        fc.record(
          {
            descending: fc.boolean(),
            field: fc.record(
              { referenceName: fc.string({ maxLength: 8 }) },
              { requiredKeys: [] },
            ),
          },
          { requiredKeys: [] },
        ),
        { maxLength: 4 },
      ),
      clauses: clauseArb,
      sourceClauses: clauseArb,
      targetClauses: clauseArb,
      linkClauses: clauseArb,
      createdDate: dateArb,
      lastModifiedDate: dateArb,
      children: fc.array(tie('item'), { maxLength: 3 }),
    },
    { requiredKeys: [] },
  ),
})).item;

function countNodes(item: {
  children?: readonly unknown[] | null | undefined;
}): number {
  let total = 1;
  for (const child of item.children ?? []) {
    if (child !== null && typeof child === 'object') {
      total += countNodes(child);
    }
  }
  return total;
}

void describe('saved-query-core property tests', () => {
  void it('planSavedQuery accepts every in-range input and echoes it', async () => {
    await fc.assert(
      fc.property(
        fc.option(nonBlankArb, { nil: undefined }),
        paddingArb,
        paddingArb,
        fc.option(expandArb, { nil: undefined }),
        fc.option(fc.integer({ min: 0, max: 2 }), { nil: undefined }),
        fc.option(fc.integer({ min: 1, max: 200 }), { nil: undefined }),
        fc.option(fc.boolean(), { nil: undefined }),
        (query, left, right, expand, depth, top, execute) => {
          const rawQuery =
            query === undefined ? undefined : left + query + right;
          if (execute === true && query === undefined) {
            return;
          }
          const plan = planSavedQuery({
            query: rawQuery,
            expand,
            depth,
            top,
            execute,
          });
          assert.equal(plan.query, query?.trim());
          assert.equal(plan.expand, expand ?? 'wiql');
          assert.equal(
            plan.expandValue,
            SAVED_QUERY_EXPAND_VALUES[plan.expand],
          );
          assert.equal(plan.depth, depth ?? 1);
          assert.equal(plan.top, top ?? 50);
          assert.equal(plan.execute, execute ?? false);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  void it('planSavedQuery rejects out-of-range or fractional depth and top', async () => {
    const badNumberArb = fc.oneof(
      fc.integer({ min: -1000, max: -1 }),
      fc.integer({ min: 201, max: 100000 }),
      fc
        .double({ noNaN: true, min: 0.01, max: 199.99 })
        .filter((n) => !Number.isInteger(n)),
      fc.constant(Number.NaN),
    );
    await fc.assert(
      fc.property(badNumberArb, (value) => {
        assert.throws(() => planSavedQuery({ top: value }), /top must be/);
        if (!Number.isInteger(value) || value < 0 || value > 2) {
          assert.throws(
            () => planSavedQuery({ depth: value }),
            /depth must be/,
          );
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  void it('planSavedQuery is idempotent on its own output', async () => {
    await fc.assert(
      fc.property(
        fc.option(nonBlankArb, { nil: undefined }),
        expandArb,
        fc.integer({ min: 0, max: 2 }),
        fc.integer({ min: 1, max: 200 }),
        (query, expand, depth, top) => {
          const first = planSavedQuery({ query, expand, depth, top });
          const second = planSavedQuery(first);
          assert.deepEqual(second, first);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  void it('normalizeQueryItem output is JSON-safe, undefined-free, and keeps the tree shape', async () => {
    await fc.assert(
      fc.property(queryItemArb, (item) => {
        const normalized = normalizeQueryItem(item);
        assert.equal(typeof normalized.isFolder, 'boolean');
        assert.equal(hasKeyWithUndefined(normalized), false);
        const text = JSON.stringify(normalized);
        assert.deepEqual(JSON.parse(text) as SavedQueryItem, normalized);
        assert.equal(countNodes(normalized), countNodes(item));
        for (const column of normalized.columns ?? []) {
          assert.notEqual(column, '');
        }
        assert.ok(
          (normalized.columns?.length ?? 0) <= (item.columns?.length ?? 0),
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });

  void it('normalizeQueryItem is deterministic and does not mutate input', async () => {
    await fc.assert(
      fc.property(queryItemArb, (item) => {
        const before = JSON.stringify(item);
        const first = normalizeQueryItem(item);
        const second = normalizeQueryItem(item);
        assert.deepEqual(first, second);
        assert.equal(JSON.stringify(item), before);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  void it('planQueryExecution agrees with the shape of the item', async () => {
    await fc.assert(
      fc.property(
        fc.option(fc.boolean(), { nil: undefined }),
        fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
        fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
        (isFolder, wiql, id) => {
          const item: QueryItemLike = { isFolder, wiql, id };
          const run = () => planQueryExecution(item);
          if (isFolder === true) {
            assert.throws(run, /Cannot execute query folder/);
          } else if (wiql !== undefined && wiql.trim() !== '') {
            assert.deepEqual(run(), { kind: 'wiql', wiql: wiql.trim() });
          } else if (id !== undefined && id !== '') {
            assert.deepEqual(run(), { kind: 'queryId', queryId: id });
          } else {
            assert.throws(run, AzureDevOpsValidationError);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
