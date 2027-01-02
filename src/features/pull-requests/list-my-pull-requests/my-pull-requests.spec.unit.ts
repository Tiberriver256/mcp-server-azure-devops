import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import {
  formatPullRequestStatus,
  formatPullRequestVoteLabel,
  mergeMyPullRequests,
  resolvePullRequestStatusCode,
  validateMyPullRequestsPagination,
} from './my-pull-requests.ts';

void describe('my-pull-requests pure core unit tests', () => {
  void it('validates pagination boundaries', () => {
    assert.deepStrictEqual(validateMyPullRequestsPagination(), {
      top: 25,
      skip: 0,
    });
    assert.deepStrictEqual(validateMyPullRequestsPagination(100, 5), {
      top: 100,
      skip: 5,
    });
    assert.throws(
      () => validateMyPullRequestsPagination(0, 0),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyPullRequestsPagination(101, 0),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyPullRequestsPagination(10, -1),
      AzureDevOpsValidationError,
    );
  });

  void it('maps status codes, status labels, and vote labels accurately', () => {
    assert.strictEqual(resolvePullRequestStatusCode(), 1);
    assert.strictEqual(resolvePullRequestStatusCode('active'), 1);
    assert.strictEqual(resolvePullRequestStatusCode('abandoned'), 2);
    assert.strictEqual(resolvePullRequestStatusCode('completed'), 3);
    assert.strictEqual(resolvePullRequestStatusCode('all'), 4);

    assert.strictEqual(formatPullRequestStatus(1), 'active');
    assert.strictEqual(formatPullRequestStatus(2), 'abandoned');
    assert.strictEqual(formatPullRequestStatus(3), 'completed');
    assert.strictEqual(formatPullRequestStatus(4), 'all');
    assert.strictEqual(formatPullRequestStatus(99), 'unknown');
    assert.strictEqual(formatPullRequestStatus(' Active '), 'active');
    assert.strictEqual(formatPullRequestStatus('   '), 'unknown');
    assert.strictEqual(formatPullRequestStatus(undefined), 'unknown');

    assert.strictEqual(formatPullRequestVoteLabel(10), 'approved');
    assert.strictEqual(
      formatPullRequestVoteLabel(5),
      'approvedWithSuggestions',
    );
    assert.strictEqual(formatPullRequestVoteLabel(0), 'noVote');
    assert.strictEqual(formatPullRequestVoteLabel(-5), 'waitingForAuthor');
    assert.strictEqual(formatPullRequestVoteLabel(-10), 'rejected');
    assert.strictEqual(formatPullRequestVoteLabel(3), undefined);
    assert.strictEqual(formatPullRequestVoteLabel(undefined), undefined);
  });

  void it('deduplicates PRs across author and reviewer lists, tags myRole and myVote, and sorts deterministically', () => {
    assert.throws(
      () =>
        mergeMyPullRequests({
          currentUserId: '   ',
          projectId: 'Demo',
          role: 'all',
          status: 'active',
        }),
      AzureDevOpsValidationError,
    );

    const userId = '11111111-1111-4111-8111-111111111111';
    const authored: GitPullRequest[] = [
      {},
      {
        pullRequestId: 10,
        title: 'Both author and reviewer',
        status: 1,
        isDraft: false,
        repository: { id: 'repo-1', name: 'web-app' },
        sourceRefName: 'refs/heads/feat/a',
        targetRefName: 'refs/heads/main',
        createdBy: {
          id: userId,
          displayName: 'Ada Lovelace',
          uniqueName: 'ada@example.com',
        },
        reviewers: [{ id: userId.toUpperCase(), vote: 10 }],
        creationDate: new Date('2026-12-10T10:00:00Z'),
        mergeStatus: 3,
        url: 'https://dev.azure.com/org/Demo/_apis/git/pullRequests/10',
      },
      {
        pullRequestId: 11,
        title: 'Author only',
        status: 3,
        isDraft: true,
        createdBy: {},
        reviewers: [{ id: 'other-user', vote: 0 }],
        creationDate: new Date('invalid'),
        closedDate: '2026-12-11T12:00:00Z' as unknown as Date,
        mergeStatus: 'succeeded' as unknown as number,
      },
    ];
    const authoredSecond = authored[1];
    assert.ok(authoredSecond);
    const reviewing: GitPullRequest[] = [
      { pullRequestId: 1.5 },
      authoredSecond,
      {
        pullRequestId: 12,
        title: 'Reviewer only',
        status: 1,
        createdBy: { uniqueName: 'author@example.com' },
        reviewers: [{ id: userId, vote: -5 }],
        creationDate: '2026-12-12T08:00:00Z' as unknown as Date,
      },
      {
        pullRequestId: 13,
        title: 'Reviewer without date',
        status: 1,
        reviewers: [{ id: userId, vote: Number.NaN }],
        creationDate: '   ' as unknown as Date,
      },
      {
        pullRequestId: 14,
        title: 'Reviewer invalid date',
        status: 1,
        creationDate: 'not-a-date' as unknown as Date,
      },
    ];

    const merged = mergeMyPullRequests({
      currentUserId: userId,
      userDisplayName: 'Ada Lovelace',
      projectId: 'Demo',
      repositoryId: 'web-app',
      role: 'all',
      status: 'active',
      authored,
      reviewing,
      top: 10,
      skip: 0,
      fetchedLimitPerQuery: 20,
    });

    assert.strictEqual(merged.userId, userId);
    assert.strictEqual(merged.userDisplayName, 'Ada Lovelace');
    assert.strictEqual(merged.repositoryId, 'web-app');
    assert.strictEqual(merged.count, 5);
    assert.strictEqual(merged.hasMore, false);
    assert.deepStrictEqual(
      merged.pullRequests.map((pr) => [pr.pullRequestId, pr.myRole, pr.myVote]),
      [
        [12, 'reviewer', -5],
        [10, 'both', 10],
        [14, 'reviewer', undefined],
        [13, 'reviewer', undefined],
        [11, 'author', undefined],
      ],
    );
    assert.strictEqual(merged.pullRequests[0]?.myVoteLabel, 'waitingForAuthor');
    assert.strictEqual(merged.pullRequests[1]?.myVoteLabel, 'approved');
    assert.strictEqual(merged.pullRequests[1]?.mergeStatus, 'succeeded');
    assert.strictEqual(merged.pullRequests[4]?.createdBy, undefined);

    const authorOnly = mergeMyPullRequests({
      currentUserId: userId,
      projectId: 'Demo',
      role: 'author',
      status: 'active',
      authored: [authoredSecond],
      top: 1,
      skip: 0,
      fetchedLimitPerQuery: 1,
    });
    assert.strictEqual(authorOnly.hasMore, true);
    assert.strictEqual(authorOnly.count, 1);

    const reviewingThird = reviewing[2];
    assert.ok(reviewingThird);
    const reviewerOnly = mergeMyPullRequests({
      currentUserId: userId,
      projectId: 'Demo',
      role: 'reviewer',
      status: 'active',
      reviewing: [reviewingThird],
      top: 5,
      skip: 0,
    });
    assert.strictEqual(reviewerOnly.hasMore, false);
    assert.strictEqual(reviewerOnly.count, 1);
  });
});
