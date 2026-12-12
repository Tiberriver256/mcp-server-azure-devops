import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import {
  aggregateMyBranches,
  normalizeMyBranchPrefixFilter,
  selectRepositoriesForBranchScan,
  validateMyBranchesLimits,
} from './my-branches.ts';

void describe('my-branches pure core unit tests', () => {
  void it('validates top and maxRepositories bounds', () => {
    assert.deepStrictEqual(validateMyBranchesLimits(), {
      top: 50,
      maxRepositories: 20,
    });
    assert.deepStrictEqual(validateMyBranchesLimits(200, 50), {
      top: 200,
      maxRepositories: 50,
    });
    assert.throws(
      () => validateMyBranchesLimits(0, 10),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyBranchesLimits(201, 10),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyBranchesLimits(10, 0),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyBranchesLimits(10, 51),
      AzureDevOpsValidationError,
    );
  });

  void it('normalizes optional prefix filters by stripping refs/ and heads/ prefixes', () => {
    assert.strictEqual(normalizeMyBranchPrefixFilter(undefined), undefined);
    assert.strictEqual(normalizeMyBranchPrefixFilter('   '), undefined);
    assert.strictEqual(normalizeMyBranchPrefixFilter('refs/heads/'), undefined);
    assert.strictEqual(normalizeMyBranchPrefixFilter('heads/'), undefined);
    assert.strictEqual(
      normalizeMyBranchPrefixFilter('refs/heads/feat/'),
      'feat/',
    );
    assert.strictEqual(
      normalizeMyBranchPrefixFilter('heads/bugfix/'),
      'bugfix/',
    );
    assert.strictEqual(
      normalizeMyBranchPrefixFilter('feat/daily'),
      'feat/daily',
    );
  });

  void it('selects eligible repositories deterministically up to maxRepositories', () => {
    const plan = selectRepositoriesForBranchScan(
      [
        { id: 'r-disabled', name: 'aaa', isDisabled: true },
        { id: '', name: 'missing-id' },
        { id: 'r-missing-name' },
        { id: 'r-2', name: 'beta' },
        { id: 'r-1b', name: 'Alpha' },
        { id: 'r-1a', name: 'alpha' },
        { id: 'r-1c', name: 'alpha' },
        { id: 'r-3', name: 'gamma' },
      ],
      3,
    );

    assert.strictEqual(plan.scannedRepositories, 3);
    assert.strictEqual(plan.truncatedRepositories, 2);
    assert.deepStrictEqual(plan.selected, [
      { id: 'r-1b', name: 'Alpha' },
      { id: 'r-1a', name: 'alpha' },
      { id: 'r-1c', name: 'alpha' },
    ]);
  });

  void it('filters, sorts deterministically, and aggregates multi-repo branch batches', () => {
    const result = aggregateMyBranches({
      projectId: 'Demo',
      repositoryId: 'repo-b',
      filter: 'refs/heads/feat/',
      filterContains: 'auth',
      top: 2,
      scannedRepositories: 2,
      truncatedRepositories: 1,
      batches: [
        {
          repositoryId: 'repo-b',
          repositoryName: 'zebra',
          continuationToken: 'tok-1',
          branches: [
            {
              name: 'feat/auth-v2',
              refName: 'refs/heads/feat/auth-v2',
              isLocked: false,
            },
            {
              name: 'feat/other',
              refName: 'refs/heads/feat/other',
              isLocked: false,
            },
            {
              name: 'fix/auth',
              refName: 'refs/heads/fix/auth',
              isLocked: false,
            },
          ],
        },
        {
          repositoryId: 'repo-a',
          repositoryName: 'alpha',
          branches: [
            {
              name: 'feat/auth-z',
              refName: 'refs/heads/feat/auth-z',
              isLocked: false,
            },
            {
              name: 'feat/auth-a',
              refName: 'refs/heads/feat/auth-a',
              isLocked: true,
            },
            {
              name: 'feat/auth-a',
              refName: 'refs/heads/feat/auth-a',
              isLocked: false,
            },
          ],
        },
      ],
    });

    assert.strictEqual(result.projectId, 'Demo');
    assert.strictEqual(result.repositoryId, 'repo-b');
    assert.strictEqual(result.count, 2);
    assert.strictEqual(result.totalCount, 4);
    assert.strictEqual(result.hasMore, true);
    assert.strictEqual(result.scannedRepositories, 2);
    assert.strictEqual(result.truncatedRepositories, 1);
    assert.deepStrictEqual(
      result.branches.map((b) => `${b.repositoryName}:${b.name}`),
      ['alpha:feat/auth-a', 'alpha:feat/auth-a'],
    );

    const noMore = aggregateMyBranches({
      projectId: 'Demo',
      batches: [
        {
          repositoryId: 'repo-a',
          repositoryName: 'alpha',
          branches: [
            {
              name: 'main',
              refName: 'refs/heads/main',
              isLocked: false,
            },
          ],
        },
      ],
      scannedRepositories: 1,
      truncatedRepositories: 0,
    });
    assert.strictEqual(noMore.hasMore, false);
    assert.strictEqual(noMore.repositoryId, undefined);

    const truncatedOnly = aggregateMyBranches({
      projectId: 'Demo',
      batches: [
        {
          repositoryId: 'repo-a',
          repositoryName: 'alpha',
          branches: [
            {
              name: 'main',
              refName: 'refs/heads/main',
              isLocked: false,
            },
          ],
        },
      ],
      scannedRepositories: 1,
      truncatedRepositories: 1,
    });
    assert.strictEqual(truncatedOnly.hasMore, true);

    const continuationOnly = aggregateMyBranches({
      projectId: 'Demo',
      batches: [
        {
          repositoryId: 'repo-a',
          repositoryName: 'alpha',
          continuationToken: 'next-page',
          branches: [
            {
              name: 'main',
              refName: 'refs/heads/main',
              isLocked: false,
            },
          ],
        },
      ],
      scannedRepositories: 1,
      truncatedRepositories: 0,
    });
    assert.strictEqual(continuationOnly.hasMore, true);
  });
});
