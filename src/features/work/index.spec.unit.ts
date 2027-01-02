import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';
import { AzureDevOpsValidationError } from '../../shared/errors/index.ts';
import { workFeature, workTools } from './index.ts';

void describe('workFeature registration & schemas unit', () => {
  void test('exports workFeature with toolset="work" and 13 tools: 9 read-only and 4 write', () => {
    assert.strictEqual(workFeature.toolset, 'work');
    assert.strictEqual(workFeature.tools, workTools);

    assert.deepStrictEqual(workTools.map((tool) => tool.name).sort(), [
      'assign_iteration',
      'create_iteration',
      'get_backlog_work_items',
      'get_iteration_capacities',
      'get_iteration_work_items',
      'get_my_capacity',
      'get_team_capacity',
      'get_team_settings',
      'list_backlogs',
      'list_iterations',
      'list_team_iterations',
      'reorder_backlog_work_items',
      'update_team_capacity',
    ]);

    const readOnlyNames = workTools
      .filter((tool) => tool.readOnly)
      .map((tool) => tool.name)
      .sort();
    assert.deepStrictEqual(readOnlyNames, [
      'get_backlog_work_items',
      'get_iteration_capacities',
      'get_iteration_work_items',
      'get_my_capacity',
      'get_team_capacity',
      'get_team_settings',
      'list_backlogs',
      'list_iterations',
      'list_team_iterations',
    ]);

    for (const tool of workTools.filter((t) => t.readOnly)) {
      assert.strictEqual(
        tool.annotations.readOnlyHint,
        true,
        `${tool.name}.readOnlyHint`,
      );
      assert.strictEqual(
        tool.annotations.destructiveHint,
        false,
        `${tool.name}.destructiveHint`,
      );
      assert.strictEqual(
        tool.annotations.idempotentHint,
        true,
        `${tool.name}.idempotentHint`,
      );
      const def = tool.toDefinition();
      assert.strictEqual(def.name, tool.name);
      assert.strictEqual(def.readOnly, true);
      assert.ok(def.inputSchema && typeof def.inputSchema === 'object');
    }
  });

  void test('new planning tools declare closed-world annotations, object-rooted outputSchema, and exact write hints', () => {
    const expectedWrites: Record<string, boolean> = {
      reorder_backlog_work_items: false,
      update_team_capacity: true,
      create_iteration: false,
      assign_iteration: true,
    };
    const newTools = [
      'list_backlogs',
      'get_backlog_work_items',
      'get_my_capacity',
      'get_team_capacity',
      'get_iteration_capacities',
      ...Object.keys(expectedWrites),
    ];
    for (const name of newTools) {
      const tool = workTools.find((t) => t.name === name);
      assert.ok(tool, name);
      assert.strictEqual(
        tool.annotations.openWorldHint,
        false,
        `${name}.openWorldHint`,
      );
      const def = tool.toDefinition();
      assert.strictEqual(
        def.outputSchema?.['type'],
        'object',
        `${name}.outputSchema.type`,
      );
      if (name in expectedWrites) {
        assert.strictEqual(tool.readOnly, false, `${name}.readOnly`);
        assert.strictEqual(tool.annotations.readOnlyHint, false);
        assert.strictEqual(
          tool.annotations.destructiveHint,
          false,
          `${name}.destructiveHint`,
        );
        assert.strictEqual(
          tool.annotations.idempotentHint,
          expectedWrites[name],
          `${name}.idempotentHint`,
        );
      }
    }
  });

  void test('write tools reject invalid arguments before getWebApi is called', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['reorder_backlog_work_items', { ids: [] }],
      ['update_team_capacity', { iterationId: 'abc', activities: [] }],
      ['create_iteration', { name: '' }],
      ['assign_iteration', { iterationId: '12' }],
      ['get_team_capacity', { iterationId: '12' }],
      ['get_iteration_capacities', { iterationId: '12' }],
      ['get_backlog_work_items', { backlogId: 'x', top: 500 }],
    ];
    for (const [name, args] of cases) {
      const tool = workTools.find((t) => t.name === name);
      assert.ok(tool, name);
      const mockGetWebApi = mock.fn();
      const ctx = {
        getWebApi: mockGetWebApi,
        resolveProjectId: mock.fn((id?: string) => id ?? 'DemoProject'),
      } as unknown as ToolContext;
      await assert.rejects(() => tool.execute(ctx, args), name);
      assert.strictEqual(mockGetWebApi.mock.callCount(), 0, name);
    }
  });

  void test('list_iterations tool rejects negative depth via Zod validation before calling getWebApi', async () => {
    const tool = workTools.find((t) => t.name === 'list_iterations');
    assert.ok(tool);

    const mockGetWebApi = mock.fn();
    const ctx = {
      getWebApi: mockGetWebApi,
      resolveProjectId: mock.fn((id?: string) => id ?? 'DemoProject'),
    } as unknown as ToolContext;

    await assert.rejects(
      () => tool.execute(ctx, { projectId: 'DemoProject', depth: -1 }),
      /0|min|too_small|depth/i,
    );
    assert.strictEqual(mockGetWebApi.mock.callCount(), 0);
  });

  void test('get_iteration_work_items tool rejects non-UUID integer iterationId with AzureDevOpsValidationError before getWebApi', async () => {
    const tool = workTools.find((t) => t.name === 'get_iteration_work_items');
    assert.ok(tool);

    const mockGetWebApi = mock.fn();
    const ctx = {
      getWebApi: mockGetWebApi,
      resolveProjectId: mock.fn((id?: string) => id ?? 'DemoProject'),
    } as unknown as ToolContext;

    await assert.rejects(
      () =>
        tool.execute(ctx, {
          projectId: 'DemoProject',
          iterationId: '102',
        }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(mockGetWebApi.mock.callCount(), 0);
  });
});
