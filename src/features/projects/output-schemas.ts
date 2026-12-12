import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `projects` toolset.
 */

export const TeamProjectOutputSchema = z.looseObject({
  id: z.string().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  url: z.string().optional(),
  state: z.union([z.string(), z.number()]).optional(),
  revision: z.number().optional(),
  visibility: z.union([z.string(), z.number()]).optional(),
  lastUpdateTime: z.string().optional(),
});

export const ListProjectsOutputSchema = z.object({
  items: z.array(TeamProjectOutputSchema),
  count: z.number().int().nonnegative(),
});

export const GetProjectOutputSchema = TeamProjectOutputSchema;

export const ProjectTeamOutputSchema = z.looseObject({
  id: z.string().optional(),
  name: z.string().optional(),
  url: z.string().optional(),
  description: z.string().optional(),
  projectId: z.string().optional(),
  projectName: z.string().optional(),
});

export const GetProjectDetailsOutputSchema = TeamProjectOutputSchema.extend({
  process: z.record(z.string(), z.unknown()).optional(),
  workItemTypes: z.array(z.record(z.string(), z.unknown())).optional(),
  teams: z.array(ProjectTeamOutputSchema).optional(),
  defaultTeam: ProjectTeamOutputSchema.optional(),
});

export const ListTeamsOutputSchema = z.object({
  items: z.array(ProjectTeamOutputSchema),
  count: z.number().int().nonnegative(),
});
