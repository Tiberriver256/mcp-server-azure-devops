import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { updatePullRequestComment } from './feature.ts';

void describe('updatePullRequestComment handler unit tests', () => {
  void it('updates comment directly when repositoryId is provided', async () => {
    const updateComment = mock.fn(async () => ({
      id: 3,
      content: 'Edited markdown',
      commentType: 1,
      isDeleted: false,
    }));

    const connection = {
      getGitApi: async () => ({ updateComment }),
    } as unknown as WebApi;

    const result = await updatePullRequestComment(connection, {
      projectId: 'MyProj',
      repositoryId: 'MyRepo',
      pullRequestId: 55,
      threadId: 10,
      commentId: 3,
      content: 'Edited markdown',
    });

    assert.strictEqual(updateComment.mock.callCount(), 1);
    assert.deepStrictEqual(updateComment.mock.calls[0]?.arguments, [
      { content: 'Edited markdown' },
      'MyRepo',
      55,
      10,
      3,
      'MyProj',
    ]);
    assert.strictEqual(result.commentId, 3);
    assert.strictEqual(result.content, 'Edited markdown');
    assert.strictEqual(result.repositoryId, 'MyRepo');
  });

  void it('derives repositoryId from pullRequestId when omitted', async () => {
    const getPullRequestById = mock.fn(async () => ({
      repository: { id: 'derived-repo-id' },
    }));
    const updateComment = mock.fn(async () => ({
      id: 1,
      content: 'Updated',
    }));

    const connection = {
      getGitApi: async () => ({ getPullRequestById, updateComment }),
    } as unknown as WebApi;

    const result = await updatePullRequestComment(connection, {
      projectId: 'MyProj',
      pullRequestId: 99,
      threadId: 4,
      commentId: 1,
      content: 'Updated',
    });

    assert.strictEqual(getPullRequestById.mock.callCount(), 1);
    assert.strictEqual(result.repositoryId, 'derived-repo-id');
  });

  void it('throws validation error when repositoryId cannot be derived and not-found when update returns null', async () => {
    const connectionNoRepo = {
      getGitApi: async () => ({
        getPullRequestById: async () => ({}),
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        updatePullRequestComment(connectionNoRepo, {
          projectId: 'MyProj',
          pullRequestId: 99,
          threadId: 4,
          commentId: 1,
          content: 'Updated',
        }),
      AzureDevOpsValidationError,
    );

    const connectionNull = {
      getGitApi: async () => ({
        updateComment: async () => null,
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        updatePullRequestComment(connectionNull, {
          projectId: 'MyProj',
          repositoryId: 'Repo',
          pullRequestId: 99,
          threadId: 4,
          commentId: 1,
          content: 'Updated',
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('wraps unexpected errors as AzureDevOpsError', async () => {
    const connection = {
      getGitApi: async () => ({
        updateComment: async () => {
          throw new Error('HTTP 500');
        },
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        updatePullRequestComment(connection, {
          projectId: 'MyProj',
          repositoryId: 'Repo',
          pullRequestId: 1,
          threadId: 2,
          commentId: 3,
          content: 'hello',
        }),
      (err: unknown) =>
        err instanceof AzureDevOpsError && err.message.includes('HTTP 500'),
    );
  });
});
