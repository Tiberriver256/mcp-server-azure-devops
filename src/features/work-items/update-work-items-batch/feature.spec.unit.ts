import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import { AzureDevOpsValidationError } from '../../../shared/errors/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { workItemsFeature } from '../index.ts';
import { updateWorkItemsBatch } from './feature.ts';

interface Options {
  failIds?: readonly number[];
  currentTags?: string;
  onUpdate?: (id: number) => Promise<void>;
}

function setup(options: Options = {}) {
  const updateWorkItem = mock.fn(async (...args: unknown[]) => {
    const id = args[2] as number;
    await options.onUpdate?.(id);
    if (options.failIds?.includes(id)) {
      throw new Error(`boom ${id}`);
    }
    return {
      id,
      rev: 2,
      url: `https://dev.azure.com/org/_apis/wit/workItems/${id}`,
      fields: { 'System.Title': `Item ${id}` },
      relations: [{ rel: 'x', url: 'y' }],
    };
  });
  const getWorkItem = mock.fn((..._args: unknown[]) =>
    Promise.resolve({ id: 1, fields: { 'System.Tags': options.currentTags } }),
  );
  const getWorkItemTrackingApi = mock.fn(() =>
    Promise.resolve({ updateWorkItem, getWorkItem }),
  );
  const connection = {
    serverUrl: 'https://dev.azure.com/org',
    getWorkItemTrackingApi,
  } as unknown as WebApi;
  return { connection, updateWorkItem, getWorkItem, getWorkItemTrackingApi };
}

