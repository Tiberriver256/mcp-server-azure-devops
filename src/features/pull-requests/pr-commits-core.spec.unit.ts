import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  PR_COMMITS_MAX,
  PR_COMMIT_QUERY_TYPE_CODE,
  buildPullRequestQueryInput,
  normalizeCommitPullRequest,
  normalizeCommitShas,
  normalizePullRequestsByCommitsResult,
} from './pr-commits-core.ts';

void describe('pr-commits-core unit tests', () => {
  void describe('normalizeCommitShas', () => {
    void it('normalizes case, trims whitespace, and deduplicates preserving order', () => {
      assert.deepStrictEqual(
        normalizeCommitShas(['  ABCD1234 ', 'abcd1234', 'deadBEEF']),
        ['abcd1234', 'deadbeef'],
      );
    });

    void it('rejects empty commits array', () => {
      assert.throws(() => normalizeCommitShas([]), AzureDevOpsValidationError);
    });

    void it('rejects more than 100 commits', () => {
      const tooMany = Array.from({ length: PR_COMMITS_MAX + 1 }, (_, i) =>
        i.toString(16).padStart(8, '0'),
      );
      assert.throws(
        () => normalizeCommitShas(tooMany),
        AzureDevOpsValidationError,
      );
    });

    void it('rejects non-hex or wrong-length commit SHAs', () => {
      for (const bad of ['', 'abc', 'g123456', 'a'.repeat(41), '1234 5678']) {
        assert.throws(
          () => normalizeCommitShas([bad]),
          AzureDevOpsValidationError,
        );
      }
    });
  });

  void describe('buildPullRequestQueryInput', () => {
    void it('defaults to lastMergeCommit (code 1) and supports commit (code 2)', () => {
      const defaultQuery = buildPullRequestQueryInput(['ABCDEF']);
      assert.deepStrictEqual(defaultQuery, {
        queries: [
          {
            type: PR_COMMIT_QUERY_TYPE_CODE.lastMergeCommit,
            items: ['abcdef'],
          },
        ],
      });

      const commitQuery = buildPullRequestQueryInput(['1234abcd'], 'commit');
      assert.deepStrictEqual(commitQuery, {
        queries: [
          {
            type: PR_COMMIT_QUERY_TYPE_CODE.commit,
            items: ['1234abcd'],
          },
        ],
      });
    });
  });

  void describe('normalizeCommitPullRequest', () => {
    void it('returns null when pullRequestId is missing or non-positive', () => {
      assert.strictEqual(normalizeCommitPullRequest({}), null);
      assert.strictEqual(
        normalizeCommitPullRequest({ pullRequestId: 0 }),
        null,
      );
      assert.strictEqual(
        normalizeCommitPullRequest({ pullRequestId: 1.5 }),
        null,
      );
    });

    void it('normalizes numeric and string status, mergeStatus, dates, and identity', () => {
      const summary = normalizeCommitPullRequest({
        pullRequestId: 42,
        title: 'Add feature',
        status: 3,
        isDraft: true,
        repository: { id: 'repo-1', name: 'my-repo' },
        sourceRefName: 'refs/heads/feat',
        targetRefName: 'refs/heads/main',
        createdBy: {
          id: 'u-1',
          displayName: 'Jane Doe',
          uniqueName: 'jane@example.com',
        },
        creationDate: new Date('2026-01-02T03:04:05.000Z'),
        closedDate: '2026-01-03T04:05:06.000Z' as unknown as Date,
        mergeStatus: 3,
        lastMergeCommit: { commitId: 'abcdef12' },
        url: 'https://dev.azure.com/org/proj/_apis/git/repositories/repo-1/pullRequests/42',
      });

      assert.deepStrictEqual(summary, {
        pullRequestId: 42,
        title: 'Add feature',
        status: 'completed',
        isDraft: true,
        repositoryId: 'repo-1',
        repositoryName: 'my-repo',
        sourceRefName: 'refs/heads/feat',
        targetRefName: 'refs/heads/main',
        createdBy: {
          id: 'u-1',
          displayName: 'Jane Doe',
          uniqueName: 'jane@example.com',
        },
        creationDate: '2026-01-02T03:04:05.000Z',
        closedDate: '2026-01-03T04:05:06.000Z',
        mergeStatus: 'succeeded',
        lastMergeCommitId: 'abcdef12',
        url: 'https://dev.azure.com/org/proj/_apis/git/repositories/repo-1/pullRequests/42',
      });
    });

    void it('handles unknown status codes, string status/mergeStatus, invalid/empty dates, and empty identity', () => {
      const summary = normalizeCommitPullRequest({
        pullRequestId: 7,
        status: 99 as unknown as number,
        mergeStatus: 'succeeded' as unknown as number,
        createdBy: {},
        creationDate: new Date('invalid'),
        closedDate: '   ' as unknown as Date,
      });
      assert.deepStrictEqual(summary, {
        pullRequestId: 7,
        status: 'unknown',
        isDraft: false,
        mergeStatus: 'succeeded',
      });

      const strStatus = normalizeCommitPullRequest({
        pullRequestId: 8,
        status: ' Active ' as unknown as number,
        mergeStatus: '   ' as unknown as number,
      });
      assert.deepStrictEqual(strStatus, {
        pullRequestId: 8,
        status: 'active',
        isDraft: false,
      });

      const blankStatus = normalizeCommitPullRequest({
        pullRequestId: 9,
        status: '   ' as unknown as number,
      });
      assert.strictEqual(blankStatus?.status, 'unknown');

      const undefStatus = normalizeCommitPullRequest({
        pullRequestId: 10,
      });
      assert.strictEqual(undefStatus?.status, 'unknown');

      const nullDates = normalizeCommitPullRequest({
        pullRequestId: 11,
        creationDate: null as unknown as Date,
        closedDate: null as unknown as Date,
      });
      assert.deepStrictEqual(nullDates, {
        pullRequestId: 11,
        status: 'unknown',
        isDraft: false,
      });
    });
  });

  void describe('normalizePullRequestsByCommitsResult', () => {
    void it('maps commits case-insensitively, deduplicates PRs, skips invalid PRs, and sorts deterministically', () => {
      const result = normalizePullRequestsByCommitsResult(
        {
          results: [
            {
              AAAA1111: [
                { pullRequestId: 20, title: 'PR 20', status: 3 },
                { pullRequestId: 10, title: 'PR 10', status: 1 },
                { pullRequestId: 10, title: 'PR 10 dup', status: 1 },
                { title: 'Invalid no id' },
              ],
              aaaa1111: [{ pullRequestId: 15, title: 'PR 15', status: 2 }],
              bbbb2222: [{ pullRequestId: 10, title: 'PR 10', status: 1 }],
            },
          ],
        },
        {
          projectId: 'MyProj',
          repositoryId: 'MyRepo',
          queryType: 'commit',
          commits: ['AAAA1111', 'BBBB2222', 'cccc3333'],
        },
      );

      assert.strictEqual(result.projectId, 'MyProj');
      assert.strictEqual(result.repositoryId, 'MyRepo');
      assert.strictEqual(result.queryType, 'commit');
      assert.strictEqual(result.commitCount, 3);
      assert.strictEqual(result.pullRequestCount, 3);
      assert.deepStrictEqual(
        result.resultsByCommit['aaaa1111']?.map((p) => p.pullRequestId),
        [10, 15, 20],
      );
      assert.deepStrictEqual(
        result.resultsByCommit['bbbb2222']?.map((p) => p.pullRequestId),
        [10],
      );
      assert.deepStrictEqual(result.resultsByCommit['cccc3333'], []);
      assert.deepStrictEqual(
        result.pullRequests.map((p) => p.pullRequestId),
        [10, 15, 20],
      );
    });

    void it('handles null/empty query response gracefully', () => {
      const result = normalizePullRequestsByCommitsResult(null, {
        projectId: 'P',
        repositoryId: 'R',
        queryType: 'lastMergeCommit',
        commits: ['deadbeef'],
      });
      assert.strictEqual(result.commitCount, 1);
      assert.strictEqual(result.pullRequestCount, 0);
      assert.deepStrictEqual(result.resultsByCommit, { deadbeef: [] });
      assert.deepStrictEqual(result.pullRequests, []);
    });
  });
});
