import { z } from 'zod';

const schemaCache = new WeakMap<z.ZodType, Record<string, unknown>>();

/**
 * Convert a Zod schema to JSON Schema draft-07 for MCP tool input definitions.
 * Uses `io: 'input'` so optional fields with `.default(...)` remain optional
 * in the advertised `inputSchema.required` array.
 *
 * Results are memoized per Zod schema instance in a WeakMap so repeated schema
 * listings (for example `listCanonicalEventDescriptors`) avoid re-traversing
 * the Zod AST while allowing GC when dynamic schemas are discarded.
 */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const cached = schemaCache.get(schema);
  if (cached) {
    return cached;
  }
  const converted = z.toJSONSchema(schema, {
    target: 'draft-07',
    io: 'input',
  }) as Record<string, unknown>;
  schemaCache.set(schema, converted);
  return converted;
}