void describe('updateWorkItemsBatch unit', () => {
  void test('updates every item and reports per-item success with a trimmed work item', async () => {
    const m = setup();

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 1, title: 'One' },
        { workItemId: 2, state: 'Resolved' },
      ],
    });

    assert.strictEqual(result.total, 2);
    assert.strictEqual(result.succeededCount, 2);
    assert.strictEqual(result.failedCount, 0);
    assert.strictEqual(result.skippedCount, 0);
    assert.deepStrictEqual(result.results, [
      {
        workItemId: 1,
        status: 'succeeded',
        workItem: {
          id: 1,
          rev: 2,
          url: 'https://dev.azure.com/org/_apis/wit/workItems/1',
          fields: { 'System.Title': 'Item 1' },
        },
      },
      {
        workItemId: 2,
        status: 'succeeded',
        workItem: {
          id: 2,
          rev: 2,
          url: 'https://dev.azure.com/org/_apis/wit/workItems/2',
          fields: { 'System.Title': 'Item 2' },
        },
      },
    ]);
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 2);
    const byId = new Map(
      m.updateWorkItem.mock.calls.map((call) => [
        call.arguments[2] as number,
        call.arguments[1],
      ]),
    );
    assert.deepStrictEqual(byId.get(1), [
      { op: 'add', path: '/fields/System.Title', value: 'One' },
    ]);
    assert.deepStrictEqual(byId.get(2), [
      { op: 'add', path: '/fields/System.State', value: 'Resolved' },
    ]);
    for (const call of m.updateWorkItem.mock.calls) {
      assert.strictEqual(call.arguments.length, 8);
      assert.strictEqual(call.arguments[7], WorkItemExpand.None);
    }
  });

  void test('passes WorkItemExpand.None as the 8th argument to witApi.updateWorkItem for every item', async () => {
    const m = setup({ currentTags: 'existing' });

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 10, title: 'Updated Title' },
        { workItemId: 11, state: 'Active' },
        { workItemId: 12, tagsToAdd: ['batch-tag'] },
      ],
    });

    assert.strictEqual(result.succeededCount, 3);
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 3);
    for (const call of m.updateWorkItem.mock.calls) {
      assert.strictEqual(call.arguments.length, 8);
      assert.strictEqual(call.arguments[7], WorkItemExpand.None);
      assert.notStrictEqual(call.arguments[7], WorkItemExpand.All);
    }
  });

  void test('continues after a failure by default and reports the failed item', async () => {
    const m = setup({ failIds: [2] });

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 1, title: 'a' },
        { workItemId: 2, title: 'b' },
        { workItemId: 3, title: 'c' },
      ],
    });

    assert.strictEqual(result.succeededCount, 2);
    assert.strictEqual(result.failedCount, 1);
    assert.strictEqual(result.skippedCount, 0);
    assert.deepStrictEqual(
      result.results.map((r) => [r.workItemId, r.status]),
      [
        [1, 'succeeded'],
        [2, 'failed'],
        [3, 'succeeded'],
      ],
    );
    const failed = result.results[1];
    assert.ok(failed?.status === 'failed');
    assert.match(failed.error, /boom 2/);
  });

  void test('skips items that have not started after a failure when continueOnError is false', async () => {
    const m = setup({ failIds: [1] });

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 1, title: 'a' },
        { workItemId: 2, title: 'b' },
        { workItemId: 3, title: 'c' },
      ],
      continueOnError: false,
      concurrency: 1,
    });

    assert.deepStrictEqual(
      result.results.map((r) => [r.workItemId, r.status]),
      [
        [1, 'failed'],
        [2, 'skipped'],
        [3, 'skipped'],
      ],
    );
    assert.strictEqual(result.failedCount, 1);
    assert.strictEqual(result.skippedCount, 2);
    assert.strictEqual(result.succeededCount, 0);
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 1);
    const skipped = result.results[1];
    assert.ok(skipped?.status === 'skipped');
    assert.match(skipped.reason, /continueOnError is false/);
  });

  void test('never runs more updates in parallel than the concurrency limit', async () => {
    let active = 0;
    let peak = 0;
    const m = setup({
      onUpdate: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => {
          setTimeout(() => {
            resolve();
          }, 5);
        });
        active -= 1;
      },
    });

    const items = Array.from({ length: 8 }, (_, i) => ({
      workItemId: i + 1,
      title: `t${i + 1}`,
    }));
    const result = await updateWorkItemsBatch(m.connection, {
      items,
      concurrency: 2,
    });

    assert.strictEqual(result.succeededCount, 8);
    assert.strictEqual(peak, 2);
    assert.deepStrictEqual(
      result.results.map((r) => r.workItemId),
      items.map((i) => i.workItemId),
    );
  });

  void test('merges tags through the single-item logic using the live System.Tags value', async () => {
    const m = setup({ currentTags: 'alpha; beta' });

    await updateWorkItemsBatch(m.connection, {
      items: [
        {
          workItemId: 1,
          tagsToAdd: ['Gamma', 'ALPHA'],
          tagsToRemove: ['beta'],
        },
      ],
    });

    assert.deepStrictEqual(m.getWorkItem.mock.calls[0]?.arguments, [
      1,
      ['System.Tags'],
    ]);
    assert.deepStrictEqual(m.updateWorkItem.mock.calls[0]?.arguments[1], [
      { op: 'replace', path: '/fields/System.Tags', value: 'alpha; Gamma' },
    ]);
  });

  void test('rejects malformed batches whole, before any network call', async () => {
    const m = setup();
    const invalidInputs = [
      { items: [] },
      {
        items: Array.from({ length: 51 }, (_, i) => ({
          workItemId: i + 1,
          title: 't',
        })),
      },
      { items: [{ workItemId: 1 }] },
      {
        items: [
          { workItemId: 1, title: 'a' },
          { workItemId: 1, title: 'b' },
        ],
      },
      { items: [{ workItemId: 0, title: 'a' }] },
      { items: [{ workItemId: 1, title: 'a' }], concurrency: 6 },
      { items: [{ workItemId: 1, title: 'a' }], concurrency: 0 },
    ];
    for (const input of invalidInputs) {
      await assert.rejects(
        () => updateWorkItemsBatch(m.connection, input),
        AzureDevOpsValidationError,
      );
    }
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 0);
    assert.strictEqual(m.getWorkItemTrackingApi.mock.callCount(), 0);
  });

  void test('aborts when the signal is already aborted', async () => {
    const m = setup();
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(() =>
      updateWorkItemsBatch(
        m.connection,
        { items: [{ workItemId: 1, title: 'a' }] },
        { signal: controller.signal },
      ),
    );
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 0);
  });

  void test('registers update_work_items_batch as non-destructive non-idempotent closed-world write tool with structuredContent', async () => {
    const tool = workItemsFeature.tools.find(
      (t) => t.name === 'update_work_items_batch',
    );
    assert.ok(tool);
    assert.strictEqual(tool.readOnly, false);
    assert.strictEqual(tool.annotations.readOnlyHint, false);
    assert.strictEqual(tool.annotations.destructiveHint, false);
    assert.strictEqual(tool.annotations.idempotentHint, false);
    assert.strictEqual(tool.annotations.openWorldHint, false);

    const m = setup({ failIds: [2] });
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
      items: [
        { workItemId: 1, title: 'a' },
        { workItemId: 2, title: 'b' },
      ],
    });
    assert.ok(result.structuredContent);
    assert.strictEqual(result.structuredContent.total, 2);
    assert.strictEqual(result.structuredContent.succeededCount, 1);
    assert.strictEqual(result.structuredContent.failedCount, 1);
  });

  void test('rejects invalid tool arguments before calling Azure DevOps', async () => {
    const tool = workItemsFeature.tools.find(
      (t) => t.name === 'update_work_items_batch',
    );
    assert.ok(tool);
    const m = setup();
    const factory = mock.fn(() => Promise.resolve(m.connection));
    const ctx = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
      },
      { webApiFactory: factory },
    );
    await assert.rejects(() => tool.execute(ctx, { items: [] }));
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 0);
  });
});
