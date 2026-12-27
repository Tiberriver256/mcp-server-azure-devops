import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/index.ts';
import { resolvePullRequestRepository } from './resolve-pull-request-repository.ts';

function createMockGitApi(overrides?: {
  getPullRequest?: () => Promise<GitPullRequest | null | undefined>;
  getPullRequestById?: () => Promise<GitPullRequest | null | undefined>;
}) {
  const getPullRequest = mock.fn(
    overrides?.getPullRequest ?? (async () => undefined),
  );
  const getPullRequestById = mock.fn(
    overrides?.getPullRequestById ?? (async () => undefined),
  );

  return {
    getPullRequest,
    getPullRequestById,
    api: {
      getPullRequest,
      getPullRequestById,
    } as unknown as IGitApi,
  };
}

void describe('resolvePullRequestRepository', () => {
  void it('returns explicit repositoryId without fetching when alwaysFetch is false', async () => {
    const { api, getPullRequest, getPullRequestById } = createMockGitApi();

    const result = await resolvePullRequestRepository(api, {
      pullRequestId: 42,
      repositoryId: 'explicit-repo',
      projectId: 'explicit-project',
    });

    assert.deepStrictEqual(result, {
      repositoryId: 'explicit-repo',
      projectId: 'explicit-project',
      pullRequest: undefined,
    });
    assert.strictEqual(getPullRequest.mock.callCount(), 0);
    assert.strictEqual(getPullRequestById.mock.callCount(), 0);
  });

  void it('derives repositoryId, fallback projectId, and pullRequest via getPullRequestById when repositoryId is omitted', async () => {
    const pr: GitPullRequest = {
      pullRequestId: 42,
      repository: {
        id: 'derived-repo',
        project: { id: 'derived-project' },
      },
      lastMergeSourceCommit: { commitId: 'abc123' },
    };
    const { api, getPullRequest, getPullRequestById } = createMockGitApi({
      getPullRequestById: async () => pr,
    });

    const result = await resolvePullRequestRepository(api, {
      pullRequestId: 42,
    });

    assert.strictEqual(result.repositoryId, 'derived-repo');
    assert.strictEqual(result.projectId, 'derived-project');
    assert.strictEqual(result.pullRequest, pr);
    assert.strictEqual(getPullRequest.mock.callCount(), 0);
    assert.strictEqual(getPullRequestById.mock.callCount(), 1);
    assert.deepStrictEqual(getPullRequestById.mock.calls[0]?.arguments, [
      42,
      undefined,
    ]);
  });

  void it('preserves caller projectId instead of overriding with PR repository project', async () => {
    const pr: GitPullRequest = {
      pullRequestId: 42,
      repository: {
        id: 'derived-repo',
        project: { id: 'pr-project' },
      },
    };
    const { api, getPullRequestById } = createMockGitApi({
      getPullRequestById: async () => pr,
    });

    const result = await resolvePullRequestRepository(api, {
      pullRequestId: 42,
      projectId: 'caller-project',
    });

    assert.strictEqual(result.repositoryId, 'derived-repo');
    assert.strictEqual(result.projectId, 'caller-project');
    assert.strictEqual(result.pullRequest, pr);
    assert.deepStrictEqual(getPullRequestById.mock.calls[0]?.arguments, [
      42,
      'caller-project',
    ]);
  });

  void it('trims repositoryId when trimRepositoryId is enabled', async () => {
    const { api, getPullRequestById } = createMockGitApi();

    const trimmedResult = await resolvePullRequestRepository(api, {
      pullRequestId: 10,
      repositoryId: '  trimmed-repo  ',
      projectId: 'proj',
      trimRepositoryId: true,
    });

    assert.deepStrictEqual(trimmedResult, {
      repositoryId: 'trimmed-repo',
      projectId: 'proj',
      pullRequest: undefined,
    });
    assert.strictEqual(getPullRequestById.mock.callCount(), 0);
  });

  void it('fetches pull request when trimRepositoryId reduces whitespace-only repositoryId to empty', async () => {
    const pr: GitPullRequest = {
      pullRequestId: 11,
      repository: { id: 'derived-after-trim' },
    };
    const { api, getPullRequestById } = createMockGitApi({
      getPullRequestById: async () => pr,
    });

    const result = await resolvePullRequestRepository(api, {
      pullRequestId: 11,
      repositoryId: '   ',
      projectId: 'proj',
      trimRepositoryId: true,
    });

    assert.strictEqual(result.repositoryId, 'derived-after-trim');
    assert.strictEqual(result.projectId, 'proj');
    assert.strictEqual(result.pullRequest, pr);
    assert.strictEqual(getPullRequestById.mock.callCount(), 1);
  });

  void it('does not trim repositoryId when trimRepositoryId is disabled', async () => {
    const { api, getPullRequestById } = createMockGitApi();

    const result = await resolvePullRequestRepository(api, {
      pullRequestId: 12,
      repositoryId: '   ',
    });

    assert.strictEqual(result.repositoryId, '   ');
    assert.strictEqual(getPullRequestById.mock.callCount(), 0);
  });

  void it('calls getPullRequest when alwaysFetch is true and repositoryId is provided', async () => {
    const pr: GitPullRequest = {
      pullRequestId: 77,
      repository: {
        id: 'pr-repo',
        project: { id: 'pr-project' },
      },
    };
    const { api, getPullRequest, getPullRequestById } = createMockGitApi({
      getPullRequest: async () => pr,
    });

    const result = await resolvePullRequestRepository(api, {
      pullRequestId: 77,
      repositoryId: 'explicit-repo',
      alwaysFetch: true,
      throwIfNotFound: true,
    });

    assert.strictEqual(result.repositoryId, 'explicit-repo');
    assert.strictEqual(result.projectId, 'pr-project');
    assert.strictEqual(result.pullRequest, pr);
    assert.strictEqual(getPullRequest.mock.callCount(), 1);
    assert.deepStrictEqual(getPullRequest.mock.calls[0]?.arguments, [
      'explicit-repo',
      77,
      undefined,
    ]);
    assert.strictEqual(getPullRequestById.mock.callCount(), 0);
  });

  void it('calls getPullRequestById when alwaysFetch is true and repositoryId is omitted', async () => {
    const pr: GitPullRequest = {
      pullRequestId: 78,
      repository: {
        id: 'derived-repo',
        project: { id: 'derived-project' },
      },
    };
    const { api, getPullRequest, getPullRequestById } = createMockGitApi({
      getPullRequestById: async () => pr,
    });

    const result = await resolvePullRequestRepository(api, {
      pullRequestId: 78,
      alwaysFetch: true,
      throwIfNotFound: true,
    });

    assert.strictEqual(result.repositoryId, 'derived-repo');
    assert.strictEqual(result.projectId, 'derived-project');
    assert.strictEqual(result.pullRequest, pr);
    assert.strictEqual(getPullRequest.mock.callCount(), 0);
    assert.strictEqual(getPullRequestById.mock.callCount(), 1);
  });

  void it('throws AzureDevOpsResourceNotFoundError when throwIfNotFound is true and PR is missing', async () => {
    const { api } = createMockGitApi({
      getPullRequestById: async () => null,
    });
    const validatePullRequest = mock.fn();

    await assert.rejects(
      () =>
        resolvePullRequestRepository(api, {
          pullRequestId: 404,
          throwIfNotFound: true,
          validatePullRequest,
        }),
      (error: unknown) => {
        assert.strictEqual(
          Object.getPrototypeOf(error),
          AzureDevOpsResourceNotFoundError.prototype,
        );
        assert.strictEqual(
          (error as Error).message,
          'Pull request 404 not found',
        );
        return true;
      },
    );
    assert.strictEqual(validatePullRequest.mock.callCount(), 0);
  });

  void it('falls through to missing-repository error when throwIfNotFound is false and PR is missing', async () => {
    const { api } = createMockGitApi({
      getPullRequestById: async () => null,
    });

    await assert.rejects(
      () =>
        resolvePullRequestRepository(api, {
          pullRequestId: 405,
          createMissingRepositoryError: () =>
            new Error(
              'repositoryId is required (or must be derivable from pullRequestId)',
            ),
        }),
      (error: unknown) => {
        assert.strictEqual(Object.getPrototypeOf(error), Error.prototype);
        assert.strictEqual(
          (error as Error).message,
          'repositoryId is required (or must be derivable from pullRequestId)',
        );
        return true;
      },
    );
  });

  void it('runs validatePullRequest after not-found check and before missing-repository check', async () => {
    const pr: GitPullRequest = {
      pullRequestId: 99,
      repository: undefined,
    };
    const { api } = createMockGitApi({
      getPullRequestById: async () => pr,
    });

    const events: string[] = [];

    await assert.rejects(
      () =>
        resolvePullRequestRepository(api, {
          pullRequestId: 99,
          throwIfNotFound: true,
          validatePullRequest: (fetchedPr) => {
            events.push('validatePullRequest');
            assert.strictEqual(fetchedPr, pr);
            throw new AzureDevOpsValidationError('Pull request is not active');
          },
          createMissingRepositoryError: () => {
            events.push('createMissingRepositoryError');
            return new AzureDevOpsValidationError('missing repo');
          },
        }),
      (error: unknown) => {
        assert.strictEqual(
          Object.getPrototypeOf(error),
          AzureDevOpsValidationError.prototype,
        );
        assert.strictEqual(
          (error as Error).message,
          'Pull request is not active',
        );
        return true;
      },
    );

    assert.deepStrictEqual(events, ['validatePullRequest']);
  });

  void it('throws default AzureDevOpsValidationError when PR lacks repository.id', async () => {
    const { api } = createMockGitApi({
      getPullRequestById: async () => ({ pullRequestId: 55 }),
    });

    await assert.rejects(
      () =>
        resolvePullRequestRepository(api, {
          pullRequestId: 55,
          throwIfNotFound: true,
        }),
      (error: unknown) => {
        assert.strictEqual(
          Object.getPrototypeOf(error),
          AzureDevOpsValidationError.prototype,
        );
        assert.strictEqual(
          (error as Error).message,
          'Unable to determine repositoryId for pull request 55',
        );
        return true;
      },
    );
  });

  void it('supports custom AzureDevOpsValidationError factory when PR lacks repository.id', async () => {
    const { api } = createMockGitApi({
      getPullRequestById: async () => ({ pullRequestId: 56 }),
    });

    await assert.rejects(
      () =>
        resolvePullRequestRepository(api, {
          pullRequestId: 56,
          createMissingRepositoryError: () =>
            new AzureDevOpsValidationError(
              'repositoryId is required (or must be derivable from pullRequestId)',
            ),
        }),
      (error: unknown) => {
        assert.strictEqual(
          Object.getPrototypeOf(error),
          AzureDevOpsValidationError.prototype,
        );
        assert.strictEqual(
          (error as Error).message,
          'repositoryId is required (or must be derivable from pullRequestId)',
        );
        return true;
      },
    );
  });
});
