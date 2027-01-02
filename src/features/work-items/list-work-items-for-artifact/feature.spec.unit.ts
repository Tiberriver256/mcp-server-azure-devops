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
import { listWorkItemsForArtifact } from './feature.ts';

const PROJECT_GUID = '11111111-2222-3333-4444-555555555555';
const REPO_GUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const PR_URI = `vstfs:///Git/PullRequestId/${PROJECT_GUID}%2F${REPO_GUID}%2F42`;
const COMMIT_URI = `vstfs:///Git/Commit/${PROJECT_GUID}%2F${REPO_GUID}%2F${COMMIT}`;
const BRANCH_URI = `vstfs:///Git/Ref/${PROJECT_GUID}%2F${REPO_GUID}%2FGBfeature%2Fx`;

interface Mocks {
  connection: WebApi;
  getRepository: ReturnType<typeof mock.fn>;
  queryUris: ReturnType<typeof mock.fn>;
  getBatch: ReturnType<typeof mock.fn>;
  getGitApi: ReturnType<typeof mock.fn>;
}

function setup(
  queryResult: unknown,
  batchItems: unknown[] = [],
  repository: unknown = { id: REPO_GUID, project: { id: PROJECT_GUID } },
): Mocks {
  const getRepository = mock.fn((..._args: unknown[]) =>
    Promise.resolve(repository),
  );
  const queryUris = mock.fn((..._args: unknown[]) =>
    Promise.resolve(queryResult),
  );
  const getBatch = mock.fn((..._args: unknown[]) =>
    Promise.resolve(batchItems),
  );
  const getGitApi = mock.fn(() => Promise.resolve({ getRepository }));
  const connection = {
    serverUrl: 'https://dev.azure.com/org',
    getGitApi,
    getWorkItemTrackingApi: mock.fn(() =>
      Promise.resolve({
        queryWorkItemsForArtifactUris: queryUris,
        getWorkItemsBatch: getBatch,
      }),
    ),
  } as unknown as WebApi;
  return { connection, getRepository, queryUris, getBatch, getGitApi };
}

