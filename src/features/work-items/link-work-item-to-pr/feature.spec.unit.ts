import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { workItemsFeature } from '../index.ts';
import { linkWorkItemToPullRequest } from './feature.ts';

const PROJECT_GUID = '11111111-2222-3333-4444-555555555555';
const REPO_GUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const PR_URI = `vstfs:///Git/PullRequestId/${PROJECT_GUID}%2F${REPO_GUID}%2F42`;
const OTHER_URI = `vstfs:///Git/PullRequestId/${PROJECT_GUID}%2F${REPO_GUID}%2F99`;

interface SetupOptions {
  relations?: Array<{ rel: string; url: string }>;
  rev?: number;
  workItem?: 'missing';
  repository?: unknown;
}

function setup(options: SetupOptions = {}) {
  const current = {
    id: 101,
    rev: options.rev ?? 5,
    fields: { 'System.Title': 'Item' },
    relations: options.relations ?? [],
  };
  const getWorkItem = mock.fn((..._args: unknown[]) =>
    Promise.resolve(options.workItem === 'missing' ? undefined : current),
  );
  const updateWorkItem = mock.fn((..._args: unknown[]) =>
    Promise.resolve({ ...current, rev: current.rev + 1 }),
  );
  const getRepository = mock.fn((..._args: unknown[]) =>
    Promise.resolve(
      'repository' in options
        ? options.repository
        : { id: REPO_GUID, project: { id: PROJECT_GUID } },
    ),
  );
  const getGitApi = mock.fn(() => Promise.resolve({ getRepository }));
  const connection = {
    serverUrl: 'https://dev.azure.com/org',
    getGitApi,
    getWorkItemTrackingApi: mock.fn(() =>
      Promise.resolve({ getWorkItem, updateWorkItem }),
    ),
  } as unknown as WebApi;
  return {
    connection,
    current,
    getWorkItem,
    updateWorkItem,
    getRepository,
    getGitApi,
  };
}

const addInput = {
  workItemId: 101,
  pullRequestId: 42,
  repositoryId: 'MyRepo',
  projectId: 'DemoProject',
};

