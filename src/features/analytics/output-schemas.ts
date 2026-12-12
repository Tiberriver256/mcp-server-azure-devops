import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `analytics` toolset.
 */

export const GetAnalyticsSchemaOutputSchema = z.looseObject({
  entitySet: z.string().optional(),
  entitySets: z.array(z.record(z.string(), z.unknown())).optional(),
  properties: z.array(z.record(z.string(), z.unknown())).optional(),
  navigationProperties: z.array(z.record(z.string(), z.unknown())).optional(),
  apiVersion: z.string().optional(),
});

export const QueryAnalyticsOutputSchema = z.looseObject({
  entitySet: z.string().optional(),
  apiVersion: z.string().optional(),
  value: z.array(z.record(z.string(), z.unknown())).optional(),
  count: z.number().int().nonnegative().optional(),
  nextLink: z.string().nullable().optional(),
  truncated: z.boolean().optional(),
  warnings: z.array(z.string()).optional(),
});

export const GetAnalyticsMetricsOutputSchema = z.looseObject({
  preset: z.string().optional(),
  entitySet: z.string().optional(),
  apiVersion: z.string().optional(),
  summary: z.record(z.string(), z.unknown()).optional(),
  rows: z.array(z.record(z.string(), z.unknown())).optional(),
  value: z.array(z.record(z.string(), z.unknown())).optional(),
  warnings: z.array(z.string()).optional(),
});
