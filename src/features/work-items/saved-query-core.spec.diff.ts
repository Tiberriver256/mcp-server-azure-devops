import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import {
  QueryExpand,
  QueryType,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import {
  GetSavedQueryOutputSchema,
  SavedQueryItemOutputSchema,
} from './output-schemas.ts';
import {
  SAVED_QUERY_EXPAND_VALUES,
  normalizeQueryItem,
  planSavedQuery,
} from './saved-query-core.ts';
import type { QueryItemLike } from './saved-query-core.ts';

const NUM_RUNS = 100;

const SCALAR_KEYS = [
  'id',
  'name',
  'path',
  'isPublic',
  'isInvalidSyntax',
  'hasChildren',
  'wiql',
  'clauses',
  'sourceClauses',
  'targetClauses',
  'linkClauses',
] as const;

function lowerFirst(value: string): string {
  return value.charAt(0).toLowerCase() + value.slice(1);
}

/**
 * Independent oracle: iterates key lists, uses the SDK enum reverse mapping
 * for query type names, and uses `Date` parsing for dates.
 */
function oracleNormalize(item: QueryItemLike): Record<string, unknown> {
  const out: Record<string, unknown> = { isFolder: item.isFolder === true };
  const source = item as unknown as Record<string, unknown>;
  for (const key of SCALAR_KEYS) {
    if (source[key] !== undefined && source[key] !== null) {
      out[key] = source[key];
    }
  }
  if (typeof item.queryType === 'number') {
    const sdkName = (
      QueryType as unknown as Record<number, string | undefined>
    )[item.queryType];
    out['queryType'] =
      sdkName === undefined ? `${item.queryType}` : lowerFirst(sdkName);
  } else if (typeof item.queryType === 'string') {
    out['queryType'] = item.queryType;
  }
  if (Array.isArray(item.columns)) {
    out['columns'] = item.columns
      .map((c) => c?.referenceName)
      .filter((n): n is string => typeof n === 'string' && n.length > 0);
  }
  if (Array.isArray(item.sortColumns)) {
    const sorted: Array<{ field: string; descending: boolean }> = [];
    for (const c of item.sortColumns) {
      const field = c?.field?.referenceName;
      if (typeof field === 'string' && field.length > 0) {
        sorted.push({ field, descending: c?.descending === true });
      }
    }
    out['sortColumns'] = sorted;
  }
  for (const key of ['createdDate', 'lastModifiedDate'] as const) {
    const value = item[key];
    if (typeof value === 'string') {
      out[key] = value;
    } else if (
      value !== null &&
      value !== undefined &&
      !Number.isNaN(value.getTime())
    ) {
      out[key] = new Date(value.getTime()).toISOString();
    }
  }
  if (Array.isArray(item.children)) {
    out['children'] = item.children
      .filter((child): child is QueryItemLike => child !== null)
      .map(oracleNormalize);
  }
  return out;
}

const clauseArb = fc.oneof(
  fc.constant(null),
  fc.string({ maxLength: 8 }),
  fc.integer(),
  fc.array(fc.integer(), { maxLength: 3 }),
);
const dateArb = fc.oneof(
  fc.date({ noInvalidDate: true }),
  fc.string({ maxLength: 12 }),
);
const refArb = fc.record(
  { referenceName: fc.string({ maxLength: 8 }) },
  { requiredKeys: [] },
);

const queryItemArb: fc.Arbitrary<QueryItemLike> = fc.letrec<{
  item: QueryItemLike;
}>((tie) => ({
  item: fc.record(
    {
      id: fc.uuid(),
      name: fc.string({ maxLength: 12 }),
      path: fc.string({ maxLength: 12 }),
      isFolder: fc.boolean(),
      isPublic: fc.boolean(),
      isInvalidSyntax: fc.boolean(),
      hasChildren: fc.boolean(),
      queryType: fc.integer({ min: -2, max: 6 }),
      wiql: fc.string({ maxLength: 20 }),
      columns: fc.array(refArb, { maxLength: 4 }),
      sortColumns: fc.array(
        fc.record(
          { descending: fc.boolean(), field: refArb },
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

void describe('saved-query-core differential tests', () => {
  void it('SAVED_QUERY_EXPAND_VALUES matches the SDK QueryExpand enum', () => {
    assert.deepEqual(SAVED_QUERY_EXPAND_VALUES, {
      none: QueryExpand.None,
      wiql: QueryExpand.Wiql,
      clauses: QueryExpand.Clauses,
      all: QueryExpand.All,
      minimal: QueryExpand.Minimal,
    });
    for (const [name, value] of Object.entries(SAVED_QUERY_EXPAND_VALUES)) {
      assert.equal(lowerFirst(QueryExpand[value] ?? ''), name);
    }
  });

  void it('planSavedQuery expandValue is a valid SDK QueryExpand member', () => {
    for (const expand of Object.keys(SAVED_QUERY_EXPAND_VALUES) as Array<
      keyof typeof SAVED_QUERY_EXPAND_VALUES
    >) {
      const { expandValue } = planSavedQuery({ expand });
      assert.equal(typeof QueryExpand[expandValue], 'string');
    }
  });

  void it('query type names match the SDK QueryType enum', () => {
    assert.equal(QueryType.Flat, 1);
    assert.equal(QueryType.Tree, 2);
    assert.equal(QueryType.OneHop, 3);
    for (const sdkValue of [QueryType.Flat, QueryType.Tree, QueryType.OneHop]) {
      const normalized = normalizeQueryItem({ queryType: sdkValue });
      assert.equal(normalized.queryType, lowerFirst(QueryType[sdkValue] ?? ''));
    }
  });

  void it('normalizeQueryItem matches the oracle on random hierarchies', async () => {
    await fc.assert(
      fc.property(queryItemArb, (item) => {
        assert.deepEqual(normalizeQueryItem(item), oracleNormalize(item));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  void it('normalized items serialize to JSON and satisfy SavedQueryItemOutputSchema', async () => {
    await fc.assert(
      fc.property(queryItemArb, (item) => {
        const normalized = normalizeQueryItem(item);
        const text = JSON.stringify(normalized);
        const json = JSON.parse(text) as unknown;
        assert.deepEqual(json, normalized);
        const parsed = SavedQueryItemOutputSchema.safeParse(json);
        assert.equal(
          parsed.success,
          true,
          parsed.success ? undefined : parsed.error.message,
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });

  void it('validates normalized query items with null API fields under AJV GetSavedQueryOutputSchema', () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(GetSavedQueryOutputSchema),
    );
    const normalized = normalizeQueryItem({
      id: 'q-null-fields',
      name: 'Nullable Query',
      path: null,
      isFolder: false,
      isPublic: null,
      isInvalidSyntax: null,
      hasChildren: null,
      queryType: null,
      wiql: null,
      columns: null,
      sortColumns: null,
      clauses: null,
      sourceClauses: null,
      targetClauses: null,
      linkClauses: null,
      children: null,
    });
    const result = validator({
      mode: 'query',
      count: 1,
      query: normalized,
    });
    assert.strictEqual(
      result.valid,
      true,
      result.valid ? undefined : result.errorMessage,
    );
  });
});
