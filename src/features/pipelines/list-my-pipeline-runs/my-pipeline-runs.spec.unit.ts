import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Build } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import {
  formatBuildResult,
  formatBuildStatus,
  normalizeMyPipelineRuns,
  normalizePipelineBranchFilter,
  resolveBuildResultCode,
  resolveBuildStatusCode,
  resolveRequestedForFilter,
  validateMyPipelineRunsQuery,
} from './my-pipeline-runs.ts';

void describe('my-pipeline-runs pure core unit tests', () => {
  void it('validates top and pipelineIds cleanly', () => {
    assert.deepStrictEqual(validateMyPipelineRunsQuery({}), { top: 25 });
    assert.deepStrictEqual(
      validateMyPipelineRunsQuery({ top: 100, pipelineIds: [5, 2, 5] }),
      { top: 100, pipelineIds: [5, 2] },
    );
    assert.throws(
      () => validateMyPipelineRunsQuery({ top: 0 }),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyPipelineRunsQuery({ top: 101 }),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyPipelineRunsQuery({ pipelineIds: [0] }),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyPipelineRunsQuery({ pipelineIds: [1.5] }),
      AzureDevOpsValidationError,
    );
  });

  void it('resolves requestedFor filter preferring uniqueName over id', () => {
    assert.strictEqual(
      resolveRequestedForFilter({
        id: 'guid-1',
        uniqueName: 'ada@contoso.com',
      }),
      'ada@contoso.com',
    );
    assert.strictEqual(
      resolveRequestedForFilter({ id: 'guid-1', uniqueName: '   ' }),
      'guid-1',
    );
    assert.throws(
      () => resolveRequestedForFilter({ id: '   ' }),
      AzureDevOpsValidationError,
    );
  });

  void it('normalizes branch names and maps build status/result codes and labels', () => {
    assert.strictEqual(normalizePipelineBranchFilter(undefined), undefined);
    assert.strictEqual(normalizePipelineBranchFilter('   '), undefined);
    assert.strictEqual(
      normalizePipelineBranchFilter('main'),
      'refs/heads/main',
    );
    assert.strictEqual(
      normalizePipelineBranchFilter('refs/tags/v1.0'),
      'refs/tags/v1.0',
    );

    assert.strictEqual(resolveBuildStatusCode(undefined), undefined);
    assert.strictEqual(resolveBuildStatusCode('inProgress'), 1);
    assert.strictEqual(resolveBuildStatusCode('completed'), 2);
    assert.strictEqual(resolveBuildStatusCode('canceling'), 4);
    assert.strictEqual(resolveBuildStatusCode('cancelling'), 4);
    assert.strictEqual(resolveBuildStatusCode('all'), 47);

    assert.strictEqual(resolveBuildResultCode(undefined), undefined);
    assert.strictEqual(resolveBuildResultCode('succeeded'), 2);
    assert.strictEqual(resolveBuildResultCode('failed'), 8);
    assert.strictEqual(resolveBuildResultCode('canceled'), 32);

    assert.strictEqual(formatBuildStatus(2), 'completed');
    assert.strictEqual(formatBuildStatus(999), 'unknown');
    assert.strictEqual(formatBuildStatus('Cancelling'), 'canceling');
    assert.strictEqual(formatBuildStatus('inProgress'), 'inProgress');
    assert.strictEqual(formatBuildStatus('   '), 'unknown');
    assert.strictEqual(formatBuildStatus(undefined), 'unknown');

    assert.strictEqual(formatBuildResult(2), 'succeeded');
    assert.strictEqual(formatBuildResult(999), undefined);
    assert.strictEqual(formatBuildResult('failed'), 'failed');
    assert.strictEqual(formatBuildResult(undefined), undefined);
  });

  void it('normalizes, sorts deterministically, and preserves continuationToken on Build records', () => {
    const builds: Build[] = [
      {},
      {
        id: 100,
        buildNumber: '20261210.1',
        definition: { id: 7, name: 'CI' },
        status: 2,
        result: 2,
        sourceBranch: 'refs/heads/main',
        sourceVersion: 'abc123',
        queueTime: new Date('2026-12-10T10:00:00Z'),
        startTime: new Date('2026-12-10T10:01:00Z'),
        finishTime: new Date('2026-12-10T10:05:00Z'),
        requestedFor: { displayName: 'Ada Lovelace', uniqueName: 'ada@x' },
        _links: { web: { href: 'https://dev.azure.com/org/Demo/_build/100' } },
      },
      {
        id: 101,
        status: 1,
        definition: { id: 1.5 },
        queueTime: new Date('invalid'),
        startTime: '2026-12-12T10:00:00Z' as unknown as Date,
        finishTime: '   ' as unknown as Date,
        requestedFor: { uniqueName: 'ada@x' },
        _links: { web: {} },
        url: 'https://dev.azure.com/org/Demo/_apis/build/Builds/101',
      },
      {
        id: 102,
        status: 32,
        queueTime: 'not-a-date' as unknown as Date,
      },
      {
        id: 103,
        status: 32,
      },
    ];

    const result = normalizeMyPipelineRuns(builds, {
      userId: 'user-1',
      userDisplayName: 'Ada Lovelace',
      projectId: 'Demo',
      continuationToken: 'next-page-token',
      top: 10,
    });

    assert.strictEqual(result.userId, 'user-1');
    assert.strictEqual(result.userDisplayName, 'Ada Lovelace');
    assert.strictEqual(result.projectId, 'Demo');
    assert.strictEqual(result.count, 4);
    assert.strictEqual(result.hasMore, true);
    assert.strictEqual(result.continuationToken, 'next-page-token');
    assert.deepStrictEqual(
      result.runs.map((r) => r.id),
      [101, 100, 103, 102],
    );
    assert.strictEqual(
      result.runs[0]?.url,
      'https://dev.azure.com/org/Demo/_apis/build/Builds/101',
    );
    assert.strictEqual(
      result.runs[1]?.url,
      'https://dev.azure.com/org/Demo/_build/100',
    );

    const sliced = normalizeMyPipelineRuns(builds, {
      userId: 'user-1',
      projectId: 'Demo',
      top: 2,
    });
    assert.strictEqual(sliced.count, 2);
    assert.strictEqual(sliced.hasMore, true);
    assert.strictEqual(sliced.continuationToken, undefined);
  });
});
