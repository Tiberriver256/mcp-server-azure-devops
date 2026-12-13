import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `projects` toolset.
 */

export const TeamProjectOutputSchema = z.looseObject({
  id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  state: z.union([z.string(), z.number()]).nullable().optional(),
  revision: z.number().nullable().optional(),
  visibility: z.union([z.string(), z.number()]).nullable().optional(),
  lastUpdateTime: z.string().nullable().optional(),
});

export const ListProjectsOutputSchema = z.object({
  items: z.array(TeamProjectOutputSchema),
  count: z.number().int().nonnegative(),
});

export const GetProjectOutputSchema = TeamProjectOutputSchema;

export const ProjectTeamOutputSchema = z.looseObject({
  id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  projectName: z.string().nullable().optional(),
});

export const GetProjectDetailsOutputSchema = TeamProjectOutputSchema.extend({
  process: z.record(z.string(), z.unknown()).nullable().optional(),
  workItemTypes: z
    .array(z.record(z.string(), z.unknown()))
    .nullable()
    .optional(),
  teams: z.array(ProjectTeamOutputSchema).nullable().optional(),
  defaultTeam: ProjectTeamOutputSchema.nullable().optional(),
});

export const ListTeamsOutputSchema = z.object({
  items: z.array(ProjectTeamOutputSchema),
  count: z.number().int().nonnegative(),
});
