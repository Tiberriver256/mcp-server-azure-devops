import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { getBuildChanges } from './feature.ts';

void describe('getBuildChanges handler unit tests', () => {
  void it('calls buildApi.getBuildChanges and preserves continuationToken', async () => {
    const paged = Object.assign(
      [
        {
          id: 'abc1234',
          type: 'TfsGit',
          message: 'Fix build',
        },
      ],
      { continuationToken: 'next-tok' },
    );
    const getBuildChangesMock = mock.fn(async () => paged);
    const connection = {
      getBuildApi: async () => ({ getBuildChanges: getBuildChangesMock }),
    } as unknown as WebApi;

    const result = await getBuildChanges(connection, {
      projectId: 'MyProj',
      buildId: 123,
      top: 25,
      continuationToken: 'tok-1',
      includeSourceChange: true,
    });

    assert.strictEqual(getBuildChangesMock.mock.callCount(), 1);
    assert.deepStrictEqual(getBuildChangesMock.mock.calls[0]?.arguments, [
      'MyProj',
      123,
      'tok-1',
      25,
      true,
    ]);
    assert.strictEqual(result.count, 1);
    assert.strictEqual(result.continuationToken, 'next-tok');
    assert.strictEqual(result.changes[0]?.id, 'abc1234');
  });

  void it('propagates validation errors and wraps unexpected errors', async () => {
    const connection = {
      getBuildApi: async () => ({
        getBuildChanges: async () => {
          throw new Error('server error');
        },
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () => getBuildChanges(connection, { projectId: 'MyProj', buildId: 0 }),
      AzureDevOpsValidationError,
    );

    await assert.rejects(
      () => getBuildChanges(connection, { projectId: 'MyProj', buildId: 10 }),
      (err: unknown) =>
        err instanceof AzureDevOpsError && err.message.includes('server error'),
    );
  });
});
