import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  DEFAULT_BUILD_CHANGES_TOP,
  MAX_BUILD_CHANGES_TOP,
  normalizeBuildChanges,
  validateBuildChangesInput,
} from './build-changes-core.ts';

void describe('build-changes-core unit tests', () => {
  void describe('validateBuildChangesInput', () => {
    void it('applies default top and trims continuationToken', () => {
      assert.deepStrictEqual(validateBuildChangesInput({ buildId: 42 }), {
        buildId: 42,
        top: DEFAULT_BUILD_CHANGES_TOP,
      });

      assert.deepStrictEqual(
        validateBuildChangesInput({
          buildId: 42,
          top: 10,
          continuationToken: '  tok-1  ',
          includeSourceChange: true,
        }),
        {
          buildId: 42,
          top: 10,
          continuationToken: 'tok-1',
          includeSourceChange: true,
        },
      );

      assert.deepStrictEqual(
        validateBuildChangesInput({
          buildId: 42,
          continuationToken: '   ',
        }),
        {
          buildId: 42,
          top: DEFAULT_BUILD_CHANGES_TOP,
        },
      );
    });

    void it('rejects invalid buildId or out-of-range top', () => {
      for (const badId of [0, -1, 1.5]) {
        assert.throws(
          () => validateBuildChangesInput({ buildId: badId }),
          AzureDevOpsValidationError,
        );
      }
      for (const badTop of [0, -5, MAX_BUILD_CHANGES_TOP + 1, 2.5]) {
        assert.throws(
          () => validateBuildChangesInput({ buildId: 1, top: badTop }),
          AzureDevOpsValidationError,
        );
      }
    });
  });

  void describe('normalizeBuildChanges', () => {
    void it('normalizes populated build changes and continuationToken', () => {
      const res = normalizeBuildChanges(
        [
          {
            id: 'abc123',
            type: 'TfsGit',
            message: 'Fix pipeline',
            messageTruncated: false,
            author: {
              id: 'u1',
              displayName: 'Jane',
              uniqueName: 'jane@corp.com',
            },
            timestamp: new Date('2026-04-01T10:00:00Z'),
            location: 'https://dev.azure.com/org/_apis/git/commits/abc123',
            displayUri:
              'https://dev.azure.com/org/proj/_git/repo/commit/abc123',
          },
          {
            author: {},
            timestamp: '2026-04-02T10:00:00Z' as unknown as Date,
          },
          {
            timestamp: new Date('invalid'),
          },
          {
            timestamp: '   ' as unknown as Date,
          },
        ],
        {
          projectId: 'MyProj',
          buildId: 100,
          continuationToken: ' next-page ',
        },
      );

      assert.strictEqual(res.projectId, 'MyProj');
      assert.strictEqual(res.buildId, 100);
      assert.strictEqual(res.count, 4);
      assert.strictEqual(res.continuationToken, 'next-page');
      assert.deepStrictEqual(res.changes[0], {
        id: 'abc123',
        type: 'TfsGit',
        message: 'Fix pipeline',
        messageTruncated: false,
        author: {
          id: 'u1',
          displayName: 'Jane',
          uniqueName: 'jane@corp.com',
        },
        timestamp: '2026-04-01T10:00:00.000Z',
        location: 'https://dev.azure.com/org/_apis/git/commits/abc123',
        displayUri: 'https://dev.azure.com/org/proj/_git/repo/commit/abc123',
      });
      assert.deepStrictEqual(res.changes[1], {
        timestamp: '2026-04-02T10:00:00Z',
      });
      assert.deepStrictEqual(res.changes[2], {});
      assert.deepStrictEqual(res.changes[3], {});
    });

    void it('handles null/undefined changes array and blank token', () => {
      const res = normalizeBuildChanges(undefined, {
        projectId: 'P',
        buildId: 1,
        continuationToken: '   ',
      });
      assert.deepStrictEqual(res, {
        projectId: 'P',
        buildId: 1,
        count: 0,
        changes: [],
      });
    });
  });
});
