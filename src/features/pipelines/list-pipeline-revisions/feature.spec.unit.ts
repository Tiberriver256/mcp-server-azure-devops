import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { listPipelineRevisions } from './feature.ts';

void describe('listPipelineRevisions handler unit tests', () => {
  void it('calls buildApi.getDefinitionRevisions and returns sorted revisions', async () => {
    const getDefinitionRevisions = mock.fn(async () => [
      { revision: 1, name: 'CI', changeType: 1 },
      { revision: 3, name: 'CI-v3', changeType: 2, comment: 'Updated' },
      { revision: 2, name: 'CI-v2', changeType: 2 },
    ]);
    const connection = {
      getBuildApi: async () => ({ getDefinitionRevisions }),
    } as unknown as WebApi;

    const result = await listPipelineRevisions(connection, {
      projectId: 'MyProj',
      pipelineId: 15,
      top: 2,
      order: 'desc',
    });

    assert.strictEqual(getDefinitionRevisions.mock.callCount(), 1);
    assert.deepStrictEqual(getDefinitionRevisions.mock.calls[0]?.arguments, [
      'MyProj',
      15,
    ]);
    assert.strictEqual(result.totalCount, 3);
    assert.strictEqual(result.count, 2);
    assert.deepStrictEqual(
      result.revisions.map((r) => r.revision),
      [3, 2],
    );
  });

  void it('propagates validation errors and wraps unexpected errors', async () => {
    const connection = {
      getBuildApi: async () => ({
        getDefinitionRevisions: async () => {
          throw new Error('forbidden');
        },
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        listPipelineRevisions(connection, {
          projectId: 'MyProj',
          pipelineId: -1,
        }),
      AzureDevOpsValidationError,
    );

    await assert.rejects(
      () =>
        listPipelineRevisions(connection, {
          projectId: 'MyProj',
          pipelineId: 15,
        }),
      (err: unknown) =>
        err instanceof AzureDevOpsError && err.message.includes('forbidden'),
    );
  });
});
