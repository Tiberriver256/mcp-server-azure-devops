import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the backlog, capacity, and iteration planning tools in the `work`
 * toolset.
 */

export const BacklogLevelOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  rank: z.number().optional(),
  type: z.string().optional(),
  color: z.string().optional(),
  workItemTypes: z.array(z.string()),
  defaultWorkItemType: z.string().optional(),
  isHidden: z.boolean(),
});

export const ListBacklogsOutputSchema = z.object({
  projectId: z.string(),
  teamId: z.string().optional(),
  count: z.number().int().nonnegative(),
  backlogs: z.array(BacklogLevelOutputSchema),
});

export const BacklogWorkItemReferenceOutputSchema = z.object({
  id: z.number().int(),
  parentId: z.number().int().optional(),
  url: z.string().optional(),
});

export const HydratedWorkItemOutputSchema = z.looseObject({
  id: z.number().nullable().optional(),
  rev: z.number().nullable().optional(),
  url: z.string().nullable().optional(),
  fields: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const GetBacklogWorkItemsOutputSchema = z.object({
  projectId: z.string(),
  teamId: z.string().optional(),
  backlogId: z.string(),
  total: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  top: z.number().int().positive(),
  skip: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  nextSkip: z.number().int().nonnegative().optional(),
  workItemIds: z.array(z.number().int()),
  references: z.array(BacklogWorkItemReferenceOutputSchema),
  workItems: z.array(HydratedWorkItemOutputSchema).optional(),
});

export const CapacityActivityOutputSchema = z.object({
  name: z.string().optional(),
  capacityPerDay: z.number().nonnegative(),
});

export const CapacityDayOffOutputSchema = z.object({
  start: z.string().optional(),
  end: z.string().optional(),
});

export const TeamMemberCapacityOutputSchema = z.object({
  teamMemberId: z.string().optional(),
  displayName: z.string().optional(),
  uniqueName: z.string().optional(),
  activities: z.array(CapacityActivityOutputSchema),
  daysOff: z.array(CapacityDayOffOutputSchema),
  totalCapacityPerDay: z.number().nonnegative(),
});

export const TeamIterationRefOutputSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  path: z.string().optional(),
  startDate: z.string().optional(),
  finishDate: z.string().optional(),
  timeFrame: z.string().optional(),
});

export const GetMyCapacityOutputSchema = z.object({
  projectId: z.string(),
  teamId: z.string().optional(),
  iterationId: z.string(),
  iterationSource: z.enum(['argument', 'current']),
  iteration: TeamIterationRefOutputSchema.optional(),
  userId: z.string(),
  capacity: TeamMemberCapacityOutputSchema,
});

export const GetTeamCapacityOutputSchema = z.object({
  projectId: z.string(),
  teamId: z.string().optional(),
  iterationId: z.string(),
  memberCount: z.number().int().nonnegative(),
  totalCapacityPerDay: z.number().nonnegative(),
  totalDaysOff: z.number().nonnegative(),
  capacityByActivity: z.array(CapacityActivityOutputSchema),
  teamMembers: z.array(TeamMemberCapacityOutputSchema),
});

export const TeamCapacityTotalOutputSchema = z.object({
  teamId: z.string().optional(),
  teamCapacityPerDay: z.number().nonnegative(),
  teamTotalDaysOff: z.number().nonnegative(),
});

export const GetIterationCapacitiesOutputSchema = z.object({
  projectId: z.string(),
  iterationId: z.string(),
  teamCount: z.number().int().nonnegative(),
  totalIterationCapacityPerDay: z.number().nonnegative(),
  totalIterationDaysOff: z.number().nonnegative(),
  teams: z.array(TeamCapacityTotalOutputSchema),
});

export const ReorderBacklogWorkItemsOutputSchema = z.object({
  projectId: z.string(),
  teamId: z.string().optional(),
  scope: z.enum(['backlog', 'iteration']),
  iterationId: z.string().optional(),
  count: z.number().int().nonnegative(),
  results: z.array(
    z.object({
      id: z.number().int(),
      order: z.number().optional(),
    }),
  ),
});

export const UpdateTeamCapacityOutputSchema = z.object({
  projectId: z.string(),
  teamId: z.string().optional(),
  iterationId: z.string(),
  teamMemberId: z.string(),
  capacity: TeamMemberCapacityOutputSchema,
});

export const CreateIterationOutputSchema = z.object({
  projectId: z.string(),
  iteration: z.object({
    id: z.number().int().optional(),
    identifier: z.string().optional(),
    name: z.string(),
    path: z.string().optional(),
    parentPath: z.string().optional(),
    startDate: z.string().optional(),
    finishDate: z.string().optional(),
    url: z.string().optional(),
  }),
});

export const AssignIterationOutputSchema = z.object({
  projectId: z.string(),
  teamId: z.string().optional(),
  iterationId: z.string(),
  iteration: TeamIterationRefOutputSchema.optional(),
});

export const ListIterationsOutputSchema = z.looseObject({
  id: z.number().int().nullable().optional(),
  identifier: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  hasChildren: z.boolean().nullable().optional(),
  attributes: z.record(z.string(), z.unknown()).nullable().optional(),
  children: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
});

export const ListTeamIterationsOutputSchema = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
  count: z.number().int().nonnegative(),
});

export const GetTeamSettingsOutputSchema = z.looseObject({
  backlogIteration: z.record(z.string(), z.unknown()).nullable().optional(),
  defaultIteration: z.record(z.string(), z.unknown()).nullable().optional(),
  workingDays: z.array(z.string()).nullable().optional(),
  bugsBehavior: z.union([z.string(), z.number()]).nullable().optional(),
  areaPaths: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const GetIterationWorkItemsOutputSchema = z.looseObject({
  workItemRelations: z
    .array(z.record(z.string(), z.unknown()))
    .nullable()
    .optional(),
  workItemIds: z.array(z.number().int()).nullable().optional(),
  workItems: z.array(HydratedWorkItemOutputSchema).nullable().optional(),
  count: z.number().int().nonnegative().optional(),
});
