import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { listMyBranches } from './feature.ts';

void describe('listMyBranches handler unit tests', () => {
  void it('scans a single repository with includeMyBranches=true and client-side prefix filter', async () => {
    const getRefs = mock.fn((..._args: unknown[]) =>
      Promise.resolve([
        {
          name: 'refs/heads/feat/one',
          objectId: '111',
          isLocked: false,
        },
        {
          name: 'refs/heads/fix/two',
          objectId: '222',
          isLocked: false,
        },
      ]),
    );
    const connection = {
      getGitApi: mock.fn(() => Promise.resolve({ getRefs })),
    } as unknown as WebApi;

    const result = await listMyBranches(connection, {
      projectId: 'Demo',
      repositoryId: 'repo-1',
      filter: 'feat/',
    });

    assert.strictEqual(result.scannedRepositories, 1);
    assert.strictEqual(result.truncatedRepositories, 0);
    assert.strictEqual(result.count, 1);
    assert.strictEqual(result.branches[0].name, 'feat/one');
    // Wire filter argument (3rd param to getRefs) must be undefined when includeMyBranches=true
    assert.strictEqual(getRefs.mock.calls[0]?.arguments[2], undefined);
    assert.strictEqual(getRefs.mock.calls[0]?.arguments[5], true);
  });

  void it('fans out across bounded project repositories when repositoryId is omitted', async () => {
    const getRepositories = mock.fn(() =>
      Promise.resolve([
        { id: 'r1', name: 'alpha' },
        { id: 'r2', name: 'beta' },
        { id: 'r3', name: 'gamma' },
      ]),
    );
    const getRefs = mock.fn((repoId: string) =>
      Promise.resolve([
        {
          name: `refs/heads/feat/${repoId}`,
          objectId: `sha-${repoId}`,
          isLocked: false,
        },
      ]),
    );
    const reportProgress = mock.fn(async () => {});
    const connection = {
      getGitApi: mock.fn(() => Promise.resolve({ getRepositories, getRefs })),
    } as unknown as WebApi;

    const result = await listMyBranches(
      connection,
      { projectId: 'Demo', maxRepositories: 2, top: 50 },
      { reportProgress },
    );

    assert.strictEqual(result.scannedRepositories, 2);
    assert.strictEqual(result.truncatedRepositories, 1);
    assert.strictEqual(result.hasMore, true);
    assert.deepStrictEqual(
      result.branches.map((b) => `${b.repositoryName}:${b.name}`),
      ['alpha:feat/r1', 'beta:feat/r2'],
    );
    assert.strictEqual(reportProgress.mock.callCount(), 2);
  });

  void it('wraps unexpected errors in AzureDevOpsError', async () => {
    const connection = {
      getGitApi: mock.fn(() => Promise.reject(new Error('unexpected failure'))),
    } as unknown as WebApi;

    await assert.rejects(
      () => listMyBranches(connection, { projectId: 'Demo' }),
      AzureDevOpsError,
    );
  });
});
