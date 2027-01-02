import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import * as fc from 'fast-check';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { WebApi } from 'azure-devops-node-api';
import type { Build } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { pipelinesFeature } from '../index.ts';
import { normalizeMyPipelineRuns } from './my-pipeline-runs.ts';

function oracleSortBuildIds(builds: readonly Build[], top: number): number[] {
  return [...builds]
    .filter((b): b is Build & { id: number } => typeof b.id === 'number')
    .sort((a, b) => {
      const aMs =
        typeof a.queueTime?.getTime === 'function'
          ? a.queueTime.getTime()
          : Number.NEGATIVE_INFINITY;
      const bMs =
        typeof b.queueTime?.getTime === 'function'
          ? b.queueTime.getTime()
          : Number.NEGATIVE_INFINITY;
      return aMs !== bMs ? bMs - aMs : b.id - a.id;
    })
    .slice(0, top)
    .map((b) => b.id);
}

void describe('my-pipeline-runs differential tests and AJV outputSchema validation', () => {
  void it('matches independent sort/slice oracle across randomized builds', async () => {
    const buildArb: fc.Arbitrary<Build> = fc
      .record({
        id: fc.integer({ min: 1, max: 10_000 }),
        status: fc.constantFrom(1, 2, 32),
        queueTime: fc.option(
          fc
            .integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })
            .map((ms) => new Date(ms)),
          { nil: undefined },
        ),
      })
      .map(({ id, status, queueTime }) => ({
        id,
        status,
        ...(queueTime !== undefined ? { queueTime } : {}),
      }));

    await fc.assert(
      fc.property(
        fc.uniqueArray(buildArb, {
          selector: (b) => b.id ?? 0,
          maxLength: 20,
        }),
        fc.integer({ min: 1, max: 15 }),
        (builds, top) => {
          const actual = normalizeMyPipelineRuns(builds, {
            userId: 'user-1',
            projectId: 'Demo',
            top,
          });
          assert.deepStrictEqual(
            actual.runs.map((r) => r.id),
            oracleSortBuildIds(builds, top),
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('validates list_my_pipeline_runs structuredContent against emitted JSON outputSchema via AJV', async () => {
    const tool = pipelinesFeature.tools.find(
      (t) => t.name === 'list_my_pipeline_runs',
    );
    assert.ok(tool !== undefined);
    const def = tool.toDefinition();
    assert.ok(def.outputSchema !== undefined);
    assert.strictEqual(def.annotations.readOnlyHint, true);
    assert.strictEqual(def.annotations.idempotentHint, true);
    assert.strictEqual(def.annotations.openWorldHint, false);

    const ajv = new AjvJsonSchemaValidator();
    const validate = ajv.getValidator(def.outputSchema);

    const pagedBuilds = Object.assign(
      [
        {
          id: 501,
          buildNumber: '20261212.1',
          definition: { id: 12, name: 'Build & Test' },
          status: 2,
          result: 2,
          sourceBranch: 'refs/heads/main',
          sourceVersion: 'deadbeef',
          queueTime: new Date('2026-12-12T10:00:00Z'),
          requestedFor: { displayName: 'Ada' },
          _links: {
            web: { href: 'https://dev.azure.com/org/Demo/_build/501' },
          },
        },
      ],
      { continuationToken: 'page-2' },
    );

    const mockWebApi = {
      connect: mock.fn(() =>
        Promise.resolve({
          authenticatedUser: {
            id: '44444444-4444-4444-8444-444444444444',
            providerDisplayName: 'Ada',
            properties: { Account: { $value: 'ada@example.com' } },
          },
        }),
      ),
      getBuildApi: mock.fn(() =>
        Promise.resolve({
          getBuilds: mock.fn(() => Promise.resolve(pagedBuilds)),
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

    const result = await tool.execute(ctx, { branch: 'main', top: 10 });
    assert.ok(result.structuredContent !== undefined);
    const checked = validate(result.structuredContent);
    assert.strictEqual(
      checked.valid,
      true,
      `AJV failed: ${checked.errorMessage ?? ''}`,
    );
  });
});
