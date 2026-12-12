import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `users` toolset.
 */

export const GetMeOutputSchema = z.looseObject({
  id: z.string(),
  displayName: z.string(),
  email: z.string(),
});
