export * from './schemas.ts';
export * from './output-schemas.ts';
export * from './types.ts';
export { listIterations } from './list-iterations/feature.ts';
export { listTeamIterations } from './list-team-iterations/feature.ts';
export { getTeamSettings } from './get-team-settings/feature.ts';
export { getIterationWorkItems } from './get-iteration-work-items/feature.ts';
export { listBacklogs } from './list-backlogs/feature.ts';
export { getBacklogWorkItems } from './get-backlog-work-items/feature.ts';
export { getMyCapacity } from './get-my-capacity/feature.ts';
export { getTeamCapacity } from './get-team-capacity/feature.ts';
export { getIterationCapacities } from './get-iteration-capacities/feature.ts';
export { reorderBacklogWorkItems } from './reorder-backlog-work-items/feature.ts';
export { updateTeamCapacity } from './update-team-capacity/feature.ts';
export { createIteration } from './create-iteration/feature.ts';
export { assignIteration } from './assign-iteration/feature.ts';

import {
  defineTool,
  jsonToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { RegisteredTool } from '../../shared/registry/tool-registry.ts';
import {
  AssignIterationSchema,
  CreateIterationSchema,
  GetBacklogWorkItemsSchema,
  GetIterationCapacitiesSchema,
  GetIterationWorkItemsSchema,
  GetMyCapacitySchema,
  GetTeamCapacitySchema,
  GetTeamSettingsSchema,
  ListBacklogsSchema,
  ListIterationsSchema,
  ListTeamIterationsSchema,
  ReorderBacklogWorkItemsSchema,
  UpdateTeamCapacitySchema,
} from './schemas.ts';
import {
  AssignIterationOutputSchema,
  CreateIterationOutputSchema,
  GetBacklogWorkItemsOutputSchema,
  GetIterationCapacitiesOutputSchema,
  GetIterationWorkItemsOutputSchema,
  GetMyCapacityOutputSchema,
  GetTeamCapacityOutputSchema,
  GetTeamSettingsOutputSchema,
  ListBacklogsOutputSchema,
  ListIterationsOutputSchema,
  ListTeamIterationsOutputSchema,
  ReorderBacklogWorkItemsOutputSchema,
  UpdateTeamCapacityOutputSchema,
} from './output-schemas.ts';
import { listBacklogs } from './list-backlogs/feature.ts';
import { getBacklogWorkItems } from './get-backlog-work-items/feature.ts';
import { getMyCapacity } from './get-my-capacity/feature.ts';
import { getTeamCapacity } from './get-team-capacity/feature.ts';
import { getIterationCapacities } from './get-iteration-capacities/feature.ts';
import { reorderBacklogWorkItems } from './reorder-backlog-work-items/feature.ts';
import { updateTeamCapacity } from './update-team-capacity/feature.ts';
import { createIteration } from './create-iteration/feature.ts';
import { assignIteration } from './assign-iteration/feature.ts';
import { listIterations } from './list-iterations/feature.ts';
import { listTeamIterations } from './list-team-iterations/feature.ts';
import { getTeamSettings } from './get-team-settings/feature.ts';
import {
  assertValidIterationId,
  getIterationWorkItems,
} from './get-iteration-work-items/feature.ts';

export const workTools: readonly RegisteredTool[] = [
  defineTool({
    name: 'list_iterations',
    description:
      'List project iteration (sprint) classification nodes with both integer id and UUID identifier',
    schema: ListIterationsSchema,
    outputSchema: ListIterationsOutputSchema,
    readOnly: true,
    handler: async (ctx, args) => {
      const connection = await ctx.getWebApi(args.organizationId);
      return await listIterations(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        path: args.path,
        depth: args.depth,
      });
    },
  }),
  defineTool({
    name: 'list_team_iterations',
    description:
      'List configured sprint iterations for a team, optionally filtered by past, current, or future timeframe',
    schema: ListTeamIterationsSchema,
    outputSchema: ListTeamIterationsOutputSchema,
    readOnly: true,
    handler: async (ctx, args) => {
      const connection = await ctx.getWebApi(args.organizationId);
      const result = await listTeamIterations(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
        timeframe: args.timeframe,
      });
      return jsonToolResult({ items: result, count: result.length }, result);
    },
  }),
  defineTool({
    name: 'get_team_settings',
    description:
      'Get sprint and board settings for a team, optionally including default and allowed area paths',
    schema: GetTeamSettingsSchema,
    outputSchema: GetTeamSettingsOutputSchema,
    readOnly: true,
    handler: async (ctx, args) => {
      const connection = await ctx.getWebApi(args.organizationId);
      return await getTeamSettings(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
        includeAreaPaths: args.includeAreaPaths,
      });
    },
  }),
  defineTool({
    name: 'get_iteration_work_items',
    description:
      'Get work item relations assigned to a team iteration by iteration UUID, with optional batched work item detail hydration',
    schema: GetIterationWorkItemsSchema,
    outputSchema: GetIterationWorkItemsOutputSchema,
    readOnly: true,
    handler: async (ctx, args) => {
      const iterationId = assertValidIterationId(args.iterationId);
      const connection = await ctx.getWebApi(args.organizationId);
      return await getIterationWorkItems(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
        iterationId,
        includeWorkItemDetails: args.includeWorkItemDetails,
        fields: args.fields,
      });
    },
  }),
  defineTool({
    name: 'list_backlogs',
    description:
      'List the backlog levels (Epic, Feature, Story, Task) configured for a team, with IDs, ranks, colors, and allowed work item types',
    schema: ListBacklogsSchema,
    outputSchema: ListBacklogsOutputSchema,
    readOnly: true,
    openWorld: false,
    handler: async (ctx, args) => {
      const connection = await ctx.getWebApi(args.organizationId);
      const result = await listBacklogs(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
      });
      return jsonToolResult({ ...result });
    },
  }),
  defineTool({
    name: 'get_backlog_work_items',
    description:
      'Get one page of ordered work item references for a team backlog level, with optional batched work item detail hydration',
    schema: GetBacklogWorkItemsSchema,
    outputSchema: GetBacklogWorkItemsOutputSchema,
    readOnly: true,
    openWorld: false,
    handler: async (ctx, args) => {
      const connection = await ctx.getWebApi(args.organizationId);
      const result = await getBacklogWorkItems(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
        backlogId: args.backlogId,
        includeWorkItemDetails: args.includeWorkItemDetails,
        fields: args.fields,
        top: args.top,
        skip: args.skip,
      });
      return jsonToolResult({ ...result });
    },
  }),
  defineTool({
    name: 'get_my_capacity',
    description:
      "Get the authenticated user's capacity (activities, days off, total hours per day) for a team iteration, defaulting to the team's current iteration",
    schema: GetMyCapacitySchema,
    outputSchema: GetMyCapacityOutputSchema,
    readOnly: true,
    openWorld: false,
    handler: async (ctx, args) => {
      const result = await getMyCapacity(ctx, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
        organizationId: args.organizationId,
        iterationId: args.iterationId,
      });
      return jsonToolResult({ ...result });
    },
  }),
  defineTool({
    name: 'get_team_capacity',
    description:
      'Get every team member capacity, total capacity per activity, and team days off for a team iteration by iteration UUID',
    schema: GetTeamCapacitySchema,
    outputSchema: GetTeamCapacityOutputSchema,
    readOnly: true,
    openWorld: false,
    handler: async (ctx, args) => {
      const iterationId = assertValidIterationId(args.iterationId);
      const connection = await ctx.getWebApi(args.organizationId);
      const result = await getTeamCapacity(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
        iterationId,
      });
      return jsonToolResult({ ...result });
    },
  }),
  defineTool({
    name: 'get_iteration_capacities',
    description:
      'Get aggregated capacity across all teams in a project for one iteration UUID',
    schema: GetIterationCapacitiesSchema,
    outputSchema: GetIterationCapacitiesOutputSchema,
    readOnly: true,
    openWorld: false,
    handler: async (ctx, args) => {
      const iterationId = assertValidIterationId(args.iterationId);
      const connection = await ctx.getWebApi(args.organizationId);
      const result = await getIterationCapacities(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        iterationId,
      });
      return jsonToolResult({ ...result });
    },
  }),
  defineTool({
    name: 'reorder_backlog_work_items',
    description:
      'Reorder work items in a team backlog, or in a sprint backlog when iterationId is supplied, relative to previousId and nextId anchors',
    schema: ReorderBacklogWorkItemsSchema,
    outputSchema: ReorderBacklogWorkItemsOutputSchema,
    readOnly: false,
    destructive: false,
    idempotent: false,
    openWorld: false,
    handler: async (ctx, args) => {
      const connection = await ctx.getWebApi(args.organizationId);
      const result = await reorderBacklogWorkItems(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
        ids: args.ids,
        previousId: args.previousId,
        nextId: args.nextId,
        iterationPath: args.iterationPath,
        iterationId: args.iterationId,
      });
      return jsonToolResult({ ...result });
    },
  }),
  defineTool({
    name: 'update_team_capacity',
    description:
      'Replace activities and days off for a team member in a team iteration (defaults to the authenticated user)',
    schema: UpdateTeamCapacitySchema,
    outputSchema: UpdateTeamCapacityOutputSchema,
    readOnly: false,
    destructive: false,
    idempotent: true,
    openWorld: false,
    handler: async (ctx, args) => {
      const result = await updateTeamCapacity(ctx, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
        organizationId: args.organizationId,
        iterationId: args.iterationId,
        teamMemberId: args.teamMemberId,
        activities: args.activities,
        daysOff: args.daysOff,
      });
      return jsonToolResult({ ...result });
    },
  }),
  defineTool({
    name: 'create_iteration',
    description:
      'Create a project iteration (sprint) node with an optional parent path and optional start and finish dates',
    schema: CreateIterationSchema,
    outputSchema: CreateIterationOutputSchema,
    readOnly: false,
    destructive: false,
    idempotent: false,
    openWorld: false,
    handler: async (ctx, args) => {
      const connection = await ctx.getWebApi(args.organizationId);
      const result = await createIteration(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        name: args.name,
        parentPath: args.parentPath,
        startDate: args.startDate,
        finishDate: args.finishDate,
      });
      return jsonToolResult({ ...result });
    },
  }),
  defineTool({
    name: 'assign_iteration',
    description:
      'Assign an existing project iteration UUID to a team so it appears in the team sprint list',
    schema: AssignIterationSchema,
    outputSchema: AssignIterationOutputSchema,
    readOnly: false,
    destructive: false,
    idempotent: true,
    openWorld: false,
    handler: async (ctx, args) => {
      const iterationId = assertValidIterationId(args.iterationId);
      const connection = await ctx.getWebApi(args.organizationId);
      const result = await assignIteration(connection, {
        projectId: ctx.resolveProjectId(args.projectId),
        teamId: args.teamId,
        iterationId,
      });
      return jsonToolResult({ ...result });
    },
  }),
];

export const workFeature: {
  readonly toolset: 'work';
  readonly tools: readonly RegisteredTool[];
} = {
  toolset: 'work' as const,
  tools: workTools,
};
