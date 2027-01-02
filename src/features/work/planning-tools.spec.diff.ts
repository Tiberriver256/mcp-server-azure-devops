import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import {
  CALLER_ID,
  ITERATION_ID,
  MEMBER_ID,
  makeWorkPlanningCtx,
} from '../../shared/test/work-planning-session.ts';
import { workFeature } from './index.ts';

const CAPACITY = {
  teamMember: {
    id: MEMBER_ID,
    displayName: 'Bob',
    uniqueName: 'bob@contoso.com',
  },
  activities: [{ name: 'Development', capacityPerDay: 5.5 }],
  daysOff: [
    {
      start: new Date('2026-12-24T00:00:00Z'),
      end: new Date('2026-12-25T00:00:00Z'),
    },
  ],
};

const workApi = {
  getBacklogs: () =>
    Promise.resolve([
      {
        id: 'Microsoft.RequirementCategory',
        name: 'Stories',
        rank: 2,
        type: 1,
        color: 'ff0000',
        isHidden: false,
        defaultWorkItemType: { name: 'User Story' },
        workItemTypes: [{ name: 'User Story' }, { name: 'Bug' }],
      },
    ]),
  getBacklogLevelWorkItems: () =>
    Promise.resolve({
      workItems: [
        { source: { id: 1 }, target: { id: 11, url: 'https://x/11' } },
        { target: { id: 12 } },
        { target: { id: 13 } },
      ],
    }),
  getTeamIterations: () =>
    Promise.resolve([
      {
        id: ITERATION_ID,
        name: 'Sprint 2',
        path: 'Demo\\Sprint 2',
        attributes: {
          startDate: new Date('2026-12-14T00:00:00Z'),
          finishDate: new Date('2026-12-25T00:00:00Z'),
          timeFrame: 1,
        },
      },
    ]),
  getCapacityWithIdentityRef: () =>
    Promise.resolve({ ...CAPACITY, teamMember: { id: CALLER_ID } }),
  getCapacitiesWithIdentityRefAndTotals: () =>
    Promise.resolve({
      teamMembers: [CAPACITY],
      totalCapacityPerDay: 5.5,
      totalDaysOff: 2,
    }),
  getTotalIterationCapacities: () =>
    Promise.resolve({
      teams: [
        { teamId: 'team-1', teamCapacityPerDay: 5.5, teamTotalDaysOff: 2 },
      ],
      totalIterationCapacityPerDay: 5.5,
      totalIterationDaysOff: 2,
    }),
  reorderBacklogWorkItems: () => Promise.resolve([{ id: 11, order: 100 }]),
  reorderIterationWorkItems: () => Promise.resolve([{ id: 11, order: 100 }]),
  updateCapacityWithIdentityRef: () => Promise.resolve(CAPACITY),
  postTeamIteration: () =>
    Promise.resolve({
      id: ITERATION_ID,
      name: 'Sprint 2',
      attributes: { timeFrame: 2 },
    }),
};

const witApi = {
  getWorkItems: () =>
    Promise.resolve([
      { id: 11, rev: 3, fields: { 'System.Title': 'Story' }, _links: {} },
    ]),
  createOrUpdateClassificationNode: () =>
    Promise.resolve({
      id: 99,
      identifier: ITERATION_ID,
      name: 'Sprint 9',
      path: '\\Demo\\Iteration\\Sprint 9',
      attributes: {
        startDate: new Date('2026-12-14T00:00:00Z'),
        finishDate: new Date('2026-12-25T00:00:00Z'),
      },
    }),
};

