import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import * as fc from 'fast-check';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { repositoriesFeature } from '../index.ts';
import { aggregateMyBranches } from './my-branches.ts';
import type { RepositoryBranchBatch } from './my-branches.ts';

function oracleFilterAndSlice(
  batches: readonly RepositoryBranchBatch[],
  prefix: string | undefined,
  contains: string | undefined,
  top: number,
): string[] {
  const normPrefix = prefix
    ?.trim()
    .replace(/^refs\//i, '')
    .replace(/^heads\//i, '')
    .toLowerCase();
  const normContains = contains?.trim().toLowerCase();

  const flat: Array<{ repo: string; name: string }> = [];
  for (const batch of batches) {
    for (const b of batch.branches) {
      const lower = b.name.toLowerCase();
      if (normPrefix && !lower.startsWith(normPrefix)) {
        continue;
      }
      if (normContains && !lower.includes(normContains)) {
        continue;
      }
      flat.push({ repo: batch.repositoryName, name: b.name });
    }
  }
  const cmp = (a: string, b: string) => {
    const al = a.toLowerCase();
    const bl = b.toLowerCase();
    if (al !== bl) {
      return al < bl ? -1 : 1;
    }
    if (a !== b) {
      return a < b ? -1 : 1;
    }
    return 0;
  };
  flat.sort((a, b) => cmp(a.repo, b.repo) || cmp(a.name, b.name));
  return flat.slice(0, top).map((x) => `${x.repo}:${x.name}`);
}

void describe('my-branches differential tests and AJV outputSchema validation', () => {
  void it('matches independent filter/sort/slice oracle across randomized branch sets', async () => {
    const batchArb: fc.Arbitrary<RepositoryBranchBatch> = fc.record({
      repositoryId: fc.constantFrom('r1', 'r2', 'r3'),
      repositoryName: fc.constantFrom('alpha', 'Beta', 'gamma'),
      branches: fc.array(
        fc.record({
          name: fc.constantFrom(
            'feat/login',
            'feat/signup',
            'fix/login',
            'main',
          ),
          refName: fc.constant('refs/heads/main'),
          isLocked: fc.boolean(),
        }),
        { maxLength: 6 },
      ),
    });

    await fc.assert(
      fc.property(
        fc.array(batchArb, { maxLength: 5 }),
        fc.constantFrom(undefined, 'feat/', 'refs/heads/feat/', 'fix/'),
        fc.constantFrom(undefined, 'login', 'up'),
        fc.integer({ min: 1, max: 10 }),
        (batches, filter, filterContains, top) => {
          const actual = aggregateMyBranches({
            projectId: 'Demo',
            batches,
            filter,
            filterContains,
            top,
            scannedRepositories: batches.length,
            truncatedRepositories: 0,
          });
          assert.deepStrictEqual(
            actual.branches.map((b) => `${b.repositoryName}:${b.name}`),
            oracleFilterAndSlice(batches, filter, filterContains, top),
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('validates list_my_branches structuredContent against emitted JSON outputSchema via AJV', async () => {
    const tool = repositoriesFeature.tools.find(
      (t) => t.name === 'list_my_branches',
    );
    assert.ok(tool !== undefined);
    const def = tool.toDefinition();
    assert.ok(def.outputSchema !== undefined);
    assert.strictEqual(def.annotations.readOnlyHint, true);
    assert.strictEqual(def.annotations.idempotentHint, true);
    assert.strictEqual(def.annotations.openWorldHint, false);

    const ajv = new AjvJsonSchemaValidator();
    const validate = ajv.getValidator(def.outputSchema);

    const mockGitApi = {
      getRefs: mock.fn(() =>
        Promise.resolve([
          {
            name: 'refs/heads/feat/daily-driver',
            objectId: 'abc1234',
            isLocked: false,
          },
        ]),
      ),
      getRepositories: mock.fn(() =>
        Promise.resolve([{ id: 'repo-1', name: 'mcp-server' }]),
      ),
    };
    const mockWebApi = {
      getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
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

    for (const args of [{}, { repositoryId: 'mcp-server', filter: 'feat/' }]) {
      const result = await tool.execute(ctx, args);
      assert.ok(result.structuredContent !== undefined);
      const checked = validate(result.structuredContent);
      assert.strictEqual(
        checked.valid,
        true,
        `AJV failed: ${checked.errorMessage ?? ''}`,
      );
    }
  });

  void it('validates list_my_branches via AJV when Azure DevOps emits null GitRef and GitBranchStats fields', async () => {
    const tool = repositoriesFeature.tools.find(
      (t) => t.name === 'list_my_branches',
    );
    assert.ok(tool !== undefined);
    const def = tool.toDefinition();
    assert.ok(def.outputSchema !== undefined);

    const ajv = new AjvJsonSchemaValidator();
    const validate = ajv.getValidator(def.outputSchema);

    const mockGitApi = {
      getRefs: mock.fn(() =>
        Promise.resolve([
          {
            name: 'refs/heads/feat/null-guard',
            objectId: null,
            creator: null,
            isLocked: false,
            isLockedBy: null,
            statuses: null,
          },
        ]),
      ),
      getBranches: mock.fn(() =>
        Promise.resolve([
          {
            name: 'feat/null-guard',
            aheadCount: null,
            behindCount: null,
            isBaseVersion: null,
            commit: null,
          },
        ]),
      ),
      getRepositories: mock.fn(() =>
        Promise.resolve([{ id: 'repo-1', name: 'mcp-server' }]),
      ),
    };
    const mockWebApi = {
      getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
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

    const result = await tool.execute(ctx, {
      repositoryId: 'mcp-server',
      includeStats: true,
    });
    assert.ok(result.structuredContent !== undefined);
    const checked = validate(result.structuredContent);
    assert.strictEqual(
      checked.valid,
      true,
      `AJV failed on nullable GitRef/GitBranchStats: ${checked.errorMessage ?? ''}`,
    );
  });
});
