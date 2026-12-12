import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { renamePipeline } from './feature.ts';

void describe('renamePipeline handler unit tests', () => {
  void it('fetches definition, updates name/folder/comment, and returns normalized result', async () => {
    const getDefinition = mock.fn(async () => ({
      id: 42,
      name: 'Old-CI',
      path: '\\legacy',
      revision: 3,
    }));
    const updateDefinition = mock.fn(async (def: Record<string, unknown>) => ({
      ...def,
      revision: 4,
      url: 'https://dev.azure.com/org/MyProj/_apis/build/Definitions/42',
    }));

    const connection = {
      getBuildApi: async () => ({ getDefinition, updateDefinition }),
    } as unknown as WebApi;

    const result = await renamePipeline(connection, {
      projectId: 'MyProj',
      pipelineId: 42,
      newName: 'New-CI',
      newFolder: 'platform/ci',
      comment: 'Moved to platform folder',
    });

    assert.strictEqual(getDefinition.mock.callCount(), 1);
    assert.strictEqual(updateDefinition.mock.callCount(), 1);
    assert.strictEqual(result.previousName, 'Old-CI');
    assert.strictEqual(result.name, 'New-CI');
    assert.strictEqual(result.previousFolder, '\\legacy');
    assert.strictEqual(result.folder, '\\platform\\ci');
    assert.strictEqual(result.revision, 4);
    assert.strictEqual(result.comment, 'Moved to platform folder');
  });

  void it('rejects invalid name/folder before calling SDK and handles missing definition or errors', async () => {
    const connectionNotFound = {
      getBuildApi: async () => ({
        getDefinition: async () => null,
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        renamePipeline(connectionNotFound, {
          projectId: 'MyProj',
          pipelineId: 42,
          newName: 'bad/name',
        }),
      AzureDevOpsValidationError,
    );

    await assert.rejects(
      () =>
        renamePipeline(connectionNotFound, {
          projectId: 'MyProj',
          pipelineId: 42,
          newName: 'GoodName',
          newFolder: '../escape',
        }),
      AzureDevOpsValidationError,
    );

    await assert.rejects(
      () =>
        renamePipeline(connectionNotFound, {
          projectId: 'MyProj',
          pipelineId: 42,
          newName: 'GoodName',
        }),
      AzureDevOpsResourceNotFoundError,
    );

    const connectionUpdateFail = {
      getBuildApi: async () => ({
        getDefinition: async () => ({ id: 42, name: 'Old', path: '\\' }),
        updateDefinition: async () => {
          throw new Error('conflict 409');
        },
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        renamePipeline(connectionUpdateFail, {
          projectId: 'MyProj',
          pipelineId: 42,
          newName: 'NewName',
        }),
      (err: unknown) =>
        err instanceof AzureDevOpsError && err.message.includes('conflict 409'),
    );
  });
});
