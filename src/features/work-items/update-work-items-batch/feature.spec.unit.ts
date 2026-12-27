import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import { AzureDevOpsValidationError } from '../../../shared/errors/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { workItemsFeature } from '../index.ts';
import { updateWorkItemsBatch } from './feature.ts';

interface Options {
  failIds?: readonly number[];
  currentTags?: string;
  tagsById?: ReadonlyMap<number, string | undefined>;
  missingIds?: readonly number[];
  includeGetWorkItemsBatch?: boolean;
  onGetWorkItemsBatch?: (request: {
    ids?: number[];
    fields?: string[];
    errorPolicy?: number;
  }) => unknown;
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
  const getWorkItem = mock.fn((...args: unknown[]) => {
    const id = args[0] as number;
    if (options.missingIds?.includes(id)) {
      return Promise.resolve(undefined);
    }
    const tags = options.tagsById?.has(id)
      ? options.tagsById.get(id)
      : options.currentTags;
    return Promise.resolve({ id, fields: { 'System.Tags': tags } });
  });
  const getWorkItemsBatch = mock.fn(
    async (request: {
      ids?: number[];
      fields?: string[];
      errorPolicy?: number;
    }) => {
      const override = await options.onGetWorkItemsBatch?.(request);
      if (override !== undefined) {
        return override;
      }
      return (request.ids ?? [])
        .filter((id) => !options.missingIds?.includes(id))
        .map((id) => {
          const tags = options.tagsById?.has(id)
            ? options.tagsById.get(id)
            : options.currentTags;
          return {
            id,
            fields: tags === undefined ? {} : { 'System.Tags': tags },
          };
        });
    },
  );
  const witApi =
    options.includeGetWorkItemsBatch === false
      ? { updateWorkItem, getWorkItem }
      : { updateWorkItem, getWorkItem, getWorkItemsBatch };
  const getWorkItemTrackingApi = mock.fn(() => Promise.resolve(witApi));
  const connection = {
    serverUrl: 'https://dev.azure.com/org',
    getWorkItemTrackingApi,
  } as unknown as WebApi;
  return {
    connection,
    updateWorkItem,
    getWorkItem,
    getWorkItemsBatch,
    getWorkItemTrackingApi,
  };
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

