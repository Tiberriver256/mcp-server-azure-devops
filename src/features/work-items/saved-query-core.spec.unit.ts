import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  DEFAULT_SAVED_QUERY_DEPTH,
  DEFAULT_SAVED_QUERY_EXPAND,
  DEFAULT_SAVED_QUERY_TOP,
  MAX_SAVED_QUERY_DEPTH,
  MAX_SAVED_QUERY_TOP,
  SAVED_QUERY_EXPAND_VALUES,
  normalizeQueryItem,
  planQueryExecution,
  planSavedQuery,
} from './saved-query-core.ts';

void describe('saved-query-core planSavedQuery', () => {
  void it('applies defaults when input is empty', () => {
    assert.deepEqual(planSavedQuery({}), {
      expand: DEFAULT_SAVED_QUERY_EXPAND,
      expandValue: SAVED_QUERY_EXPAND_VALUES.wiql,
      depth: DEFAULT_SAVED_QUERY_DEPTH,
      execute: false,
      top: DEFAULT_SAVED_QUERY_TOP,
    });
    assert.equal(DEFAULT_SAVED_QUERY_DEPTH, 1);
    assert.equal(DEFAULT_SAVED_QUERY_TOP, 50);
    assert.equal(MAX_SAVED_QUERY_DEPTH, 2);
    assert.equal(MAX_SAVED_QUERY_TOP, 200);
  });

  void it('trims the query and keeps explicit values', () => {
    assert.deepEqual(
      planSavedQuery({
        query: '  Shared Queries/My Query  ',
        expand: 'all',
        depth: 2,
        execute: true,
        top: 200,
      }),
      {
        query: 'Shared Queries/My Query',
        expand: 'all',
        expandValue: 3,
        depth: 2,
        execute: true,
        top: 200,
      },
    );
  });

  void it('omits query when it is empty or whitespace only', () => {
    assert.equal('query' in planSavedQuery({ query: '' }), false);
    assert.equal('query' in planSavedQuery({ query: '   \t\n' }), false);
  });

  void it('maps every expand name to its numeric value', () => {
    for (const [name, value] of Object.entries(SAVED_QUERY_EXPAND_VALUES)) {
      const plan = planSavedQuery({
        expand: name as keyof typeof SAVED_QUERY_EXPAND_VALUES,
      });
      assert.equal(plan.expandValue, value);
    }
  });

  void it('accepts depth boundaries 0, 1 and 2', () => {
    for (const depth of [0, 1, 2]) {
      assert.equal(planSavedQuery({ depth }).depth, depth);
    }
  });

  void it('rejects invalid depth values', () => {
    for (const depth of [3, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => planSavedQuery({ depth }),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message === 'depth must be an integer between 0 and 2',
      );
    }
  });

  void it('accepts top boundaries 1 and 200', () => {
    assert.equal(planSavedQuery({ top: 1 }).top, 1);
    assert.equal(planSavedQuery({ top: 200 }).top, 200);
  });

  void it('rejects invalid top values', () => {
    for (const top of [0, 201, -5, 2.5, Number.NaN]) {
      assert.throws(
        () => planSavedQuery({ top }),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message === 'top must be an integer between 1 and 200',
      );
    }
  });

  void it('rejects execute without a query', () => {
    assert.throws(
      () => planSavedQuery({ execute: true }),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message.startsWith('execute requires query'),
    );
    assert.throws(
      () => planSavedQuery({ execute: true, query: '   ' }),
      AzureDevOpsValidationError,
    );
  });

  void it('allows execute: false without a query', () => {
    assert.equal(planSavedQuery({ execute: false }).execute, false);
  });
});

