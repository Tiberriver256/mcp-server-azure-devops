import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { workItemsFeature } from '../index.ts';
import { getSavedQuery } from './feature.ts';

const QUERY_ID = '11111111-2222-3333-4444-555555555555';

interface Mocks {
  connection: WebApi;
  getQuery: ReturnType<typeof mock.fn>;
  getQueries: ReturnType<typeof mock.fn>;
  queryByWiql: ReturnType<typeof mock.fn>;
  queryById: ReturnType<typeof mock.fn>;
  getWorkItems: ReturnType<typeof mock.fn>;
}

function setup(queryItem: unknown, roots: unknown[] = []): Mocks {
  const getQuery = mock.fn((..._args: unknown[]) => Promise.resolve(queryItem));
  const getQueries = mock.fn((..._args: unknown[]) => Promise.resolve(roots));
  const queryByWiql = mock.fn((..._args: unknown[]) =>
    Promise.resolve({ workItems: [{ id: 1 }, { id: 2 }, { id: 3 }] }),
  );
  const queryById = mock.fn((..._args: unknown[]) =>
    Promise.resolve({ workItems: [{ id: 1 }, { id: 2 }, { id: 3 }] }),
  );
  const getWorkItems = mock.fn((ids: unknown) =>
    Promise.resolve((ids as number[]).map((id) => ({ id }))),
  );
  const connection = {
    serverUrl: 'https://dev.azure.com/org',
    getWorkItemTrackingApi: mock.fn(() =>
      Promise.resolve({
        getQuery,
        getQueries,
        queryByWiql,
        queryById,
        getWorkItems,
      }),
    ),
  } as unknown as WebApi;
  return {
    connection,
    getQuery,
    getQueries,
    queryByWiql,
    queryById,
    getWorkItems,
  };
}

const savedQuery = {
  id: QUERY_ID,
  name: 'Active Bugs',
  path: 'Shared Queries/Active Bugs',
  isFolder: false,
  isPublic: true,
  queryType: 1,
  wiql: "SELECT [System.Id] FROM WorkItems WHERE [System.State] = 'Active'",
  columns: [{ referenceName: 'System.Title' }],
  sortColumns: [{ descending: true, field: { referenceName: 'System.Id' } }],
  createdDate: new Date('2026-01-02T03:04:05.000Z'),
};

