import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import type {
  WorkItemLink,
  WorkItemQueryResult,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import * as fc from 'fast-check';
import { listWorkItems } from './feature.ts';

interface LinkGraphCase {
  readonly queryType: 'tree' | 'oneHop';
  readonly relations: WorkItemLink[];
  readonly expectedUniqueIds: number[];
}

/**
 * Independent Azure DevOps link-query fixture generator (reference oracle).
 * Emits authentic `workItemRelations` payloads matching Microsoft Learn WIQL
 * responses: root rows with `source: undefined` / `rel: undefined` followed by
 * directed links (`Hierarchy-Forward` for tree, `Related`/`Dependency-Forward`
 * for one-hop), including diamond links where multiple parents share a target.
 */
function buildLinkGraphOracle(
  queryType: 'tree' | 'oneHop',
  roots: readonly number[],
  edges: readonly {
    readonly parentIdx: number;
    readonly childId: number;
  }[],
): LinkGraphCase {
  const relations: WorkItemLink[] = [];
  const expectedUniqueIds: number[] = [];
  const seen = new Set<number>();

  const recordTarget = (id: number) => {
    if (!seen.has(id)) {
      seen.add(id);
      expectedUniqueIds.push(id);
    }
  };

  for (const rootId of roots) {
    relations.push({ target: { id: rootId } });
    recordTarget(rootId);
  }

  const relName =
    queryType === 'tree'
      ? 'System.LinkTypes.Hierarchy-Forward'
      : 'System.LinkTypes.Related';

  if (roots.length > 0) {
    for (const edge of edges) {
      const parentId = roots[edge.parentIdx % roots.length];
      if (parentId === undefined) {
        continue;
      }
      relations.push({
        rel: relName,
        source: { id: parentId },
        target: { id: edge.childId },
      });
      recordTarget(edge.childId);
    }
  }

  return { queryType, relations, expectedUniqueIds };
}

function makeMockConnection(
  queryResult: WorkItemQueryResult,
  mode: 'queryId' | 'wiql',
): {
  readonly connection: WebApi;
  readonly fetchedBatches: number[][];
  readonly fetchedFields: (string[] | undefined)[];
} {
  const fetchedBatches: number[][] = [];
  const fetchedFields: (string[] | undefined)[] = [];

  const getWorkItems = mock.fn((ids: number[], fields?: string[]) => {
    fetchedBatches.push([...ids]);
    fetchedFields.push(fields ? [...fields] : undefined);
    return Promise.resolve(
      ids.map((id) => ({
        id,
        fields: {
          'System.Id': id,
          'System.Title': `WI-${id}`,
        },
      })),
    );
  });

  const api = {
    queryById:
      mode === 'queryId'
        ? mock.fn(() => Promise.resolve(queryResult))
        : mock.fn(() => {
            throw new Error('Unexpected queryById call in wiql mode');
          }),
    queryByWiql:
      mode === 'wiql'
        ? mock.fn(() => Promise.resolve(queryResult))
        : mock.fn(() => {
            throw new Error('Unexpected queryByWiql call in queryId mode');
          }),
    getWorkItems,
  };

  return {
    connection: {
      getWorkItemTrackingApi: mock.fn(() => Promise.resolve(api)),
    } as unknown as WebApi,
    fetchedBatches,
    fetchedFields,
  };
}

void describe('listWorkItems differential tests vs tree/one-hop & flat-query oracles', () => {
  void it('queryById and queryByWiql produce byte-for-byte identical outputs and batch plans across arbitrary link queries', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom<'tree' | 'oneHop'>('tree', 'oneHop'),
        fc.array(fc.integer({ min: 1, max: 60 }), {
          minLength: 0,
          maxLength: 25,
        }),
        fc.array(
          fc.record({
            parentIdx: fc.integer({ min: 0, max: 24 }),
            childId: fc.integer({ min: 1, max: 60 }),
          }),
          { minLength: 0, maxLength: 40 },
        ),
        fc.option(fc.integer({ min: 0, max: 30 }), { nil: undefined }),
        fc.option(fc.integer({ min: 0, max: 30 }), { nil: undefined }),
        fc.option(
          fc.array(
            fc.constantFrom(
              'System.Title',
              'System.Tags',
              'Microsoft.VSTS.Common.Priority',
            ),
            { minLength: 0, maxLength: 4 },
          ),
          { nil: undefined },
        ),
        async (queryType, roots, edges, skip, top, fields) => {
          const graph = buildLinkGraphOracle(queryType, roots, edges);
          const queryResult: WorkItemQueryResult = {
            queryResultType: 2,
            workItemRelations: graph.relations,
          };

          const byId = makeMockConnection(queryResult, 'queryId');
          const byWiql = makeMockConnection(queryResult, 'wiql');

          const resById = await listWorkItems(byId.connection, {
            projectId: 'proj',
            queryId: '00000000-0000-0000-0000-000000000042',
            skip,
            top,
            fields,
          });
          const resByWiql = await listWorkItems(byWiql.connection, {
            projectId: 'proj',
            wiql: 'SELECT [System.Id] FROM WorkItemLinks MODE (MustContain)',
            skip,
            top,
            fields,
          });

          // Exact parity between saved queryId and ad-hoc WIQL link queries
          assert.deepStrictEqual(resById, resByWiql);
          assert.deepStrictEqual(byId.fetchedBatches, byWiql.fetchedBatches);
          assert.deepStrictEqual(byId.fetchedFields, byWiql.fetchedFields);

          // Exact agreement with independent reference oracle
          const start = skip ?? 0;
          const limit = top ?? 200;
          const expectedPage = graph.expectedUniqueIds.slice(
            start,
            start + limit,
          );
          assert.deepStrictEqual(
            resById.map((wi) => wi.id),
            expectedPage,
          );
          assert.deepStrictEqual(byId.fetchedBatches.flat(), expectedPage);
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('link-query pagination and multi-batch >200-ID fetching match an equivalent deduplicated flat query verbatim', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 205, max: 460 }),
        fc.integer({ min: 0, max: 120 }),
        fc.integer({ min: 1, max: 460 }),
        async (uniqueCount, skip, top) => {
          // Build a large tree link query with repeated diamond links exceeding 200 IDs
          const relations: WorkItemLink[] = [];
          for (let id = 1; id <= uniqueCount; id++) {
            if (id <= 10) {
              relations.push({ target: { id } });
            } else {
              relations.push({
                rel: 'System.LinkTypes.Hierarchy-Forward',
                source: { id: (id % 10) + 1 },
                target: { id },
              });
              // Inject duplicate diamond cross-link every 7th node
              if (id % 7 === 0) {
                relations.push({
                  rel: 'System.LinkTypes.Related',
                  source: { id: 1 },
                  target: { id },
                });
              }
            }
          }

          const flatEquivalent: WorkItemQueryResult = {
            queryResultType: 1,
            workItems: Array.from({ length: uniqueCount }, (_, i) => ({
              id: i + 1,
            })),
          };
          const linkQuery: WorkItemQueryResult = {
            queryResultType: 2,
            workItemRelations: relations,
          };

          const flatMock = makeMockConnection(flatEquivalent, 'wiql');
          const linkMock = makeMockConnection(linkQuery, 'wiql');

          const flatRes = await listWorkItems(flatMock.connection, {
            projectId: 'proj',
            wiql: 'SELECT [System.Id] FROM WorkItems',
            skip,
            top,
          });
          const linkRes = await listWorkItems(linkMock.connection, {
            projectId: 'proj',
            wiql: 'SELECT [System.Id] FROM WorkItemLinks MODE (Recursive)',
            skip,
            top,
          });

          assert.deepStrictEqual(linkRes, flatRes);
          assert.deepStrictEqual(
            linkMock.fetchedBatches,
            flatMock.fetchedBatches,
          );
          for (const batch of linkMock.fetchedBatches) {
            assert.ok(batch.length <= 200);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  void it('queryById against a $top-enforcing server matches the unbounded link-query oracle verbatim', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom<'tree' | 'oneHop'>('tree', 'oneHop'),
        fc.array(fc.integer({ min: 1, max: 30 }), {
          minLength: 0,
          maxLength: 15,
        }),
        fc.array(
          fc.record({
            parentIdx: fc.integer({ min: 0, max: 14 }),
            childId: fc.integer({ min: 1, max: 30 }),
          }),
          { minLength: 0, maxLength: 40 },
        ),
        fc.option(fc.integer({ min: 0, max: 20 }), { nil: undefined }),
        fc.option(fc.integer({ min: 0, max: 20 }), { nil: undefined }),
        async (queryType, roots, edges, skip, top) => {
          const graph = buildLinkGraphOracle(queryType, roots, edges);
          const queryById = mock.fn(
            (_id: string, _ctx: unknown, _tp?: boolean, reqTop?: number) =>
              Promise.resolve({
                queryResultType: 2,
                workItemRelations:
                  reqTop !== undefined
                    ? graph.relations.slice(0, reqTop)
                    : graph.relations,
              }),
          );
          const getWorkItems = mock.fn((ids: number[]) =>
            Promise.resolve(
              ids.map((id) => ({
                id,
                fields: { 'System.Id': id, 'System.Title': `WI-${id}` },
              })),
            ),
          );
          const connection = {
            getWorkItemTrackingApi: mock.fn(() =>
              Promise.resolve({ queryById, getWorkItems }),
            ),
          } as unknown as WebApi;

          const result = await listWorkItems(connection, {
            projectId: 'proj',
            queryId: '00000000-0000-0000-0000-000000000042',
            skip,
            top,
          });

          const start = skip ?? 0;
          const limit = top ?? 200;
          const expectedPage = graph.expectedUniqueIds.slice(
            start,
            start + limit,
          );
          assert.deepStrictEqual(
            result.map((wi) => wi.id),
            expectedPage,
          );
          // At most 1 initial bounded call + 1 unbounded fallback call
          assert.ok(queryById.mock.callCount() <= 2);
        },
      ),
      { numRuns: 100 },
    );
  });
});
