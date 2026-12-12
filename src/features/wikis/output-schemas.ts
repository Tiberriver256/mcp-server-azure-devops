import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `wikis` toolset.
 */

export const WikiOutputSchema = z.looseObject({
  id: z.string().optional(),
  name: z.string().optional(),
  type: z.union([z.string(), z.number()]).optional(),
  projectId: z.string().optional(),
  repositoryId: z.string().optional(),
  mappedPath: z.string().optional(),
  url: z.string().optional(),
  remoteUrl: z.string().optional(),
});

export const GetWikisOutputSchema = z.object({
  items: z.array(WikiOutputSchema),
  count: z.number().int().nonnegative(),
});

export const GetWikiPageOutputSchema = z.object({
  wikiId: z.string(),
  pagePath: z.string(),
  content: z.string(),
});

export const WikiPageOutputSchema = z.looseObject({
  id: z.number().int().optional(),
  path: z.string().optional(),
  content: z.string().optional(),
  gitItemPath: z.string().optional(),
  url: z.string().optional(),
  remoteUrl: z.string().optional(),
  order: z.number().int().optional(),
  isParentPage: z.boolean().optional(),
});

export const ListWikiPagesOutputSchema = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
  count: z.number().int().nonnegative(),
});