void describe('listWorkItemsForArtifact unit', () => {
  void test('builds canonical PR, commit and branch URIs via a mocked getRepository', async () => {
    const m = setup({
      artifactUrisQueryResult: {
        [PR_URI]: [{ id: 1 }, { id: 2 }],
        [COMMIT_URI]: [{ id: 2 }, { id: 3 }],
        [BRANCH_URI]: [],
      },
    });

    const result = await listWorkItemsForArtifact(m.connection, {
      projectId: 'DemoProject',
      gitArtifacts: [
        { kind: 'pullRequest', repositoryId: 'MyRepo', pullRequestId: 42 },
        { kind: 'commit', repositoryId: 'MyRepo', commitId: COMMIT },
        {
          kind: 'branch',
          repositoryId: 'MyRepo',
          branchName: 'refs/heads/feature/x',
        },
      ],
    });

    assert.strictEqual(m.getRepository.mock.callCount(), 1);
    assert.deepStrictEqual(m.getRepository.mock.calls[0]?.arguments, [
      'MyRepo',
      'DemoProject',
    ]);
    assert.deepStrictEqual(m.queryUris.mock.calls[0]?.arguments, [
      { artifactUris: [PR_URI, COMMIT_URI, BRANCH_URI] },
      'DemoProject',
    ]);
    assert.deepStrictEqual(result, {
      artifacts: [
        { artifactUri: PR_URI, workItemIds: [1, 2], count: 2 },
        { artifactUri: COMMIT_URI, workItemIds: [2, 3], count: 2 },
        { artifactUri: BRANCH_URI, workItemIds: [], count: 0 },
      ],
      workItemIds: [1, 2, 3],
      count: 3,
    });
    assert.strictEqual(m.getBatch.mock.callCount(), 0);
  });

  void test('resolves each distinct repository once and skips Git API for raw URIs', async () => {
    const raw = setup({
      artifactUrisQueryResult: {
        [PR_URI.toUpperCase().replace('VSTFS', 'vstfs')]: [{ id: 9 }],
      },
    });
    const rawResult = await listWorkItemsForArtifact(raw.connection, {
      artifactUris: [` ${PR_URI} `, PR_URI.replace(/%2F/g, '%2f')],
    });
    assert.strictEqual(raw.getGitApi.mock.callCount(), 0);
    assert.deepStrictEqual(raw.queryUris.mock.calls[0]?.arguments, [
      { artifactUris: [PR_URI] },
      undefined,
    ]);
    // Result keys differ only by casing, so they still map back to the request.
    assert.deepStrictEqual(rawResult.workItemIds, [9]);

    const dup = setup({ artifactUrisQueryResult: {} });
    await listWorkItemsForArtifact(dup.connection, {
      gitArtifacts: [
        { kind: 'pullRequest', repositoryId: 'MyRepo', pullRequestId: 1 },
        { kind: 'pullRequest', repositoryId: ' MyRepo ', pullRequestId: 2 },
      ],
    });
    assert.strictEqual(dup.getRepository.mock.callCount(), 1);
  });

  void test('hydrates work item details with merged fields when includeWorkItemDetails is true', async () => {
    const m = setup(
      { artifactUrisQueryResult: { [PR_URI]: [{ id: 5 }, { id: 4 }] } },
      [{ id: 4, fields: { 'System.Title': 'Four' } }, null, { id: 5 }],
    );

    const result = await listWorkItemsForArtifact(m.connection, {
      artifactUris: [PR_URI],
      projectId: 'DemoProject',
      includeWorkItemDetails: true,
      fields: ['Custom.Field'],
    });

    assert.strictEqual(m.getBatch.mock.callCount(), 1);
    const [request, project] = m.getBatch.mock.calls[0]?.arguments ?? [];
    const typed = request as {
      ids: number[];
      fields: string[];
      errorPolicy: number;
    };
    assert.deepStrictEqual(typed.ids, [5, 4]);
    assert.strictEqual(typed.errorPolicy, 2);
    assert.ok(typed.fields.includes('Custom.Field'));
    assert.ok(typed.fields.includes('System.Id'));
    assert.strictEqual(project, 'DemoProject');
    assert.deepStrictEqual(
      result.items?.map((item) => item.id),
      [5, 4],
    );
  });

  void test('rejects invalid input before any network call', async () => {
    const m = setup({});
    const invalidInputs = [
      {},
      { artifactUris: [] },
      { artifactUris: ['https://example.com/not-vstfs'] },
      { artifactUris: ['vstfs:///'] },
      {
        gitArtifacts: [
          {
            kind: 'pullRequest' as const,
            repositoryId: '  ',
            pullRequestId: 1,
          },
        ],
      },
    ];
    for (const input of invalidInputs) {
      await assert.rejects(
        () => listWorkItemsForArtifact(m.connection, input),
        AzureDevOpsValidationError,
      );
    }
    assert.strictEqual(m.getGitApi.mock.callCount(), 0);
    assert.strictEqual(m.queryUris.mock.callCount(), 0);
  });

  void test('rejects bad commit IDs and too many URIs as validation errors', async () => {
    const bad = setup({});
    await assert.rejects(
      () =>
        listWorkItemsForArtifact(bad.connection, {
          gitArtifacts: [
            { kind: 'commit', repositoryId: 'MyRepo', commitId: 'abc123' },
          ],
        }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(bad.queryUris.mock.callCount(), 0);

    const many = setup({});
    await assert.rejects(
      () =>
        listWorkItemsForArtifact(many.connection, {
          artifactUris: Array.from(
            { length: 101 },
            (_, i) => `vstfs:///Git/Commit/${i}`,
          ),
        }),
      AzureDevOpsValidationError,
    );
  });

  void test('maps a missing repository to AzureDevOpsResourceNotFoundError', async () => {
    const nullRepo = setup({}, [], null);
    await assert.rejects(
      () =>
        listWorkItemsForArtifact(nullRepo.connection, {
          gitArtifacts: [
            { kind: 'pullRequest', repositoryId: 'Nope', pullRequestId: 1 },
          ],
        }),
      AzureDevOpsResourceNotFoundError,
    );

    const notFound = setup({});
    notFound.getRepository.mock.mockImplementation(() =>
      Promise.reject(Object.assign(new Error('missing'), { statusCode: 404 })),
    );
    await assert.rejects(
      () =>
        listWorkItemsForArtifact(notFound.connection, {
          gitArtifacts: [
            { kind: 'pullRequest', repositoryId: 'Nope', pullRequestId: 1 },
          ],
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void test('wraps unexpected errors in AzureDevOpsError', async () => {
    const m = setup({});
    m.queryUris.mock.mockImplementation(() =>
      Promise.reject(new Error('Network failure')),
    );
    await assert.rejects(
      () => listWorkItemsForArtifact(m.connection, { artifactUris: [PR_URI] }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.strictEqual(
          err.message,
          'Failed to list work items for artifact: Network failure',
        );
        return true;
      },
    );
  });

  void test('registers list_work_items_for_artifact as read-only closed-world tool with structuredContent', async () => {
    const tool = workItemsFeature.tools.find(
      (t) => t.name === 'list_work_items_for_artifact',
    );
    assert.ok(tool);
    assert.strictEqual(tool.readOnly, true);
    assert.strictEqual(tool.annotations.readOnlyHint, true);
    assert.strictEqual(tool.annotations.idempotentHint, true);
    assert.strictEqual(tool.annotations.openWorldHint, false);

    const m = setup({ artifactUrisQueryResult: { [PR_URI]: [{ id: 11 }] } });
    const ctx = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        defaultProject: 'DemoProject',
      },
      { webApiFactory: mock.fn(() => Promise.resolve(m.connection)) },
    );
    const result = await tool.execute(ctx, { artifactUris: [PR_URI] });
    assert.deepStrictEqual(result.structuredContent, {
      artifacts: [{ artifactUri: PR_URI, workItemIds: [11], count: 1 }],
      workItemIds: [11],
      count: 1,
    });
  });

  void test('hydrates multi-batch work item details concurrently capped at 5 and preserves exact requested ID order', async () => {
    const totalBatches = 7;
    // Use descending IDs so orderBatchResults must enforce the requested order.
    const requestedIds = Array.from(
      { length: totalBatches * 200 },
      (_, i) => totalBatches * 200 - i,
    );
    let inFlight = 0;
    let maxInFlight = 0;

    const m = setup({
      artifactUrisQueryResult: {
        [PR_URI]: requestedIds.map((id) => ({ id })),
      },
    });
    m.getBatch.mock.mockImplementation(async (request: { ids: number[] }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const firstRequested = requestedIds[0];
      const firstBatchId = request.ids[0];
      assert.ok(firstRequested !== undefined && firstBatchId !== undefined);
      const batchIndex = Math.floor((firstRequested - firstBatchId) / 200);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, (totalBatches - batchIndex) * 5);
      });
      inFlight -= 1;
      // Return reversed items within each batch and include null to verify filtering and ordering.
      return [...request.ids].reverse().map((id) => ({ id }));
    });

    const result = await listWorkItemsForArtifact(m.connection, {
      artifactUris: [PR_URI],
      projectId: 'DemoProject',
      includeWorkItemDetails: true,
    });

    assert.strictEqual(m.getBatch.mock.callCount(), totalBatches);
    assert.ok(
      maxInFlight > 1,
      `Expected concurrent batch fetches, but maxInFlight was ${maxInFlight}`,
    );
    assert.strictEqual(maxInFlight, 5);
    assert.deepStrictEqual(
      result.items?.map((item) => item.id),
      requestedIds,
    );
  });
});