void describe('linkWorkItemToPullRequest unit', () => {
  void test('add resolves GUIDs and sends test /rev plus add /relations/- ArtifactLink', async () => {
    const m = setup();

    const result = await linkWorkItemToPullRequest(m.connection, addInput);

    assert.deepStrictEqual(m.getRepository.mock.calls[0]?.arguments, [
      'MyRepo',
      'DemoProject',
    ]);
    assert.deepStrictEqual(m.getWorkItem.mock.calls[0]?.arguments, [
      101,
      undefined,
      undefined,
      WorkItemExpand.Relations,
      'DemoProject',
    ]);
    assert.deepStrictEqual(m.updateWorkItem.mock.calls[0]?.arguments, [
      {},
      [
        { op: 'test', path: '/rev', value: 5 },
        {
          op: 'add',
          path: '/relations/-',
          value: {
            rel: 'ArtifactLink',
            url: PR_URI,
            attributes: { name: 'Pull Request' },
          },
        },
      ],
      101,
      'DemoProject',
    ]);
    assert.strictEqual(result.changed, true);
    assert.strictEqual(result.outcome, 'linked');
    assert.strictEqual(result.action, 'add');
    assert.strictEqual(result.artifactUri, PR_URI);
    assert.strictEqual(result.workItem.rev, 6);
  });

  void test('add defaults action to add', async () => {
    const m = setup();
    const result = await linkWorkItemToPullRequest(m.connection, addInput);
    assert.strictEqual(result.action, 'add');
  });

  void test('add is idempotent when the PR is already linked (case-insensitive %2F match)', async () => {
    const m = setup({
      relations: [
        { rel: 'AttachedFile', url: 'https://example.com/file' },
        { rel: 'ArtifactLink', url: PR_URI.replace(/%2F/g, '%2f') },
      ],
    });

    const result = await linkWorkItemToPullRequest(m.connection, addInput);

    assert.strictEqual(m.updateWorkItem.mock.callCount(), 0);
    assert.strictEqual(result.changed, false);
    assert.strictEqual(result.outcome, 'already-linked');
    assert.strictEqual(result.workItem, m.current);
  });

  void test('remove sends the correct /relations/{index} path guarded by test /rev', async () => {
    const m = setup({
      relations: [
        { rel: 'AttachedFile', url: 'https://example.com/file' },
        { rel: 'ArtifactLink', url: OTHER_URI },
        { rel: 'ArtifactLink', url: PR_URI },
      ],
    });

    const result = await linkWorkItemToPullRequest(m.connection, {
      ...addInput,
      action: 'remove',
    });

    assert.deepStrictEqual(m.updateWorkItem.mock.calls[0]?.arguments[1], [
      { op: 'test', path: '/rev', value: 5 },
      { op: 'remove', path: '/relations/2' },
    ]);
    assert.strictEqual(result.changed, true);
    assert.strictEqual(result.outcome, 'unlinked');
    assert.strictEqual(result.action, 'remove');
  });

  void test('remove does nothing when the PR is not linked', async () => {
    const m = setup({ relations: [{ rel: 'ArtifactLink', url: OTHER_URI }] });

    const result = await linkWorkItemToPullRequest(m.connection, {
      ...addInput,
      action: 'remove',
    });

    assert.strictEqual(m.updateWorkItem.mock.callCount(), 0);
    assert.strictEqual(result.changed, false);
    assert.strictEqual(result.outcome, 'not-linked');
  });

  void test('only ArtifactLink relations count as an existing link', async () => {
    const m = setup({ relations: [{ rel: 'Hyperlink', url: PR_URI }] });
    const result = await linkWorkItemToPullRequest(m.connection, addInput);
    assert.strictEqual(result.outcome, 'linked');
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 1);
  });

  void test('pre-resolved GUIDs skip getRepository and the Git API entirely', async () => {
    const m = setup();

    const result = await linkWorkItemToPullRequest(m.connection, {
      workItemId: 101,
      pullRequestId: 42,
      projectGuid: PROJECT_GUID.toUpperCase(),
      repositoryGuid: REPO_GUID.toUpperCase(),
    });

    assert.strictEqual(m.getGitApi.mock.callCount(), 0);
    assert.strictEqual(m.getRepository.mock.callCount(), 0);
    assert.strictEqual(result.artifactUri, PR_URI);
    assert.deepStrictEqual(
      m.getWorkItem.mock.calls[0]?.arguments.at(-1),
      undefined,
    );
  });

  void test('rejects invalid input with AzureDevOpsValidationError before any network call', async () => {
    const m = setup();
    const invalidInputs = [
      { workItemId: 101, pullRequestId: 42 },
      { workItemId: 101, pullRequestId: 42, repositoryId: '   ' },
      { workItemId: 101, pullRequestId: 42, projectGuid: PROJECT_GUID },
      { workItemId: 101, pullRequestId: 42, repositoryGuid: REPO_GUID },
      {
        workItemId: 101,
        pullRequestId: 42,
        projectGuid: 'not-a-guid',
        repositoryGuid: REPO_GUID,
      },
    ];
    for (const input of invalidInputs) {
      await assert.rejects(
        () => linkWorkItemToPullRequest(m.connection, input),
        AzureDevOpsValidationError,
      );
    }
    assert.strictEqual(m.getGitApi.mock.callCount(), 0);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 0);
  });

  void test('rejects a non-positive pull request ID after GUID resolution without writing', async () => {
    const m = setup();
    await assert.rejects(
      () =>
        linkWorkItemToPullRequest(m.connection, {
          ...addInput,
          pullRequestId: 0,
        }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 0);
  });

  void test('maps missing repository and missing work item to AzureDevOpsResourceNotFoundError', async () => {
    const noRepo = setup({ repository: null });
    await assert.rejects(
      () => linkWorkItemToPullRequest(noRepo.connection, addInput),
      AzureDevOpsResourceNotFoundError,
    );

    const noItem = setup({ workItem: 'missing' });
    await assert.rejects(
      () => linkWorkItemToPullRequest(noItem.connection, addInput),
      AzureDevOpsResourceNotFoundError,
    );
    assert.strictEqual(noItem.updateWorkItem.mock.callCount(), 0);

    const thrown404 = setup();
    thrown404.getWorkItem.mock.mockImplementation(() =>
      Promise.reject(Object.assign(new Error('gone'), { statusCode: 404 })),
    );
    await assert.rejects(
      () => linkWorkItemToPullRequest(thrown404.connection, addInput),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void test('wraps unexpected errors in AzureDevOpsError', async () => {
    const m = setup();
    m.updateWorkItem.mock.mockImplementation(() =>
      Promise.reject(new Error('Network failure')),
    );
    await assert.rejects(
      () => linkWorkItemToPullRequest(m.connection, addInput),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.strictEqual(
          err.message,
          'Failed to add pull request link: Network failure',
        );
        return true;
      },
    );
  });

  void test('registers link_work_item_to_pr as non-destructive idempotent closed-world write tool with structuredContent', async () => {
    const tool = workItemsFeature.tools.find(
      (t) => t.name === 'link_work_item_to_pr',
    );
    assert.ok(tool);
    assert.strictEqual(tool.readOnly, false);
    assert.strictEqual(tool.annotations.readOnlyHint, false);
    assert.strictEqual(tool.annotations.destructiveHint, false);
    assert.strictEqual(tool.annotations.idempotentHint, true);
    assert.strictEqual(tool.annotations.openWorldHint, false);

    const m = setup();
    const ctx = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        defaultProject: 'DemoProject',
      },
      { webApiFactory: mock.fn(() => Promise.resolve(m.connection)) },
    );
    const result = await tool.execute(ctx, {
      workItemId: 101,
      pullRequestId: 42,
      repositoryId: 'MyRepo',
    });
    assert.ok(result.structuredContent);
    assert.strictEqual(result.structuredContent['changed'], true);
    assert.strictEqual(result.structuredContent['outcome'], 'linked');
    assert.strictEqual(result.structuredContent['artifactUri'], PR_URI);
  });
});
