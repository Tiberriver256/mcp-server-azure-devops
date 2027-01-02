import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import { ListPrsByCommitsOutputSchema } from './schemas.ts';
import { normalizePullRequestsByCommitsResult } from './pr-commits-core.ts';

void describe('pr-commits-core differential & AJV outputSchema tests', () => {
  void it('validates normalizePullRequestsByCommitsResult output against AJV compiled ListPrsByCommitsOutputSchema', () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(ListPrsByCommitsOutputSchema),
    );

    const sample = normalizePullRequestsByCommitsResult(
      {
        results: [
          {
            a1b2c3d4: [
              {
                pullRequestId: 101,
                title: 'Fix auth bug',
                status: 3,
                isDraft: false,
                repository: { id: 'repo-guid', name: 'service' },
                sourceRefName: 'refs/heads/fix/auth',
                targetRefName: 'refs/heads/main',
                createdBy: { id: 'u1', displayName: 'Alice' },
                creationDate: new Date('2026-04-01T10:00:00Z'),
                mergeStatus: 3,
                lastMergeCommit: { commitId: 'a1b2c3d4' },
              },
            ],
          },
        ],
      },
      {
        projectId: 'ProjectA',
        repositoryId: 'service',
        queryType: 'lastMergeCommit',
        commits: ['A1B2C3D4', 'deadbeef'],
      },
    );

    const validation = validator(sample);
    assert.strictEqual(
      validation.valid,
      true,
      validation.valid ? undefined : validation.errorMessage,
    );
  });

  void it('matches independent set-union oracle for deduplicated pull requests across commits', () => {
    const rawBucket = {
      '1111aaaa': [
        { pullRequestId: 5, status: 1 },
        { pullRequestId: 2, status: 3 },
      ],
      '2222bbbb': [
        { pullRequestId: 2, status: 3 },
        { pullRequestId: 9, status: 2 },
      ],
    };

    const actual = normalizePullRequestsByCommitsResult(
      { results: [rawBucket] },
      {
        projectId: 'P',
        repositoryId: 'R',
        queryType: 'commit',
        commits: ['1111aaaa', '2222bbbb', '3333cccc'],
      },
    );

    const oracleIds = [
      ...new Set(
        Object.values(rawBucket)
          .flat()
          .map((p) => p.pullRequestId),
      ),
    ].sort((a, b) => a - b);

    assert.deepStrictEqual(
      actual.pullRequests.map((p) => p.pullRequestId),
      oracleIds,
    );
    assert.strictEqual(actual.pullRequestCount, oracleIds.length);
  });

  void it('omits null PR title and skips null commit buckets while passing AJV validation', () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(ListPrsByCommitsOutputSchema),
    );

    const normalized = normalizePullRequestsByCommitsResult(
      {
        results: [
          {
            abcd: null,
            a1b2c3d4: [
              null,
              {
                pullRequestId: 77,
                title: null,
                status: 1,
                isDraft: false,
              },
            ],
          } as unknown as Record<string, never>,
        ],
      },
      {
        projectId: 'ProjectA',
        repositoryId: 'service',
        queryType: 'commit',
        commits: ['abcd', 'a1b2c3d4'],
      },
    );

    assert.deepStrictEqual(normalized.resultsByCommit['abcd'], []);
    assert.strictEqual(normalized.pullRequests.length, 1);
    const firstPr = normalized.pullRequests[0];
    assert.ok(firstPr);
    assert.strictEqual('title' in firstPr, false);
    const validation = validator(normalized);
    assert.strictEqual(
      validation.valid,
      true,
      validation.valid ? undefined : validation.errorMessage,
    );
  });
});
