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
  currentTagsById?: Readonly<Record<number, string | undefined>>;
  missingIds?: readonly number[];
  failBatchGet?: boolean | Error;
  omitBatchGetMethod?: boolean;
  failOnGetWorkItem?: boolean;
  onUpdate?: (id: number) => Promise<void>;
}

function setup(options: Options = {}) {
  const missingSet = new Set(options.missingIds ?? []);
  const resolveTags = (id: number): string | undefined =>
    options.currentTagsById && id in options.currentTagsById
      ? options.currentTagsById[id]
      : options.currentTags;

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
    if (options.failOnGetWorkItem) {
      throw new Error('Unexpected per-item getWorkItem call');
    }
    const id = args[0] as number;
    if (missingSet.has(id)) {
      return Promise.resolve(undefined);
    }
    return Promise.resolve({
      id,
      fields: { 'System.Tags': resolveTags(id) },
    });
  });
  const getWorkItemsBatch = mock.fn((...args: unknown[]) => {
    if (options.failBatchGet) {
      return Promise.reject(
        options.failBatchGet instanceof Error
          ? options.failBatchGet
          : new Error('batch get failed'),
      );
    }
    const request = args[0] as { ids?: number[] };
    const items = (request.ids ?? [])
      .filter((id) => !missingSet.has(id))
      .map((id) => {
        const rawTags = resolveTags(id);
        return {
          id,
          fields: rawTags === undefined ? {} : { 'System.Tags': rawTags },
        };
      });
    return Promise.resolve(items);
  });
  const witApi = options.omitBatchGetMethod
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
    assert.strictEqual(result.structuredContent['total'], 2);
    assert.strictEqual(result.structuredContent['succeededCount'], 1);
    assert.strictEqual(result.structuredContent['failedCount'], 1);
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

  void test('prefetches System.Tags once for a 50-item tag batch and issues zero per-item getWorkItem calls', async () => {
    const currentTagsById: Record<number, string> = {};
    const items = Array.from({ length: 50 }, (_, index) => {
      const id = index + 1;
      currentTagsById[id] = `existing-${id}`;
      return { workItemId: id, tagsToAdd: ['triaged'] };
    });
    const m = setup({ currentTagsById, failOnGetWorkItem: true });

    const result = await updateWorkItemsBatch(m.connection, { items });

    assert.strictEqual(result.total, 50);
    assert.strictEqual(result.succeededCount, 50);
    assert.strictEqual(result.failedCount, 0);
    assert.strictEqual(result.skippedCount, 0);
    assert.strictEqual(m.getWorkItemTrackingApi.mock.callCount(), 1);
    assert.strictEqual(m.getWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 0);
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 50);
    assert.deepStrictEqual(m.getWorkItemsBatch.mock.calls[0]?.arguments, [
      {
        ids: items.map((item) => item.workItemId),
        fields: ['System.Tags'],
        errorPolicy: 2,
      },
    ]);
    const patchById = new Map(
      m.updateWorkItem.mock.calls.map((call) => [
        call.arguments[2] as number,
        call.arguments[1],
      ]),
    );
    assert.deepStrictEqual(patchById.get(1), [
      {
        op: 'replace',
        path: '/fields/System.Tags',
        value: 'existing-1; triaged',
      },
    ]);
    assert.deepStrictEqual(patchById.get(50), [
      {
        op: 'replace',
        path: '/fields/System.Tags',
        value: 'existing-50; triaged',
      },
    ]);
  });

  void test('does not invoke getWorkItemsBatch when 0 or 1 items mutate tags', async () => {
    const noTagMock = setup();
    await updateWorkItemsBatch(noTagMock.connection, {
      items: [
        { workItemId: 1, title: 'One' },
        { workItemId: 2, state: 'Active' },
      ],
    });
    assert.strictEqual(noTagMock.getWorkItemsBatch.mock.callCount(), 0);
    assert.strictEqual(noTagMock.getWorkItem.mock.callCount(), 0);
    assert.strictEqual(noTagMock.updateWorkItem.mock.callCount(), 2);

    const singleTagMock = setup({ currentTagsById: { 1: 'alpha' } });
    await updateWorkItemsBatch(singleTagMock.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['beta'] },
        { workItemId: 2, title: 'No tags' },
      ],
    });
    assert.strictEqual(singleTagMock.getWorkItemsBatch.mock.callCount(), 0);
    assert.strictEqual(singleTagMock.getWorkItem.mock.callCount(), 1);
    assert.strictEqual(singleTagMock.updateWorkItem.mock.callCount(), 2);
  });

  void test('prefetches only tag-mutating IDs in mixed batches and distinguishes empty vs non-empty tags', async () => {
    const m = setup({
      currentTagsById: {
        1: '',
        3: undefined,
        4: 'alpha; beta',
      },
      failOnGetWorkItem: true,
    });

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['new-tag'] },
        { workItemId: 2, title: 'Title only' },
        { workItemId: 3, tags: ['fresh'] },
        { workItemId: 4, tagsToRemove: ['beta'], tagsToAdd: ['gamma'] },
      ],
    });

    assert.strictEqual(result.succeededCount, 4);
    assert.strictEqual(m.getWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 0);
    assert.deepStrictEqual(m.getWorkItemsBatch.mock.calls[0]?.arguments, [
      {
        ids: [1, 3, 4],
        fields: ['System.Tags'],
        errorPolicy: 2,
      },
    ]);

    const patchById = new Map(
      m.updateWorkItem.mock.calls.map((call) => [
        call.arguments[2] as number,
        call.arguments[1],
      ]),
    );
    assert.deepStrictEqual(patchById.get(1), [
      { op: 'add', path: '/fields/System.Tags', value: 'new-tag' },
    ]);
    assert.deepStrictEqual(patchById.get(2), [
      { op: 'add', path: '/fields/System.Title', value: 'Title only' },
    ]);
    assert.deepStrictEqual(patchById.get(3), [
      { op: 'add', path: '/fields/System.Tags', value: 'fresh' },
    ]);
    assert.deepStrictEqual(patchById.get(4), [
      { op: 'replace', path: '/fields/System.Tags', value: 'alpha; gamma' },
    ]);
  });

  void test('handles missing IDs from batch prefetch under continueOnError true and false', async () => {
    const continueMock = setup({
      currentTagsById: { 1: 'a', 3: 'c' },
      missingIds: [2],
      failOnGetWorkItem: true,
    });

    const continueResult = await updateWorkItemsBatch(continueMock.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['x'] },
        { workItemId: 2, tagsToAdd: ['y'] },
        { workItemId: 3, tagsToAdd: ['z'] },
      ],
      continueOnError: true,
    });

    assert.deepStrictEqual(
      continueResult.results.map((r) => [r.workItemId, r.status]),
      [
        [1, 'succeeded'],
        [2, 'failed'],
        [3, 'succeeded'],
      ],
    );
    const failedEntry = continueResult.results[1];
    assert.ok(failedEntry?.status === 'failed');
    assert.match(failedEntry.error, /Work item '2' not found/);
    assert.strictEqual(continueMock.updateWorkItem.mock.callCount(), 2);

    const stopMock = setup({
      currentTagsById: { 1: 'a', 3: 'c' },
      missingIds: [2, 4],
      failOnGetWorkItem: true,
    });

    const stopResult = await updateWorkItemsBatch(stopMock.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['x'] },
        { workItemId: 2, tagsToAdd: ['y'] },
        { workItemId: 3, tagsToAdd: ['z'] },
        { workItemId: 4, tagsToAdd: ['w'] },
      ],
      continueOnError: false,
      concurrency: 1,
    });

    assert.deepStrictEqual(
      stopResult.results.map((r) => [r.workItemId, r.status]),
      [
        [1, 'succeeded'],
        [2, 'failed'],
        [3, 'skipped'],
        [4, 'skipped'],
      ],
    );
    assert.strictEqual(stopMock.updateWorkItem.mock.callCount(), 1);
  });

  void test('falls back to per-item getWorkItem when getWorkItemsBatch throws or is unavailable', async () => {
    const throwingMock = setup({
      currentTagsById: { 1: 'a', 2: 'b' },
      failBatchGet: new Error('503 Service Unavailable'),
    });

    const throwingResult = await updateWorkItemsBatch(throwingMock.connection, {
      items: [
        { workItemId: 1, tagsToAdd: ['x'] },
        { workItemId: 2, tagsToAdd: ['y'] },
      ],
    });

    assert.strictEqual(throwingResult.succeededCount, 2);
    assert.strictEqual(throwingMock.getWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(throwingMock.getWorkItem.mock.callCount(), 2);
    assert.strictEqual(throwingMock.updateWorkItem.mock.callCount(), 2);

    const missingMethodMock = setup({
      currentTagsById: { 1: 'a', 2: 'b' },
      omitBatchGetMethod: true,
    });

    const missingMethodResult = await updateWorkItemsBatch(
      missingMethodMock.connection,
      {
        items: [
          { workItemId: 1, tagsToAdd: ['x'] },
          { workItemId: 2, tagsToAdd: ['y'] },
        ],
      },
    );

    assert.strictEqual(missingMethodResult.succeededCount, 2);
    assert.strictEqual(missingMethodMock.getWorkItem.mock.callCount(), 2);
    assert.strictEqual(missingMethodMock.updateWorkItem.mock.callCount(), 2);
  });

  void test('does not invoke getWorkItemsBatch or getWorkItemTrackingApi when signal is already aborted', async () => {
    const m = setup();
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(() =>
      updateWorkItemsBatch(
        m.connection,
        {
          items: [
            { workItemId: 1, tagsToAdd: ['a'] },
            { workItemId: 2, tagsToAdd: ['b'] },
          ],
        },
        { signal: controller.signal },
      ),
    );

    assert.strictEqual(m.getWorkItemTrackingApi.mock.callCount(), 0);
    assert.strictEqual(m.getWorkItemsBatch.mock.callCount(), 0);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 0);
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 0);
  });

  void test('passes WorkItemExpand.None alongside prefetchedTags for batch tag updates', async () => {
    const m = setup({
      currentTagsById: { 10: 'alpha', 20: 'beta' },
      failOnGetWorkItem: true,
    });

    const result = await updateWorkItemsBatch(m.connection, {
      items: [
        { workItemId: 10, tagsToAdd: ['one'] },
        { workItemId: 20, tagsToAdd: ['two'] },
      ],
    });

    assert.strictEqual(result.succeededCount, 2);
    assert.strictEqual(m.getWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 0);
    assert.strictEqual(m.updateWorkItem.mock.callCount(), 2);
    for (const call of m.updateWorkItem.mock.calls) {
      assert.strictEqual(call.arguments[7], WorkItemExpand.None);
    }
  });

  void test('rethrows immediately when tag prefetch fails after signal aborts', async () => {
    const controller = new AbortController();
    const abortError = new Error('Prefetch aborted');
    const getWorkItem = mock.fn(() => {
      throw new Error('Unexpected per-item getWorkItem fallback');
    });
    const updateWorkItem = mock.fn(() => {
      throw new Error('Unexpected updateWorkItem call');
    });
    const getWorkItemsBatch = mock.fn(() => {
      controller.abort();
      return Promise.reject(abortError);
    });
    const connection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItemsBatch,
          getWorkItem,
          updateWorkItem,
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        updateWorkItemsBatch(
          connection,
          {
            items: [
              { workItemId: 1, tagsToAdd: ['a'] },
              { workItemId: 2, tagsToAdd: ['b'] },
            ],
          },
          { signal: controller.signal },
        ),
      (err: unknown) => err === abortError,
    );

    assert.strictEqual(getWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(getWorkItem.mock.callCount(), 0);
    assert.strictEqual(updateWorkItem.mock.callCount(), 0);
  });
});
