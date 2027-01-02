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
import { updateWorkItemComment } from './feature.ts';

const COMMENTS_LOCATION_ID = '608aac0a-32e1-4493-a863-b9cf4566d257';

interface SetupOptions {
  location?: { resourceVersion: number } | undefined | 'throw';
  restResponse?: { statusCode: number; result: unknown };
  restError?: Error;
  requestUrl?: string | undefined;
  apiVersion?: string;
  teamProject?: string;
}

function setup(options: SetupOptions = {}) {
  const updatedComment = {
    id: 7,
    workItemId: 101,
    version: 2,
    text: 'Edited',
  };
  const beginGetLocation = mock.fn((..._args: unknown[]) => {
    if (options.location === 'throw') {
      return Promise.reject(new Error('probe failed'));
    }
    return Promise.resolve(options.location);
  });
  const getVersioningData = mock.fn((..._args: unknown[]) =>
    Promise.resolve({
      apiVersion: options.apiVersion ?? '7.1-preview.4',
      requestUrl:
        'requestUrl' in options
          ? options.requestUrl
          : 'https://dev.azure.com/org/DemoProject/_apis/wit/workItems/101/comments/7',
    }),
  );
  const createRequestOptions = mock.fn((..._args: unknown[]) => ({
    acceptHeader: 'application/json',
  }));
  const restUpdate = mock.fn((..._args: unknown[]) =>
    options.restError
      ? Promise.reject(options.restError)
      : Promise.resolve(
          options.restResponse ?? { statusCode: 200, result: updatedComment },
        ),
  );
  const getWorkItem = mock.fn((..._args: unknown[]) =>
    Promise.resolve({
      id: 101,
      fields: { 'System.TeamProject': options.teamProject ?? 'ResolvedProj' },
    }),
  );
  const getWorkItemTrackingApi = mock.fn(() =>
    Promise.resolve({
      getWorkItem,
      vsoClient: { beginGetLocation, getVersioningData },
      createRequestOptions,
      rest: { update: restUpdate },
    }),
  );
  const connection = {
    serverUrl: 'https://dev.azure.com/org',
    getWorkItemTrackingApi,
  } as unknown as WebApi;
  return {
    connection,
    updatedComment,
    beginGetLocation,
    getVersioningData,
    createRequestOptions,
    restUpdate,
    getWorkItem,
    getWorkItemTrackingApi,
  };
}

const base = { workItemId: 101, commentId: 7, projectId: 'DemoProject' };