void describe('getSavedQuery unit', () => {
  void test('fetches a query by path with numeric QueryExpand and depth defaults', async () => {
    const m = setup(savedQuery);

    const result = await getSavedQuery(m.connection, {
      projectId: 'DemoProject',
      query: ' Shared Queries/Active Bugs ',
    });

    assert.deepStrictEqual(m.getQuery.mock.calls[0]?.arguments, [
      'DemoProject',
      'Shared Queries/Active Bugs',
      1,
      1,
    ]);
    assert.strictEqual(m.getQueries.mock.callCount(), 0);
    assert.strictEqual(result.mode, 'query');
    assert.strictEqual(result.count, 1);
    assert.deepStrictEqual(result.query, {
      isFolder: false,
      id: QUERY_ID,
      name: 'Active Bugs',
      path: 'Shared Queries/Active Bugs',
      isPublic: true,
      queryType: 'flat',
      wiql: savedQuery.wiql,
      columns: ['System.Title'],
      sortColumns: [{ field: 'System.Id', descending: true }],
      createdDate: '2026-01-02T03:04:05.000Z',
    });
    assert.strictEqual(result.execution, undefined);
    assert.strictEqual(m.queryByWiql.mock.callCount(), 0);
  });

  void test('passes explicit expand and depth as SDK enum numbers', async () => {
    const m = setup(savedQuery);
    await getSavedQuery(m.connection, {
      projectId: 'DemoProject',
      query: QUERY_ID,
      expand: 'all',
      depth: 2,
    });
    assert.deepStrictEqual(m.getQuery.mock.calls[0]?.arguments, [
      'DemoProject',
      QUERY_ID,
      3,
      2,
    ]);

    await getSavedQuery(m.connection, {
      projectId: 'DemoProject',
      query: QUERY_ID,
      expand: 'minimal',
      depth: 0,
    });
    assert.deepStrictEqual(m.getQuery.mock.calls[1]?.arguments, [
      'DemoProject',
      QUERY_ID,
      4,
      0,
    ]);
  });

  void test('lists root folders when query is omitted', async () => {
    const m = setup(undefined, [
      { id: 'f1', name: 'My Queries', isFolder: true, hasChildren: true },
      { id: 'f2', name: 'Shared Queries', isFolder: true },
    ]);

    const result = await getSavedQuery(m.connection, {
      projectId: 'DemoProject',
      expand: 'none',
      depth: 2,
    });

    assert.deepStrictEqual(m.getQueries.mock.calls[0]?.arguments, [
      'DemoProject',
      0,
      2,
    ]);
    assert.strictEqual(m.getQuery.mock.callCount(), 0);
    assert.deepStrictEqual(result, {
      mode: 'root-folders',
      count: 2,
      queries: [
        { isFolder: true, id: 'f1', name: 'My Queries', hasChildren: true },
        { isFolder: true, id: 'f2', name: 'Shared Queries' },
      ],
    });
  });

  void test('executes returned WIQL and bounds the result with top', async () => {
    const m = setup(savedQuery);

    const result = await getSavedQuery(m.connection, {
      projectId: 'DemoProject',
      query: QUERY_ID,
      execute: true,
      top: 2,
    });

    assert.strictEqual(m.queryByWiql.mock.callCount(), 1);
    assert.strictEqual(m.queryById.mock.callCount(), 0);
    const [wiqlRequest, teamContext, timePrecision, top] =
      m.queryByWiql.mock.calls[0]?.arguments ?? [];
    assert.deepStrictEqual(wiqlRequest, { query: savedQuery.wiql });
    assert.strictEqual(
      (teamContext as { project: string }).project,
      'DemoProject',
    );
    assert.strictEqual(timePrecision, undefined);
    assert.strictEqual(top, 2);
    assert.strictEqual(result.execution?.source, 'wiql');
    assert.strictEqual(result.execution.top, 2);
    assert.strictEqual(result.execution.count, 2);
    assert.deepStrictEqual(
      result.execution.items.map((item) => item.id),
      [1, 2],
    );
  });

  void test('falls back to queryById when the query has no WIQL text', async () => {
    const m = setup({ ...savedQuery, wiql: undefined });

    const result = await getSavedQuery(m.connection, {
      projectId: 'DemoProject',
      query: QUERY_ID,
      expand: 'none',
      execute: true,
      top: 1,
    });

    assert.strictEqual(m.queryByWiql.mock.callCount(), 0);
    assert.strictEqual(m.queryById.mock.callCount(), 1);
    assert.strictEqual(m.queryById.mock.calls[0]?.arguments[0], QUERY_ID);
    assert.strictEqual(m.queryById.mock.calls[0]?.arguments[3], 1);
    assert.strictEqual(result.execution?.source, 'queryId');
    assert.strictEqual(result.execution.count, 1);
  });

  void test('omits $top for tree and oneHop saved queries without extra API calls', async () => {
    for (const queryType of [2, 3, 'tree', 'oneHop'] as const) {
      const m = setup({
        ...savedQuery,
        queryType,
        wiql: undefined,
      });
      m.queryById.mock.mockImplementation(() =>
        Promise.resolve({
          queryResultType: 2,
          workItemRelations: [
            { target: { id: 10 } },
            {
              rel: 'System.LinkTypes.Hierarchy-Forward',
              source: { id: 10 },
              target: { id: 10 },
            },
            { target: { id: 20 } },
          ],
        }),
      );

      const result = await getSavedQuery(m.connection, {
        projectId: 'DemoProject',
        query: QUERY_ID,
        expand: 'none',
        execute: true,
        top: 2,
      });

      assert.strictEqual(m.getQuery.mock.callCount(), 1);
      assert.strictEqual(m.queryById.mock.callCount(), 1);
      assert.strictEqual(m.queryById.mock.calls[0]?.arguments.length, 2);
      assert.strictEqual(m.queryById.mock.calls[0]?.arguments[3], undefined);
      assert.deepStrictEqual(
        result.execution?.items.map((item) => item.id),
        [10, 20],
      );
    }
  });

  void test('rejects invalid input with AzureDevOpsValidationError before any network call', async () => {
    const m = setup(savedQuery);
    const invalidInputs = [
      { projectId: 'p', execute: true },
      { projectId: 'p', query: '  ', execute: true },
      { projectId: 'p', query: 'q', depth: 3 },
      { projectId: 'p', query: 'q', depth: -1 },
      { projectId: 'p', query: 'q', top: 0 },
      { projectId: 'p', query: 'q', top: 201 },
    ];
    for (const input of invalidInputs) {
      await assert.rejects(
        () => getSavedQuery(m.connection, input),
        AzureDevOpsValidationError,
      );
    }
    assert.strictEqual(m.getQuery.mock.callCount(), 0);
    assert.strictEqual(m.getQueries.mock.callCount(), 0);
  });

  void test('refuses to execute a folder', async () => {
    const m = setup({ id: 'f1', name: 'Shared Queries', isFolder: true });
    await assert.rejects(
      () =>
        getSavedQuery(m.connection, {
          projectId: 'DemoProject',
          query: 'Shared Queries',
          execute: true,
        }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(m.queryByWiql.mock.callCount(), 0);
  });

  void test('maps empty and 404 responses to AzureDevOpsResourceNotFoundError', async () => {
    const empty = setup(undefined);
    await assert.rejects(
      () =>
        getSavedQuery(empty.connection, {
          projectId: 'DemoProject',
          query: 'Missing',
        }),
      AzureDevOpsResourceNotFoundError,
    );

    const notFound = setup(savedQuery);
    notFound.getQuery.mock.mockImplementation(() =>
      Promise.reject(Object.assign(new Error('gone'), { statusCode: 404 })),
    );
    await assert.rejects(
      () =>
        getSavedQuery(notFound.connection, {
          projectId: 'DemoProject',
          query: 'Missing',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsResourceNotFoundError);
        assert.match(err.message, /Missing/);
        return true;
      },
    );
  });

  void test('wraps unexpected errors in AzureDevOpsError', async () => {
    const m = setup(savedQuery);
    m.getQuery.mock.mockImplementation(() =>
      Promise.reject(new Error('Network failure')),
    );
    await assert.rejects(
      () =>
        getSavedQuery(m.connection, { projectId: 'DemoProject', query: 'q' }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.strictEqual(
          err.message,
          'Failed to get saved query: Network failure',
        );
        return true;
      },
    );
  });

  void test('registers get_saved_query as read-only closed-world tool with structuredContent', async () => {
    const tool = workItemsFeature.tools.find(
      (t) => t.name === 'get_saved_query',
    );
    assert.ok(tool);
    assert.strictEqual(tool.readOnly, true);
    assert.strictEqual(tool.annotations.readOnlyHint, true);
    assert.strictEqual(tool.annotations.idempotentHint, true);
    assert.strictEqual(tool.annotations.openWorldHint, false);

    const m = setup(savedQuery);
    const ctx = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        defaultProject: 'DemoProject',
      },
      { webApiFactory: mock.fn(() => Promise.resolve(m.connection)) },
    );
    const result = await tool.execute(ctx, { query: QUERY_ID });
    assert.ok(result.structuredContent);
    assert.strictEqual(result.structuredContent['mode'], 'query');
    assert.deepStrictEqual(m.getQuery.mock.calls[0]?.arguments, [
      'DemoProject',
      QUERY_ID,
      1,
      1,
    ]);
  });
});
