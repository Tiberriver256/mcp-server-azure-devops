import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { listPrsByCommits } from './feature.ts';

void describe('listPrsByCommits handler unit tests', () => {
  void it('queries gitApi.getPullRequestQuery and returns normalized deduplicated PRs', async () => {
    const getPullRequestQuery = mock.fn(async () => ({
      results: [
        {
          abcdef12: [
            { pullRequestId: 12, title: 'Fix bug', status: 3, isDraft: false },
          ],
        },
      ],
    }));

    const connection = {
      getGitApi: async () => ({ getPullRequestQuery }),
    } as unknown as WebApi;

    const result = await listPrsByCommits(connection, {
      projectId: 'MyProj',
      repositoryId: 'MyRepo',
      commits: ['ABCDEF12', '12345678'],
      queryType: 'commit',
    });

    assert.strictEqual(getPullRequestQuery.mock.callCount(), 1);
    assert.deepStrictEqual(getPullRequestQuery.mock.calls[0]?.arguments, [
      { queries: [{ type: 2, items: ['abcdef12', '12345678'] }] },
      'MyRepo',
      'MyProj',
    ]);
    assert.strictEqual(result.commitCount, 2);
    assert.strictEqual(result.pullRequestCount, 1);
    assert.strictEqual(result.pullRequests[0]?.pullRequestId, 12);
    assert.deepStrictEqual(result.resultsByCommit['12345678'], []);
  });

  void it('throws AzureDevOpsResourceNotFoundError when API returns null', async () => {
    const connection = {
      getGitApi: async () => ({
        getPullRequestQuery: async () => null,
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        listPrsByCommits(connection, {
          projectId: 'MyProj',
          repositoryId: 'MyRepo',
          commits: ['abcdef12'],
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('propagates validation errors and wraps unexpected errors', async () => {
    const connection = {
      getGitApi: async () => ({
        getPullRequestQuery: async () => {
          throw new Error('network timeout');
        },
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        listPrsByCommits(connection, {
          projectId: 'MyProj',
          repositoryId: 'MyRepo',
          commits: ['not-hex!'],
        }),
      AzureDevOpsValidationError,
    );

    await assert.rejects(
      () =>
        listPrsByCommits(connection, {
          projectId: 'MyProj',
          repositoryId: 'MyRepo',
          commits: ['abcdef12'],
        }),
      (err: unknown) =>
        err instanceof AzureDevOpsError &&
        err.message.includes('network timeout'),
    );
  });
});
