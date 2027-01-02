import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import * as fc from 'fast-check';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { pipelinesFeature } from '../index.ts';
import { MY_APPROVAL_STATES, normalizeMyApprovals } from './my-approvals.ts';
import type { MyApprovalState } from './my-approvals.ts';

function oracleOrderApprovalIds(
  items: ReadonlyArray<{
    id: string;
    status: string;
    createdOn?: string | undefined;
  }>,
  state: MyApprovalState,
  top: number,
): string[] {
  return items
    .filter(
      (item) =>
        state === 'all' || item.status.toLowerCase() === state.toLowerCase(),
    )
    .sort((a, b) => {
      const aMs = a.createdOn
        ? Date.parse(a.createdOn)
        : Number.POSITIVE_INFINITY;
      const bMs = b.createdOn
        ? Date.parse(b.createdOn)
        : Number.POSITIVE_INFINITY;
      if (aMs !== bMs) {
        return aMs - bMs;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .slice(0, top)
    .map((item) => item.id);
}

void describe('my-approvals differential tests and AJV outputSchema validation', () => {
  void it('matches independent oldest-first oracle across randomized approval payloads', async () => {
    const itemArb = fc.record({
      id: fc.stringMatching(/^id-[0-9]{1,3}$/),
      status: fc.constantFrom('pending', 'approved', 'rejected', 'timedOut'),
      createdOn: fc.option(
        fc
          .integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })
          .map((ms) => new Date(ms).toISOString()),
        { nil: undefined },
      ),
    });

    await fc.assert(
      fc.property(
        fc.uniqueArray(itemArb, { selector: (i) => i.id, maxLength: 20 }),
        fc.constantFrom(...MY_APPROVAL_STATES),
        fc.integer({ min: 1, max: 15 }),
        (items, state, top) => {
          const actual = normalizeMyApprovals(
            { value: items },
            { currentUserId: 'user-1', projectId: 'Demo', state, top },
          );
          assert.deepStrictEqual(
            actual.approvals.map((a) => a.id),
            oracleOrderApprovalIds(items, state, top),
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('validates list_my_pending_approvals structuredContent against emitted JSON outputSchema via AJV', async () => {
    const tool = pipelinesFeature.tools.find(
      (t) => t.name === 'list_my_pending_approvals',
    );
    assert.ok(tool !== undefined);
    const def = tool.toDefinition();
    assert.ok(def.outputSchema !== undefined);
    assert.strictEqual(def.annotations.readOnlyHint, true);
    assert.strictEqual(def.annotations.idempotentHint, true);
    assert.strictEqual(def.annotations.openWorldHint, false);

    const ajv = new AjvJsonSchemaValidator();
    const validate = ajv.getValidator(def.outputSchema);

    const userId = '77777777-7777-4777-8777-777777777777';
    const mockWebApi = {
      connect: mock.fn(() =>
        Promise.resolve({
          authenticatedUser: {
            id: userId,
            providerDisplayName: 'Ada',
          },
        }),
      ),
      getPipelinesApi: mock.fn(() => Promise.resolve({})),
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

    const originalRequest = ctx.requestAzureDevOps.bind(ctx);
    const mockRequest = mock.fn(async () => ({
      status: 200,
      headers: {},
      data: {
        value: [
          {
            id: 'appr-1',
            status: 'pending',
            createdOn: '2026-12-12T08:00:00Z',
            minRequiredApprovers: 1,
            executionOrder: 'anyOrder',
            pipeline: { id: 10, name: 'Release' },
            steps: [
              {
                assignedApprover: { id: userId, displayName: 'Ada' },
                status: 'pending',
                order: 1,
              },
            ],
          },
        ],
      },
    }));
    const mockCtx = {
      ...ctx,
      requestAzureDevOps:
        mockRequest as unknown as typeof ctx.requestAzureDevOps,
    };
    assert.ok(typeof originalRequest === 'function');

    const result = await tool.execute(mockCtx, { state: 'pending', top: 50 });
    assert.ok(result.structuredContent !== undefined);
    const checked = validate(result.structuredContent);
    assert.strictEqual(
      checked.valid,
      true,
      `AJV failed: ${checked.errorMessage ?? ''}`,
    );
  });
});
