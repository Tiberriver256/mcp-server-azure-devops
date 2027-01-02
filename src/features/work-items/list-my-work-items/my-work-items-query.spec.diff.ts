import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import * as fc from 'fast-check';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { workItemsFeature } from '../index.ts';
import {
  buildMyWorkItemsWiql,
  buildRecentActivityResponse,
} from './my-work-items-query.ts';

function oracleBuildWiql(params: {
  mode: 'assigned' | 'created';
  projectId?: string | undefined;
  states?: string[] | undefined;
  workItemTypes?: string[] | undefined;
  excludeClosed?: boolean | undefined;
}): string {
  const esc = (s: string) => s.trim().split("'").join("''");
  const dedup = (arr?: string[]) => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const v of arr ?? []) {
      const t = v.trim();
      if (t && !seen.has(t.toLowerCase())) {
        seen.add(t.toLowerCase());
        out.push(t);
      }
    }
    return out;
  };

  const parts: string[] = [
    params.mode === 'assigned'
      ? '[System.AssignedTo] = @Me'
      : '[System.CreatedBy] = @Me',
  ];
  if (params.projectId?.trim()) {
    parts.push(`[System.TeamProject] = '${esc(params.projectId)}'`);
  }
  const states = dedup(params.states);
  if (states.length > 0) {
    parts.push(
      `[System.State] IN (${states.map((s) => `'${esc(s)}'`).join(', ')})`,
    );
  } else if (params.excludeClosed !== false) {
    parts.push("[System.State] NOT IN ('Closed', 'Done', 'Removed')");
  }
  const types = dedup(params.workItemTypes);
  if (types.length > 0) {
    parts.push(
      `[System.WorkItemType] IN (${types.map((t) => `'${esc(t)}'`).join(', ')})`,
    );
  }
  return `SELECT [System.Id] FROM WorkItems WHERE ${parts.join(' AND ')} ORDER BY [System.ChangedDate] DESC, [System.Id] ASC`;
}

void describe('my-work-items-query differential tests and AJV outputSchema validation', () => {
  void it('matches independent WIQL builder oracle across randomized filter combinations', async () => {
    const hasControlChars = (value: string) => {
      for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) {
          return true;
        }
      }
      return false;
    };

    const tokenArb = fc
      .string({ minLength: 1, maxLength: 20 })
      .filter((s) => s.trim().length > 0 && !hasControlChars(s));

    await fc.assert(
      fc.property(
        fc.constantFrom<'assigned' | 'created'>('assigned', 'created'),
        fc.option(tokenArb, { nil: undefined }),
        fc.array(tokenArb, { maxLength: 4 }),
        fc.array(tokenArb, { maxLength: 4 }),
        fc.option(fc.boolean(), { nil: undefined }),
        (mode, projectId, states, workItemTypes, excludeClosed) => {
          const actual = buildMyWorkItemsWiql({
            mode,
            projectId,
            states,
            workItemTypes,
            excludeClosed,
          });
          const expected = oracleBuildWiql({
            mode,
            projectId,
            states,
            workItemTypes,
            excludeClosed,
          });
          assert.strictEqual(actual, expected);
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('validates list_my_work_items structuredContent against emitted JSON outputSchema via AJV', async () => {
    const tool = workItemsFeature.tools.find(
      (t) => t.name === 'list_my_work_items',
    );
    assert.ok(tool !== undefined);
    const def = tool.toDefinition();
    assert.ok(def.outputSchema !== undefined);
    assert.strictEqual(def.annotations.readOnlyHint, true);
    assert.strictEqual(def.annotations.idempotentHint, true);
    assert.strictEqual(def.annotations.openWorldHint, false);

    const ajv = new AjvJsonSchemaValidator();
    const validate = ajv.getValidator(def.outputSchema);

    const mockWitApi = {
      queryByWiql: mock.fn(
        (
          _wiql: unknown,
          _teamContext?: unknown,
          _timePrecision?: boolean,
          top?: number,
        ) =>
          Promise.resolve({
            workItems:
              top !== undefined && top <= 2
                ? [{ id: 101 }, { id: 102 }]
                : [{ id: 101 }],
          }),
      ),
      getWorkItems: mock.fn(() =>
        Promise.resolve([
          {
            id: 101,
            url: 'https://dev.azure.com/org/Demo/_apis/wit/workItems/101',
            fields: {
              'System.Title': 'Daily triage item',
              'System.State': 'Active',
              'System.WorkItemType': 'Bug',
              'System.TeamProject': 'Demo',
              'System.AssignedTo': { displayName: 'Ada' },
              'System.ChangedDate': '2026-12-12T10:00:00.000Z',
              'Microsoft.VSTS.Common.Priority': 2,
            },
          },
        ]),
      ),
      getRecentActivityData: mock.fn(() =>
        Promise.resolve([
          {
            id: 202,
            title: 'Recently edited story',
            state: 'Active',
            workItemType: 'User Story',
            teamProject: 'Demo',
            activityType: 1,
            activityDate: new Date('2026-12-12T11:00:00.000Z'),
          },
        ]),
      ),
    };
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/org',
      getWorkItemTrackingApi: mock.fn(() => Promise.resolve(mockWitApi)),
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

    for (const args of [
      { mode: 'assigned' },
      { mode: 'created' },
      { mode: 'recent_activity' },
    ]) {
      const result = await tool.execute(ctx, args);
      assert.ok(result.structuredContent !== undefined);
      assert.strictEqual(
        typeof (result.structuredContent as { totalCount?: number }).totalCount,
        'number',
      );
      const checked = validate(result.structuredContent);
      assert.strictEqual(
        checked.valid,
        true,
        `AJV failed for complete response mode=${args.mode}: ${checked.errorMessage ?? ''}`,
      );
    }

    // Truncated lookahead response (top: 1, wiqlTop: 2, 2 refs returned -> hasMore: true, totalCount omitted)
    for (const mode of ['assigned', 'created'] as const) {
      const truncated = await tool.execute(ctx, { mode, top: 1 });
      assert.ok(truncated.structuredContent !== undefined);
      const payload = truncated.structuredContent as {
        hasMore: boolean;
        totalCount?: number;
      };
      assert.strictEqual(payload.hasMore, true);
      assert.strictEqual(payload.totalCount, undefined);
      assert.strictEqual('totalCount' in payload, false);
      const checked = validate(truncated.structuredContent);
      assert.strictEqual(
        checked.valid,
        true,
        `AJV failed for truncated response mode=${mode}: ${checked.errorMessage ?? ''}`,
      );
    }

    const recentDirect = buildRecentActivityResponse([]);
    assert.strictEqual(validate(recentDirect).valid, true);
  });
});
