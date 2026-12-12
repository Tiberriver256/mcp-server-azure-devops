import { z } from 'zod';

/**
 * Schema for listing project iteration hierarchy nodes
 */
export const ListIterationsSchema = z.object({
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
    ),
  organizationId: z
    .string()
    .optional()
    .describe(
      'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
    ),
  path: z
    .string()
    .optional()
    .describe(
      'Optional relative iteration path beneath the project root (for example, "Release 1")',
    ),
  depth: z
    .number()
    .int()
    .min(0)
    .max(10)
    .optional()
    .default(5)
    .describe(
      'Depth of child iteration nodes to return (0 to 10, defaults to 5 so child iterations are included)',
    ),
});

/**
 * Schema for listing a team's configured sprint iterations
 */
export const ListTeamIterationsSchema = z.object({
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
    ),
  teamId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the team (defaults to the project default team)',
    ),
  organizationId: z
    .string()
    .optional()
    .describe(
      'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
    ),
  timeframe: z
    .enum(['past', 'current', 'future'])
    .optional()
    .describe(
      'Filter team iterations by timeframe ("past", "current", or "future")',
    ),
});

/**
 * Schema for getting a team's sprint/board settings and optional area paths
 */
export const GetTeamSettingsSchema = z.object({
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
    ),
  teamId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the team (defaults to the project default team)',
    ),
  organizationId: z
    .string()
    .optional()
    .describe(
      'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
    ),
  includeAreaPaths: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'Include the team default and allowed area paths from team field values (default: false)',
    ),
});

/**
 * Schema for getting work items assigned to a specific team iteration
 */
export const GetIterationWorkItemsSchema = z.object({
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
    ),
  teamId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the team (defaults to the project default team)',
    ),
  organizationId: z
    .string()
    .optional()
    .describe(
      'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
    ),
  iterationId: z
    .string()
    .min(1)
    .describe(
      'The iteration UUID (identifier from list_iterations or id from list_team_iterations). Integer IDs are not accepted.',
    ),
  includeWorkItemDetails: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'When true, hydrate full work item details in batches of up to 200 items (default: false)',
    ),
  fields: z
    .array(z.string())
    .optional()
    .describe(
      'Optional list of work item field reference names to retrieve when includeWorkItemDetails is true',
    ),
});

const projectIdField = z
  .string()
  .optional()
  .describe(
    'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
  );

const teamIdField = z
  .string()
  .optional()
  .describe(
    'The ID or name of the team (defaults to the project default team)',
  );

const organizationIdField = z
  .string()
  .optional()
  .describe(
    'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
  );

const iterationIdField = z
  .string()
  .min(1)
  .describe(
    'The iteration UUID (identifier from list_iterations or id from list_team_iterations). Integer IDs are not accepted.',
  );

/**
 * Schema for listing a team's backlog levels
 */
export const ListBacklogsSchema = z.object({
  projectId: projectIdField,
  teamId: teamIdField,
  organizationId: organizationIdField,
});

/**
 * Schema for listing the ordered work items of one team backlog level
 */
export const GetBacklogWorkItemsSchema = z.object({
  projectId: projectIdField,
  teamId: teamIdField,
  organizationId: organizationIdField,
  backlogId: z
    .string()
    .min(1)
    .describe(
      "The backlog level ID from list_backlogs (for example, 'Microsoft.RequirementCategory')",
    ),
  includeWorkItemDetails: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'When true, hydrate work item details for the returned page in one batch (default: false)',
    ),
  fields: z
    .array(z.string())
    .optional()
    .describe(
      'Optional list of work item field reference names to retrieve when includeWorkItemDetails is true',
    ),
  top: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .default(50)
    .describe(
      'Maximum work items to return in this page (1 to 200, default 50)',
    ),
  skip: z
    .number()
    .int()
    .min(0)
    .optional()
    .default(0)
    .describe('Number of work items to skip in backlog order (default 0)'),
});

/**
 * Schema for reading the authenticated caller's capacity in a team iteration
 */
