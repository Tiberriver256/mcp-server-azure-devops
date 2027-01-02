import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import * as fc from 'fast-check';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { WebApi } from 'azure-devops-node-api';
import type { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { pullRequestsFeature } from '../index.ts';
import { mergeMyPullRequests } from './my-pull-requests.ts';

function oracleMergeIds(
  authored: readonly GitPullRequest[],
  reviewing: readonly GitPullRequest[],
  skip: number,
  top: number,
): number[] {
  const map = new Map<number, number>();
  for (const pr of [...authored, ...reviewing]) {
    if (typeof pr.pullRequestId === 'number') {
      const ms =
        typeof pr.creationDate?.getTime === 'function'
          ? pr.creationDate.getTime()
          : Number.NEGATIVE_INFINITY;
      if (!map.has(pr.pullRequestId)) {
        map.set(
          pr.pullRequestId,
          Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY,
        );
      }
    }
  }
  return [...map.entries()]
    .sort((a, b) => (a[1] !== b[1] ? b[1] - a[1] : b[0] - a[0]))
    .slice(skip, skip + top)
    .map(([id]) => id);
}

void describe('my-pull-requests differential tests and AJV outputSchema validation', () => {
  void it('matches independent merge/sort/slice oracle across randomized PR sets', async () => {
    const prArb: fc.Arbitrary<GitPullRequest> = fc.record({
      pullRequestId: fc.integer({ min: 1, max: 100 }),
      creationDate: fc
        .integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })
        .map((ms) => new Date(ms)),
    });

    await fc.assert(
      fc.property(
        fc.uniqueArray(prArb, {
          selector: (p) => p.pullRequestId ?? 0,
          maxLength: 12,
        }),
        fc.uniqueArray(prArb, {
          selector: (p) => p.pullRequestId ?? 0,
          maxLength: 12,
        }),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 1, max: 10 }),
        (authored, reviewing, skip, top) => {
          const actual = mergeMyPullRequests({
            currentUserId: 'user-1',
            projectId: 'Demo',
            role: 'all',
            status: 'active',
            authored,
            reviewing,
            skip,
            top,
          });
          assert.deepStrictEqual(
            actual.pullRequests.map((p) => p.pullRequestId),
            oracleMergeIds(authored, reviewing, skip, top),
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('validates list_my_pull_requests structuredContent against emitted JSON outputSchema via AJV', async () => {
    const tool = pullRequestsFeature.tools.find(
      (t) => t.name === 'list_my_pull_requests',
    );
    assert.ok(tool !== undefined);
    const def = tool.toDefinition();
    assert.ok(def.outputSchema !== undefined);
    assert.strictEqual(def.annotations.readOnlyHint, true);
    assert.strictEqual(def.annotations.idempotentHint, true);
    assert.strictEqual(def.annotations.openWorldHint, false);

    const ajv = new AjvJsonSchemaValidator();
    const validate = ajv.getValidator(def.outputSchema);

    const userId = '22222222-2222-4222-8222-222222222222';
    const samplePr: GitPullRequest = {
      pullRequestId: 77,
      title: 'Add daily driver tools',
      status: 1,
      isDraft: false,
      repository: { id: 'repo-1', name: 'mcp-server' },
      sourceRefName: 'refs/heads/feat/daily',
      targetRefName: 'refs/heads/main',
      createdBy: { id: userId, displayName: 'Ada' },
      reviewers: [{ id: userId, vote: 10 }],
      creationDate: new Date('2026-12-12T09:00:00.000Z'),
    };

    const mockWebApi = {
      connect: mock.fn(() =>
        Promise.resolve({
          authenticatedUser: {
            id: userId,
            providerDisplayName: 'Ada',
          },
        }),
      ),
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getPullRequestsByProject: mock.fn(() => Promise.resolve([samplePr])),
          getPullRequests: mock.fn(() => Promise.resolve([samplePr])),
        }),
      ),
    } as unknown as WebApi;

    const ctx = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        defaultProject: 'Demo',
      },
      { webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)) },
    );

    const result = await tool.execute(ctx, { role: 'all', status: 'active' });
    assert.ok(result.structuredContent !== undefined);
    const checked = validate(result.structuredContent);
    assert.strictEqual(
      checked.valid,
      true,
      `AJV failed: ${checked.errorMessage ?? ''}`,
    );
  });
});
