import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `organizations` toolset.
 */

export const OrganizationOutputSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  url: z.string(),
});

export const ListOrganizationsOutputSchema = z.object({
  items: z.array(OrganizationOutputSchema),
  count: z.number().int().nonnegative(),
});