  void test('pre-fetches System.Tags in one getWorkItemsBatch call for multi-item tag batches', async () => {
    const m = setup({
      tagsById: new Map<number, string | undefined>([
        [1, 'alpha; beta'],
        [2, undefined],
        [4, 'existing'],
      ]),
    });

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['Gamma'], tagsToRemove: ['beta'] },
        { workItemId: 2, tagsToAdd: ['fresh'] },
        { workItemId: 3, title: 'No tags touched' },
        { workItemId: 4, tags: ['replaced'] },
      ],
    });

    assert.strictEqual(result.succeededCount, 4);
    assert.strictEqual(result.failedCount, 0);
    assert.strictEqual(m.getWorkItemsBatch.mock.callCount(), 1);
    assert.deepStrictEqual(m.getWorkItemsBatch.mock.calls[0]?.arguments, [
      {
        ids: [1, 2, 4],
        fields: ['System.Tags'],
        errorPolicy: 2,
      },
    ]);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 0);
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 4);

    const patchesById = new Map(
      m.updateWorkItem.mock.calls.map((call) => [
        call.arguments[2] as number,
        call.arguments[1],
      ]),
    );
    assert.deepStrictEqual(patchesById.get(1), [
      { op: 'replace', path: '/fields/System.Tags', value: 'alpha; Gamma' },
    ]);
    assert.deepStrictEqual(patchesById.get(2), [
      { op: 'add', path: '/fields/System.Tags', value: 'fresh' },
    ]);
    assert.deepStrictEqual(patchesById.get(3), [
      { op: 'add', path: '/fields/System.Title', value: 'No tags touched' },
    ]);
    assert.deepStrictEqual(patchesById.get(4), [
      { op: 'replace', path: '/fields/System.Tags', value: 'replaced' },
    ]);
  });

  void test('reduces a 50-item tag batch from 100 upstream calls to 51 (1 batch read + 50 updates)', async () => {
    const tagsById = new Map<number, string | undefined>();
    const items = Array.from({ length: 50 }, (_, index) => {
      const workItemId = index + 1;
      tagsById.set(workItemId, workItemId % 2 === 0 ? 'even' : undefined);
      return { workItemId, tagsToAdd: [`t${workItemId}`] };
    });
    const m = setup({ tagsById });

    const result = await updateWorkItemsBatch(m.connection, { items });

    assert.strictEqual(result.total, 50);
    assert.strictEqual(result.succeededCount, 50);
    assert.strictEqual(result.failedCount, 0);
    assert.strictEqual(m.getWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 0);
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 50);
    assert.strictEqual(
      m.getWorkItemsBatch.mock.callCount() +
        m.getWorkItem.mock.callCount() +
        m.updateWorkItem.mock.callCount(),
      51,
    );
  });

  void test('skips getWorkItemsBatch for single-item tag batches and non-tag batches', async () => {
    const singleTag = setup({ currentTags: 'a' });
    await updateWorkItemsBatch(singleTag.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['b'] },
        { workItemId: 2, title: 'No tags' },
      ],
    });
    assert.strictEqual(singleTag.getWorkItemsBatch.mock.callCount(), 0);
    assert.strictEqual(singleTag.getWorkItem.mock.callCount(), 1);

    const noTags = setup();
    await updateWorkItemsBatch(noTags.connection, {
      items: [
        { workItemId: 1, title: 'One' },
        { workItemId: 2, title: 'Two' },
      ],
    });
    assert.strictEqual(noTags.getWorkItemsBatch.mock.callCount(), 0);
    assert.strictEqual(noTags.getWorkItem.mock.callCount(), 0);
  });

  void test('falls back to per-item getWorkItem when getWorkItemsBatch omits a missing ID', async () => {
    const m = setup({
      tagsById: new Map<number, string | undefined>([
        [1, 'keep'],
        [3, 'also-keep'],
      ]),
      missingIds: [2],
    });

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['a'] },
        { workItemId: 2, tagsToAdd: ['b'] },
        { workItemId: 3, tagsToAdd: ['c'] },
      ],
    });

    assert.strictEqual(m.getWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 1);
    assert.deepStrictEqual(m.getWorkItem.mock.calls[0]?.arguments, [
      2,
      ['System.Tags'],
    ]);
    assert.strictEqual(result.succeededCount, 2);
    assert.strictEqual(result.failedCount, 1);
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
    assert.match(failed.error, /Work item '2' not found/);
  });

  void test('falls back to per-item getWorkItem when getWorkItemsBatch throws a non-abort error', async () => {
    const m = setup({
      currentTags: 'base',
      failIds: [2],
      onGetWorkItemsBatch: () => {
        throw new Error('batch endpoint unavailable');
      },
    });

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['one'] },
        { workItemId: 2, tagsToAdd: ['two'] },
        { workItemId: 3, tagsToAdd: ['three'] },
      ],
    });

    assert.strictEqual(m.getWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 3);
    assert.strictEqual(result.succeededCount, 2);
    assert.strictEqual(result.failedCount, 1);
    assert.deepStrictEqual(
      result.results.map((r) => [r.workItemId, r.status]),
      [
        [1, 'succeeded'],
        [2, 'failed'],
        [3, 'succeeded'],
      ],
    );
  });

  void test('falls back to per-item getWorkItem when witApi.getWorkItemsBatch is absent', async () => {
    const m = setup({
      currentTags: 'legacy',
      includeGetWorkItemsBatch: false,
    });

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['one'] },
        { workItemId: 2, tagsToAdd: ['two'] },
      ],
    });

    assert.strictEqual(result.succeededCount, 2);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 2);
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 2);
  });

  void test('aborts before pre-fetch and rethrows when aborted during getWorkItemsBatch', async () => {
    const preAborted = setup();
    const preController = new AbortController();
    preController.abort();

    await assert.rejects(() =>
      updateWorkItemsBatch(
        preAborted.connection,
        {
          items: [
            { workItemId: 1, tagsToAdd: ['a'] },
            { workItemId: 2, tagsToAdd: ['b'] },
          ],
        },
        { signal: preController.signal },
      ),
    );
    assert.strictEqual(preAborted.getWorkItemsBatch.mock.callCount(), 0);
    assert.strictEqual(preAborted.getWorkItem.mock.callCount(), 0);
    assert.strictEqual(preAborted.updateWorkItem.mock.callCount(), 0);

    const midController = new AbortController();
    const midAborted = setup({
      onGetWorkItemsBatch: () => {
        midController.abort();
        return [{ id: 1, fields: { 'System.Tags': 'a' } }];
      },
    });

    await assert.rejects(() =>
      updateWorkItemsBatch(
        midAborted.connection,
        {
          items: [
            { workItemId: 1, tagsToAdd: ['a'] },
            { workItemId: 2, tagsToAdd: ['b'] },
          ],
        },
        { signal: midController.signal },
      ),
    );
    assert.strictEqual(midAborted.getWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(midAborted.getWorkItem.mock.callCount(), 0);
    assert.strictEqual(midAborted.updateWorkItem.mock.callCount(), 0);
  });
});