void describe('updateWorkItemComment unit', () => {
  void test('Services (resourceVersion 4) passes format to getVersioningData and PATCHes {text}', async () => {
    const m = setup({ location: { resourceVersion: 4 } });

    const result = await updateWorkItemComment(m.connection, {
      ...base,
      text: '  **Edited**  ',
      format: 'markdown',
    });

    assert.deepStrictEqual(m.beginGetLocation.mock.calls[0]?.arguments, [
      'wit',
      COMMENTS_LOCATION_ID,
    ]);
    assert.deepStrictEqual(m.getVersioningData.mock.calls[0]?.arguments, [
      '7.1-preview.4',
      'wit',
      COMMENTS_LOCATION_ID,
      { project: 'DemoProject', workItemId: 101, commentId: 7 },
      { format: 'markdown' },
    ]);
    assert.deepStrictEqual(m.createRequestOptions.mock.calls[0]?.arguments, [
      'application/json',
      '7.1-preview.4',
    ]);
    assert.deepStrictEqual(m.restUpdate.mock.calls[0]?.arguments, [
      'https://dev.azure.com/org/DemoProject/_apis/wit/workItems/101/comments/7',
      { text: '**Edited**' },
      { acceptHeader: 'application/json' },
    ]);
    assert.strictEqual(m.getWorkItem.mock.callCount(), 0);
    assert.deepStrictEqual(result, m.updatedComment);
  });

  void test('Services without an explicit format sends no query params', async () => {
    const m = setup({ location: { resourceVersion: 4 } });
    await updateWorkItemComment(m.connection, { ...base, text: 'Hi' });
    assert.strictEqual(
      m.getVersioningData.mock.calls[0]?.arguments[4],
      undefined,
    );
  });

  void test('Server 2020/2022 (resourceVersion 3) uses 7.0-preview.3 and accepts html', async () => {
    const m = setup({
      location: { resourceVersion: 3 },
      apiVersion: '7.0-preview.3',
    });

    await updateWorkItemComment(m.connection, {
      ...base,
      text: '<b>Edited</b>',
      format: undefined,
    });
    assert.strictEqual(
      m.getVersioningData.mock.calls[0]?.arguments[0],
      '7.0-preview.3',
    );
    assert.strictEqual(
      m.getVersioningData.mock.calls[0]?.arguments[4],
      undefined,
    );
    assert.deepStrictEqual(m.restUpdate.mock.calls[0]?.arguments[1], {
      text: '<b>Edited</b>',
    });
  });

  void test('Server 2020/2022 (resourceVersion 3) rejects markdown before any write', async () => {
    const m = setup({ location: { resourceVersion: 3 } });
    await assert.rejects(
      () =>
        updateWorkItemComment(m.connection, {
          ...base,
          text: 'x',
          format: 'markdown',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsValidationError);
        assert.match(err.message, /markdown/);
        return true;
      },
    );
    assert.strictEqual(m.getVersioningData.mock.callCount(), 0);
    assert.strictEqual(m.restUpdate.mock.callCount(), 0);
  });

  void test('Server 2019 RTM (no comments location) throws AzureDevOpsValidationError', async () => {
    for (const location of [
      undefined,
      'throw' as const,
      { resourceVersion: 2 },
    ]) {
      const m = setup({ location });
      await assert.rejects(
        () => updateWorkItemComment(m.connection, { ...base, text: 'x' }),
        (err: unknown) => {
          assert.ok(err instanceof AzureDevOpsValidationError);
          assert.match(err.message, /Server 2020/);
          return true;
        },
      );
      assert.strictEqual(m.restUpdate.mock.callCount(), 0);
    }
  });

  void test('resolves the project from the work item when projectId is omitted', async () => {
    const m = setup({ location: { resourceVersion: 4 } });
    await updateWorkItemComment(m.connection, {
      workItemId: 101,
      commentId: 7,
      text: 'x',
    });
    assert.deepStrictEqual(m.getWorkItem.mock.calls[0]?.arguments, [
      101,
      ['System.TeamProject'],
    ]);
    assert.deepStrictEqual(m.getVersioningData.mock.calls[0]?.arguments[3], {
      project: 'ResolvedProj',
      workItemId: 101,
      commentId: 7,
    });
  });

  void test('rejects invalid input before any network call', async () => {
    const m = setup({ location: { resourceVersion: 4 } });
    const invalidInputs = [
      { ...base, text: '' },
      { ...base, text: '   \n\t' },
      { ...base, text: 'x', workItemId: 0 },
      { ...base, text: 'x', commentId: -1 },
      { ...base, text: 'x', commentId: 1.5 },
    ];
    for (const input of invalidInputs) {
      await assert.rejects(
        () => updateWorkItemComment(m.connection, input),
        AzureDevOpsValidationError,
      );
    }
    assert.strictEqual(m.getWorkItemTrackingApi.mock.callCount(), 0);
  });

  void test('maps a 404 response and an empty result to AzureDevOpsResourceNotFoundError', async () => {
    const notFound = setup({
      location: { resourceVersion: 4 },
      restResponse: { statusCode: 404, result: null },
    });
    await assert.rejects(
      () => updateWorkItemComment(notFound.connection, { ...base, text: 'x' }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsResourceNotFoundError);
        assert.match(err.message, /7/);
        return true;
      },
    );

    const empty = setup({
      location: { resourceVersion: 4 },
      restResponse: { statusCode: 200, result: null },
    });
    await assert.rejects(
      () => updateWorkItemComment(empty.connection, { ...base, text: 'x' }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void test('maps a thrown 404 during project resolution to AzureDevOpsResourceNotFoundError', async () => {
    const m = setup({ location: { resourceVersion: 4 } });
    m.getWorkItem.mock.mockImplementation(() =>
      Promise.reject(Object.assign(new Error('gone'), { statusCode: 404 })),
    );
    await assert.rejects(
      () =>
        updateWorkItemComment(m.connection, {
          workItemId: 999,
          commentId: 7,
          text: 'x',
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void test('fails when the endpoint URL cannot be resolved', async () => {
    const m = setup({
      location: { resourceVersion: 4 },
      requestUrl: undefined,
    });
    await assert.rejects(
      () => updateWorkItemComment(m.connection, { ...base, text: 'x' }),
      AzureDevOpsError,
    );
    assert.strictEqual(m.restUpdate.mock.callCount(), 0);
  });

  void test('wraps unexpected errors in AzureDevOpsError', async () => {
    const m = setup({
      location: { resourceVersion: 4 },
      restError: new Error('Network failure'),
    });
    await assert.rejects(
      () => updateWorkItemComment(m.connection, { ...base, text: 'x' }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.match(err.message, /Network failure/);
        return true;
      },
    );
  });

  void test('registers update_work_item_comment as non-destructive idempotent closed-world write tool with structuredContent', async () => {
    const tool = workItemsFeature.tools.find(
      (t) => t.name === 'update_work_item_comment',
    );
    assert.ok(tool);
    assert.strictEqual(tool.readOnly, false);
    assert.strictEqual(tool.annotations.readOnlyHint, false);
    assert.strictEqual(tool.annotations.destructiveHint, false);
    assert.strictEqual(tool.annotations.idempotentHint, true);
    assert.strictEqual(tool.annotations.openWorldHint, false);

    const m = setup({ location: { resourceVersion: 4 } });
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
      commentId: 7,
      text: 'Edited',
      format: 'markdown',
    });
    assert.deepStrictEqual(result.structuredContent, m.updatedComment);
    assert.deepStrictEqual(m.getVersioningData.mock.calls[0]?.arguments[4], {
      format: 'markdown',
    });
  });
});