void describe('saved-query-core normalizeQueryItem', () => {
  void it('returns only isFolder=false for an empty item', () => {
    assert.deepEqual(normalizeQueryItem({}), { isFolder: false });
  });

  void it('treats non-true isFolder as false and true as true', () => {
    assert.equal(normalizeQueryItem({ isFolder: true }).isFolder, true);
    assert.equal(normalizeQueryItem({ isFolder: false }).isFolder, false);
  });

  void it('copies every optional field when present', () => {
    const clauses = { a: 1 };
    const sourceClauses = { b: 2 };
    const targetClauses = { c: 3 };
    const linkClauses = { d: 4 };
    assert.deepEqual(
      normalizeQueryItem({
        id: 'q1',
        name: 'Mine',
        path: 'Shared Queries/Mine',
        isFolder: false,
        isPublic: true,
        isInvalidSyntax: false,
        hasChildren: false,
        queryType: 2,
        wiql: 'SELECT 1',
        columns: [{ referenceName: 'System.Id' }],
        sortColumns: [
          { field: { referenceName: 'System.Title' }, descending: true },
        ],
        clauses,
        sourceClauses,
        targetClauses,
        linkClauses,
        createdDate: '2024-01-01T00:00:00.000Z',
        lastModifiedDate: '2024-02-01T00:00:00.000Z',
        children: [],
      }),
      {
        isFolder: false,
        id: 'q1',
        name: 'Mine',
        path: 'Shared Queries/Mine',
        isPublic: true,
        isInvalidSyntax: false,
        hasChildren: false,
        queryType: 'tree',
        wiql: 'SELECT 1',
        columns: ['System.Id'],
        sortColumns: [{ field: 'System.Title', descending: true }],
        clauses,
        sourceClauses,
        targetClauses,
        linkClauses,
        createdDate: '2024-01-01T00:00:00.000Z',
        lastModifiedDate: '2024-02-01T00:00:00.000Z',
        children: [],
      },
    );
  });

  void it('converts Date and string dates to ISO strings and safely omits null or invalid dates', () => {
    const normalized = normalizeQueryItem({
      createdDate: new Date('2024-03-04T05:06:07.000Z'),
      lastModifiedDate: 'already-a-string',
    });
    assert.equal(normalized.createdDate, '2024-03-04T05:06:07.000Z');
    assert.equal(normalized.lastModifiedDate, 'already-a-string');

    const withNullAndInvalid = normalizeQueryItem({
      createdDate: null,
      lastModifiedDate: new Date('invalid'),
    });
    assert.equal(withNullAndInvalid.createdDate, undefined);
    assert.equal(withNullAndInvalid.lastModifiedDate, undefined);
  });

  void it('maps known query types to names', () => {
    assert.equal(normalizeQueryItem({ queryType: 1 }).queryType, 'flat');
    assert.equal(normalizeQueryItem({ queryType: 2 }).queryType, 'tree');
    assert.equal(normalizeQueryItem({ queryType: 3 }).queryType, 'oneHop');
  });

  void it('falls back to String(n) for unknown query types', () => {
    assert.equal(normalizeQueryItem({ queryType: 99 }).queryType, '99');
    assert.equal(normalizeQueryItem({ queryType: 0 }).queryType, '0');
  });

  void it('filters columns without a reference name', () => {
    const normalized = normalizeQueryItem({
      columns: [
        { referenceName: 'A' },
        {},
        { referenceName: '' },
        { referenceName: 'B' },
      ],
    });
    assert.deepEqual(normalized.columns, ['A', 'B']);
  });

  void it('filters sortColumns without a field reference name', () => {
    const normalized = normalizeQueryItem({
      sortColumns: [
        { field: { referenceName: 'A' } },
        { descending: true },
        { field: {} },
        { field: { referenceName: '' }, descending: true },
        { field: { referenceName: 'B' }, descending: true },
        { field: { referenceName: 'C' }, descending: false },
      ],
    });
    assert.deepEqual(normalized.sortColumns, [
      { field: 'A', descending: false },
      { field: 'B', descending: true },
      { field: 'C', descending: false },
    ]);
  });

  void it('keeps empty columns and sortColumns arrays', () => {
    const normalized = normalizeQueryItem({ columns: [], sortColumns: [] });
    assert.deepEqual(normalized.columns, []);
    assert.deepEqual(normalized.sortColumns, []);
  });

  void it('normalizes nested children recursively', () => {
    const normalized = normalizeQueryItem({
      name: 'root',
      isFolder: true,
      children: [
        {
          name: 'child',
          isFolder: true,
          children: [{ name: 'leaf', queryType: 1 }],
        },
      ],
    });
    assert.deepEqual(normalized, {
      isFolder: true,
      name: 'root',
      children: [
        {
          isFolder: true,
          name: 'child',
          children: [{ isFolder: false, name: 'leaf', queryType: 'flat' }],
        },
      ],
    });
  });

  void it('omits keys for undefined fields', () => {
    const normalized = normalizeQueryItem({ id: undefined, name: 'x' });
    assert.equal('id' in normalized, false);
    assert.equal('children' in normalized, false);
  });

  void it('safely omits null values across all nullable QueryHierarchyItem fields and preserves string queryType', () => {
    const normalized = normalizeQueryItem({
      id: null,
      name: null,
      path: null,
      isFolder: null,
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
      createdDate: null,
      lastModifiedDate: null,
      children: null,
    });
    assert.deepEqual(normalized, { isFolder: false });

    const withNestedNulls = normalizeQueryItem({
      queryType: 'flat',
      columns: [null, { referenceName: null }, { referenceName: 'System.Id' }],
      sortColumns: [
        null,
        { field: null, descending: true },
        { field: { referenceName: null } },
        { field: { referenceName: 'System.Title' }, descending: null },
      ],
      children: [null, { id: 'child-1', name: null }],
    });
    assert.deepEqual(withNestedNulls, {
      isFolder: false,
      queryType: 'flat',
      columns: ['System.Id'],
      sortColumns: [{ field: 'System.Title', descending: false }],
      children: [{ isFolder: false, id: 'child-1' }],
    });
  });
});

