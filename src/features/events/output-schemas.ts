import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `events` toolset.
 */

export const EventTypeDescriptorOutputSchema = z.looseObject({
  name: z.string(),
  description: z.string().optional(),
  deliveryModes: z.array(z.string()).optional(),
});

export const ListEventTypesOutputSchema = z.looseObject({
  resultType: z.string(),
  events: z.array(EventTypeDescriptorOutputSchema),
});

export const PollEventsOutputSchema = z.looseObject({
  resultType: z.string(),
  events: z.array(z.record(z.string(), z.unknown())),
  cursor: z.string().nullable(),
  truncated: z.boolean(),
  hasMore: z.boolean(),
  nextPollMs: z.number().optional(),
});