const CASES: readonly [string, Record<string, unknown>][] = [
  ['list_backlogs', {}],
  [
    'get_backlog_work_items',
    {
      backlogId: 'Microsoft.RequirementCategory',
      top: 2,
      includeWorkItemDetails: true,
    },
  ],
  ['get_my_capacity', {}],
  ['get_team_capacity', { iterationId: ITERATION_ID }],
  ['get_iteration_capacities', { iterationId: ITERATION_ID }],
  ['reorder_backlog_work_items', { ids: [11], previousId: 12 }],
  [
    'reorder_backlog_work_items',
    {
      ids: [11],
      nextId: 12,
      iterationId: ITERATION_ID,
      iterationPath: 'Demo\\Sprint 2',
    },
  ],
  [
    'update_team_capacity',
    {
      iterationId: ITERATION_ID,
      activities: [{ name: 'Development', capacityPerDay: 5.5 }],
      daysOff: [{ start: '2026-12-24', end: '2026-12-25' }],
    },
  ],
  [
    'create_iteration',
    { name: 'Sprint 9', startDate: '2026-12-14', finishDate: '2026-12-25' },
  ],
  ['assign_iteration', { iterationId: ITERATION_ID }],
];

void describe('work planning tools: outputSchema differential validation', () => {
  const ajv = new AjvJsonSchemaValidator();

  for (const [name, args] of CASES) {
    void it(`${name} structuredContent validates against its emitted outputSchema (${JSON.stringify(args).slice(0, 40)})`, async () => {
      const tool = workFeature.tools.find((t) => t.name === name);
      assert.ok(tool, name);
      const def = tool.toDefinition();
      assert.ok(def.outputSchema, `${name} has outputSchema`);
      assert.strictEqual(def.outputSchema['type'], 'object');
      assert.strictEqual(def.annotations.openWorldHint, false);

      const { ctx } = makeWorkPlanningCtx({ workApi, witApi });
      const result = await tool.execute(ctx, args);

      assert.ok(result.structuredContent, `${name} structuredContent`);
      const firstContent = result.content[0];
      assert.ok(firstContent);
      assert.deepStrictEqual(
        JSON.parse(firstContent.text),
        result.structuredContent,
      );
      const validate = ajv.getValidator(def.outputSchema);
      const checked = validate(result.structuredContent);
      assert.strictEqual(
        checked.valid,
        true,
        `AJV failed for ${name}: ${checked.errorMessage ?? ''}`,
      );
    });
  }

  void it('outputSchemas reject structurally wrong payloads', async () => {
    const tool = workFeature.tools.find((t) => t.name === 'get_team_capacity');
    assert.ok(tool);
    const validate = ajv.getValidator(tool.toDefinition().outputSchema ?? {});
    const { ctx } = makeWorkPlanningCtx({ workApi, witApi });
    const good = (await tool.execute(ctx, { iterationId: ITERATION_ID }))
      .structuredContent;
    assert.ok(good);
    assert.strictEqual(validate({ ...good, memberCount: 'two' }).valid, false);
    assert.strictEqual(
      validate({ ...good, teamMembers: undefined }).valid,
      false,
    );
    assert.strictEqual(validate([]).valid, false);
  });

  void it('reorder_backlog_work_items reports iteration scope only when iterationId is given', async () => {
    const tool = workFeature.tools.find(
      (t) => t.name === 'reorder_backlog_work_items',
    );
    assert.ok(tool);
    const { ctx } = makeWorkPlanningCtx({ workApi, witApi });
    const backlog = await tool.execute(ctx, { ids: [11], previousId: 0 });
    const sprint = await tool.execute(ctx, {
      ids: [11],
      previousId: 0,
      iterationId: ITERATION_ID,
    });
    assert.strictEqual(backlog.structuredContent?.['scope'], 'backlog');
    assert.strictEqual(sprint.structuredContent?.['scope'], 'iteration');
  });

  void it('get_backlog_work_items paginates with top and skip and hydrates only the page', async () => {
    const tool = workFeature.tools.find(
      (t) => t.name === 'get_backlog_work_items',
    );
    assert.ok(tool);
    const { ctx } = makeWorkPlanningCtx({ workApi, witApi });
    const result = await tool.execute(ctx, { backlogId: 'b', top: 2, skip: 1 });
    assert.deepStrictEqual(result.structuredContent?.['workItemIds'], [12, 13]);
    assert.strictEqual(result.structuredContent?.['hasMore'], false);
    assert.strictEqual(result.structuredContent?.['workItems'], undefined);
  });
});