export const GetMyCapacitySchema = z.object({
  projectId: projectIdField,
  teamId: teamIdField,
  organizationId: organizationIdField,
  iterationId: iterationIdField
    .optional()
    .describe(
      "Optional iteration UUID. When omitted, the team's current iteration is used.",
    ),
});

/**
 * Schema for reading all team members' capacity in a team iteration
 */
export const GetTeamCapacitySchema = z.object({
  projectId: projectIdField,
  teamId: teamIdField,
  organizationId: organizationIdField,
  iterationId: iterationIdField,
});

/**
 * Schema for reading cross-team capacity totals for an iteration
 */
export const GetIterationCapacitiesSchema = z.object({
  projectId: projectIdField,
  organizationId: organizationIdField,
  iterationId: iterationIdField,
});

/**
 * Schema for reordering work items in a team backlog or sprint backlog
 */
export const ReorderBacklogWorkItemsSchema = z.object({
  projectId: projectIdField,
  teamId: teamIdField,
  organizationId: organizationIdField,
  ids: z
    .array(z.number().int().positive())
    .min(1)
    .max(200)
    .describe(
      'Unique work item IDs to move, in the order they should appear (1 to 200)',
    ),
  previousId: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Work item ID that must come directly before the moved items (0 means the start of the list)',
    ),
  nextId: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Work item ID that must come directly after the moved items (0 means the end of the list)',
    ),
  iterationPath: z
    .string()
    .optional()
    .describe(
      'Full iteration path for a sprint backlog reorder (for example, "MyProject\\Sprint 1")',
    ),
  iterationId: iterationIdField
    .optional()
    .describe(
      'Optional iteration UUID. When set, the sprint backlog is reordered instead of the team backlog.',
    ),
});

const ActivityCapacitySchema = z.object({
  name: z
    .string()
    .optional()
    .describe('Activity name such as "Development" or "Design"'),
  capacityPerDay: z
    .number()
    .min(0)
    .max(24)
    .describe('Available hours per day for this activity (0 to 24)'),
});

const DayOffRangeSchema = z.object({
  start: z
    .string()
    .describe('First day off as an ISO 8601 date (for example, 2026-12-24)'),
  end: z
    .string()
    .describe('Last day off as an ISO 8601 date, on or after start'),
});

/**
 * Schema for updating one team member's iteration capacity
 */
export const UpdateTeamCapacitySchema = z.object({
  projectId: projectIdField,
  teamId: teamIdField,
  organizationId: organizationIdField,
  iterationId: iterationIdField,
  teamMemberId: z
    .string()
    .optional()
    .describe(
      'Team member UUID, email, or display name (defaults to the authenticated caller)',
    ),
  activities: z
    .array(ActivityCapacitySchema)
    .max(50)
    .optional()
    .describe('Replacement list of activity capacities for the member'),
  daysOff: z
    .array(DayOffRangeSchema)
    .max(200)
    .optional()
    .describe(
      'Replacement list of individual days off. Pass an empty array to clear them.',
    ),
});

/**
 * Schema for creating a project iteration classification node
 */
export const CreateIterationSchema = z.object({
  projectId: projectIdField,
  organizationId: organizationIdField,
  name: z
    .string()
    .min(1)
    .describe(
      'Iteration name (must not contain \\ / : * ? " < > | # $ & + or control characters)',
    ),
  parentPath: z
    .string()
    .optional()
    .describe(
      'Optional parent iteration path beneath the project iteration root (for example, "Release 1")',
    ),
  startDate: z
    .string()
    .optional()
    .describe('Optional ISO 8601 start date (for example, 2026-12-14)'),
  finishDate: z
    .string()
    .optional()
    .describe('Optional ISO 8601 finish date, on or after startDate'),
});

/**
 * Schema for assigning an existing iteration to a team
 */
export const AssignIterationSchema = z.object({
  projectId: projectIdField,
  teamId: teamIdField,
  organizationId: organizationIdField,
  iterationId: iterationIdField,
});
