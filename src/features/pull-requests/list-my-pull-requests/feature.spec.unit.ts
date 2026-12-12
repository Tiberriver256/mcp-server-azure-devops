import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { listMyPullRequests } from './feature.ts';

void describe('listMyPullRequests handler unit tests', () => {
  const userId = '33333333-3333-4333-8333-333333333333';

  function makeSession(gitApi: Record<string, unknown>) {
    const mockWebApi = {
      connect: mock.fn(() =>
        Promise.resolve({
          authenticatedUser: {
            id: userId,
            providerDisplayName: 'Grace Hopper',
          },
        }),
      ),
      getGitApi: mock.fn(() => Promise.resolve(gitApi)),
    } as unknown as WebApi;

    return createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        defaultProject: 'Demo',
      },
      { webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)) },
    );
  }

  void it('uses getPullRequestsByProject when repositoryId is omitted and deduplicates role=all', async () => {
    const getPullRequestsByProject = mock.fn(
      (
        _project: string,
        criteria: { creatorId?: string; reviewerId?: string },
      ) =>
        Promise.resolve(
          criteria.creatorId
            ? [
                {
                  pullRequestId: 1,
                  title: 'My PR',
                  status: 1,
                  creationDate: new Date('2026-12-12T10:00:00Z'),
                },
                {
                  pullRequestId: 2,
                  title: 'Self-reviewed PR',
                  status: 1,
                  reviewers: [{ id: userId, vote: 10 }],
                  creationDate: new Date('2026-12-12T11:00:00Z'),
                },
              ]
            : [
                {
                  pullRequestId: 2,
                  title: 'Self-reviewed PR',
                  status: 1,
                  reviewers: [{ id: userId, vote: 10 }],
                  creationDate: new Date('2026-12-12T11:00:00Z'),
                },
                {
                  pullRequestId: 3,
                  title: 'Review request',
                  status: 1,
                  reviewers: [{ id: userId, vote: 0 }],
                  creationDate: new Date('2026-12-12T12:00:00Z'),
                },
              ],
        ),
    );

    const ctx = makeSession({ getPullRequestsByProject });
    const res = await listMyPullRequests(ctx, { role: 'all' });

    assert.strictEqual(getPullRequestsByProject.mock.callCount(), 2);
    assert.strictEqual(res.count, 3);
    assert.deepStrictEqual(
      res.pullRequests.map((pr) => [pr.pullRequestId, pr.myRole, pr.myVote]),
      [
        [3, 'reviewer', 0],
        [2, 'both', 10],
        [1, 'author', undefined],
      ],
    );
  });

  void it('uses getPullRequests when repositoryId is provided for author and reviewer roles', async () => {
    const getPullRequests = mock.fn(() =>
      Promise.resolve([
        {
          pullRequestId: 9,
          title: 'Repo scoped PR',
          status: 1,
          reviewers: [{ id: userId, vote: 5 }],
          creationDate: new Date('2026-12-12T08:00:00Z'),
        },
      ]),
    );

    const ctx = makeSession({ getPullRequests });
    const authorRes = await listMyPullRequests(ctx, {
      repositoryId: 'core-repo',
      role: 'author',
      status: 'completed',
      top: 10,
      skip: 2,
    });
    assert.strictEqual(authorRes.repositoryId, 'core-repo');
    assert.strictEqual(authorRes.count, 1);
    assert.strictEqual(getPullRequests.mock.callCount(), 1);

    const reviewerRes = await listMyPullRequests(ctx, {
      repositoryId: 'core-repo',
      role: 'reviewer',
    });
    assert.strictEqual(reviewerRes.count, 1);
    assert.strictEqual(getPullRequests.mock.callCount(), 2);
  });

  void it('wraps unexpected errors in AzureDevOpsError', async () => {
    const ctx = makeSession({
      getPullRequestsByProject: mock.fn(() =>
        Promise.reject(new Error('network reset')),
      ),
    });

    await assert.rejects(() => listMyPullRequests(ctx), AzureDevOpsError);
  });
});
