import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `search` toolset.
 */

export const SearchCodeOutputSchema = z.looseObject({
  count: z.number().int().nonnegative(),
  results: z.array(z.record(z.string(), z.unknown())),
  infoCode: z.number().nullable().optional(),
  facets: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const SearchWikiOutputSchema = z.looseObject({
  count: z.number().int().nonnegative(),
  results: z.array(z.record(z.string(), z.unknown())),
  infoCode: z.number().nullable().optional(),
  facets: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const SearchWorkItemsOutputSchema = z.looseObject({
  count: z.number().int().nonnegative(),
  results: z.array(z.record(z.string(), z.unknown())),
  infoCode: z.number().nullable().optional(),
  facets: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const SearchCommitsOutputSchema = z.looseObject({
  count: z.number().int().nonnegative(),
  results: z.array(z.record(z.string(), z.unknown())).optional(),
  value: z.array(z.record(z.string(), z.unknown())).optional(),
  infoCode: z.number().nullable().optional(),
  facets: z.record(z.string(), z.unknown()).nullable().optional(),
});