void describe('saved-query-core planQueryExecution', () => {
  void it('rejects folders and names the path first', () => {
    assert.throws(
      () =>
        planQueryExecution({
          isFolder: true,
          path: 'Shared Queries',
          name: 'n',
          id: 'i',
        }),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message ===
          "Cannot execute query folder 'Shared Queries'; pass a saved query ID or path instead",
    );
  });

  void it('names the folder by name, then id, then empty string', () => {
    assert.throws(
      () => planQueryExecution({ isFolder: true, name: 'N', id: 'I' }),
      /folder 'N'/,
    );
    assert.throws(
      () => planQueryExecution({ isFolder: true, id: 'I' }),
      /folder 'I'/,
    );
    assert.throws(() => planQueryExecution({ isFolder: true }), /folder ''/);
  });

  void it('prefers trimmed WIQL text', () => {
    assert.deepEqual(
      planQueryExecution({
        wiql: '  SELECT [System.Id] FROM WorkItems  ',
        id: 'x',
      }),
      { kind: 'wiql', wiql: 'SELECT [System.Id] FROM WorkItems' },
    );
  });

  void it('falls back to the id when WIQL is missing or blank', () => {
    assert.deepEqual(planQueryExecution({ id: 'abc' }), {
      kind: 'queryId',
      queryId: 'abc',
    });
    assert.deepEqual(planQueryExecution({ wiql: '   ', id: 'abc' }), {
      kind: 'queryId',
      queryId: 'abc',
    });
    assert.deepEqual(
      planQueryExecution({ isFolder: false, wiql: '', id: 'abc' }),
      { kind: 'queryId', queryId: 'abc' },
    );
  });

  void it('throws when neither WIQL nor id exists', () => {
    for (const item of [{}, { wiql: ' ' }, { id: '' }, { wiql: '', id: '' }]) {
      assert.throws(
        () => planQueryExecution(item),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message.includes('neither WIQL text nor an ID'),
      );
    }
  });
});
