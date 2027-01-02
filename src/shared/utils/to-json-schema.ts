import { z } from 'zod';

const inputSchemaCache = new WeakMap<z.ZodType, Record<string, unknown>>();
const outputSchemaCache = new WeakMap<z.ZodType, Record<string, unknown>>();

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
  const cached = inputSchemaCache.get(schema);
  if (cached) {
    return cached;
  }
  const converted = z.toJSONSchema(schema, {
    target: 'draft-07',
    io: 'input',
  }) as Record<string, unknown>;
  inputSchemaCache.set(schema, converted);
  return converted;
}

/**
 * Convert a Zod schema to an object-rooted JSON Schema draft-07 for MCP
 * `outputSchema` definitions (MCP 2025-06-18). Uses `io: 'output'` so output
 * shapes match the serialized `structuredContent` payload and fails fast when
 * the root schema is not a JSON object.
 */
export function toOutputJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const cached = outputSchemaCache.get(schema);
  if (cached) {
    return cached;
  }
  const converted = z.toJSONSchema(schema, {
    target: 'draft-07',
    io: 'output',
  }) as Record<string, unknown>;
  if (converted['type'] !== 'object') {
    throw new Error(
      `MCP outputSchema must be an object-rooted JSON Schema (received type: ${String(converted['type'])})`,
    );
  }
  outputSchemaCache.set(schema, converted);
  return converted;
}
