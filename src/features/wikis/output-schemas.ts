import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `wikis` toolset.
 */

export const WikiOutputSchema = z.looseObject({
  id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  type: z.union([z.string(), z.number()]).nullable().optional(),
  projectId: z.string().nullable().optional(),
  repositoryId: z.string().nullable().optional(),
  mappedPath: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  remoteUrl: z.string().nullable().optional(),
});

export const GetWikisOutputSchema = z.object({
  items: z.array(WikiOutputSchema),
  count: z.number().int().nonnegative(),
});

export const GetWikiPageOutputSchema = z.object({
  wikiId: z.string(),
  pagePath: z.string(),
  content: z.string(),
  version: z.string().optional(),
});

export const WikiPageOutputSchema = z.looseObject({
  id: z.number().int().nullable().optional(),
  path: z.string().nullable().optional(),
  content: z.string().nullable().optional(),
  gitItemPath: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  remoteUrl: z.string().nullable().optional(),
  order: z.number().int().nullable().optional(),
  isParentPage: z.boolean().nullable().optional(),
});

export const ListWikiPagesOutputSchema = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
  count: z.number().int().nonnegative(),
  hasMore: z.boolean().optional(),
  continuationToken: z.string().nullable().optional(),
});
