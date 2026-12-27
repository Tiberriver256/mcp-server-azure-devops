import type { z } from 'zod';
import type { ToolsetName } from '../config/tool-filter.ts';
import type {
  ToolAnnotations,
  ToolDefinition,
} from '../types/tool-definition.ts';
import type { ToolResourceLink } from '../resources/tool-resource-links.ts';
import type { ToolContext } from '../session/azure-devops-session.ts';
import { toJsonSchema, toOutputJsonSchema } from '../utils/to-json-schema.ts';

export type McpTextContentBlock = {
  type: 'text';
  text: string;
};

export type McpContentBlock = McpTextContentBlock | ToolResourceLink;

export type McpToolResult = {
  content: McpTextContentBlock[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export type McpCallToolResult = {
  content: McpContentBlock[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export interface FormatToolResultOptions {
  readonly includeStructuredContent?: boolean;
}

export interface RegisteredTool {
  readonly name: string;
  readonly description: string;
  readonly schema: z.ZodType;
  readonly outputSchema?: z.ZodType;
  readonly readOnly: boolean;
  readonly annotations: ToolAnnotations;
  readonly execute: (
    ctx: ToolContext,
    rawArgs: unknown,
  ) => Promise<McpToolResult>;
  toDefinition(): ToolDefinition;
}

export interface FeatureModule {
  readonly toolset: ToolsetName;
  readonly tools: readonly RegisteredTool[];
}

interface BaseToolSpec<TSchema extends z.ZodType> {
  name: string;
  description: string;
  schema: TSchema;
  outputSchema?: z.ZodType;
  title?: string;
  openWorld?: boolean;
  handler: (ctx: ToolContext, input: z.infer<TSchema>) => Promise<unknown>;
}

export interface ReadOnlyToolSpec<
  TSchema extends z.ZodType,
> extends BaseToolSpec<TSchema> {
  readOnly: true;
  destructive?: never;
  idempotent?: never;
}

export interface WriteToolSpec<
  TSchema extends z.ZodType,
> extends BaseToolSpec<TSchema> {
  readOnly: false;
  destructive: boolean;
  idempotent: boolean;
}

export type DefineToolSpec<TSchema extends z.ZodType> =
  | ReadOnlyToolSpec<TSchema>
  | WriteToolSpec<TSchema>;

const TITLE_ACRONYMS: Readonly<Record<string, string>> = {
  api: 'API',
  id: 'ID',
  ids: 'IDs',
  pr: 'PR',
  prs: 'PRs',
  url: 'URL',
  urls: 'URLs',
  wiql: 'WIQL',
};

/**
 * Convert a snake_case tool name into a crisp Title Case label.
 */
export function formatToolTitle(name: string): string {
  const formatted = name
    .split('_')
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      const lower = segment.toLowerCase();
      return (
        TITLE_ACRONYMS[lower] ?? lower.charAt(0).toUpperCase() + lower.slice(1)
      );
    })
    .join(' ');
  return formatted || name;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const OMIT_JSON_VALUE = Symbol('ado.omitJsonValue');

type ToJsonMethod = (this: object, propKey: string) => unknown;

function isToJsonMethod(fn: unknown): fn is ToJsonMethod {
  return typeof fn === 'function';
}

function unboxPrimitiveWrapper(
  value: object,
): string | number | boolean | bigint | undefined {
  try {
    return String.prototype.valueOf.call(value);
  } catch {
    // Not a String wrapper.
  }
  try {
    return Number.prototype.valueOf.call(value);
  } catch {
    // Not a Number wrapper.
  }
  try {
    return Boolean.prototype.valueOf.call(value);
  } catch {
    // Not a Boolean wrapper.
  }
  try {
    return BigInt.prototype.valueOf.call(value);
  } catch {
    // Not a BigInt wrapper.
  }
  return undefined;
}

function normalizeJsonValue(
  value: unknown,
  seen: Set<object> = new Set(),
  key = '',
  skipToJson = false,
): unknown {
  if (value === null) {
    return null;
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'bigint') {
    throw new TypeError('Do not know how to serialize a BigInt');
  }
  if (typeof value !== 'object') {
    return OMIT_JSON_VALUE;
  }

  if (!skipToJson) {
    const toJson = (value as { toJSON?: unknown }).toJSON;
    if (isToJsonMethod(toJson)) {
      return normalizeJsonValue(toJson.call(value, key), seen, key, true);
    }
  }

  const unboxed = unboxPrimitiveWrapper(value);
  if (unboxed !== undefined) {
    return normalizeJsonValue(unboxed, seen, key, true);
  }

  if (seen.has(value)) {
    throw new TypeError('Converting circular structure to JSON');
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = new Array<unknown>(value.length);
      for (let i = 0; i < value.length; i += 1) {
        const normalized = normalizeJsonValue(value[i], seen, String(i));
        out[i] = normalized === OMIT_JSON_VALUE ? null : normalized;
      }
      return out;
    }

    const out: Record<string, unknown> = {};
    const entries: Array<[string, unknown]> = Object.entries(value);
    for (let i = 0; i < entries.length; i += 1) {
      const [propKey, propValue] = entries[i];
      const normalized = normalizeJsonValue(propValue, seen, propKey);
      if (normalized === OMIT_JSON_VALUE) {
        continue;
      }
      if (propKey === '__proto__') {
        Object.defineProperty(out, propKey, {
          value: normalized,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[propKey] = normalized;
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function normalizeStructuredRecord(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const normalized = normalizeJsonValue(data);
  if (!isPlainRecord(normalized)) {
    throw new Error('MCP structuredContent must serialize to a JSON object');
  }
  return normalized;
}

function isTextContentBlock(item: unknown): item is McpTextContentBlock {
  return (
    typeof item === 'object' &&
    item !== null &&
    'type' in item &&
    item.type === 'text' &&
    'text' in item &&
    typeof item.text === 'string'
  );
}

function isMcpToolResult(value: unknown): value is McpToolResult {
  if (!isPlainRecord(value) || !('content' in value)) {
    return false;
  }
  if (!Array.isArray(value.content) || value.content.length === 0) {
    return false;
  }
  if (
    'isError' in value &&
    value.isError !== undefined &&
    typeof value.isError !== 'boolean'
  ) {
    return false;
  }
  if (
    'structuredContent' in value &&
    value.structuredContent !== undefined &&
    !isPlainRecord(value.structuredContent)
  ) {
    return false;
  }
  return value.content.every(isTextContentBlock);
}

/**
 * Construct a spec-compliant MCP tool result carrying both an object-rooted
 * `structuredContent` payload and a backwards-compatible pretty-printed JSON
 * `content[0].text` block. Pass `textPayload` when `content[0].text` must
 * preserve a legacy wire representation (such as a top-level JSON array)
 * while `structuredContent` emits an object wrapper.
 */
export function jsonToolResult(
  data: Record<string, unknown>,
  textPayload?: unknown,
): McpToolResult {
  const structuredContent = normalizeStructuredRecord(data);
  const textSource =
    textPayload !== undefined ? textPayload : structuredContent;
  const text = JSON.stringify(textSource, null, 2) ?? '';
  return {
    content: [{ type: 'text', text }],
    structuredContent,
  };
}

/**
 * Construct a spec-compliant MCP tool result carrying both an object-rooted
 * `structuredContent` payload and an exact verbatim raw text `content[0].text`
 * block (for example, file contents, wiki markdown, or pipeline logs).
 */
export function textToolResult(
  data: Record<string, unknown>,
  rawText: string,
): McpToolResult {
  const structuredContent = normalizeStructuredRecord(data);
  return {
    content: [{ type: 'text', text: rawText }],
    structuredContent,
  };
}

/**
 * Format any handler return value into a spec-compliant MCP tool result.
 * Strings are returned verbatim; undefined becomes ''; objects/arrays are pretty-printed JSON.
 * When `includeStructuredContent` is true and `value` is a plain object,
 * `structuredContent` is populated with its JSON-normalized object payload.
 */
export function formatToolResult(
  value: unknown,
  options?: FormatToolResultOptions,
): McpToolResult {
  if (isMcpToolResult(value)) {
    return value;
  }
  if (options?.includeStructuredContent && isPlainRecord(value)) {
    const normalized = normalizeJsonValue(value);
    const text = JSON.stringify(normalized, null, 2) ?? '';
    if (isPlainRecord(normalized) && text.length > 0) {
      return {
        content: [{ type: 'text', text }],
        structuredContent: normalized,
      };
    }
    return {
      content: [{ type: 'text', text }],
    };
  }
  const text =
    value === undefined
      ? ''
      : typeof value === 'string'
        ? value
        : (JSON.stringify(value, null, 2) ?? '');
  return {
    content: [{ type: 'text', text }],
  };
}

/**
 * Declaratively define a single MCP tool binding metadata, Zod schema,
 * optional outputSchema, read-only classification, MCP ToolAnnotations,
 * and typed handler in one place so schemas, definitions, and dispatch can never drift.
 *
 * Compile-time Poka-yoke: write tools (`readOnly: false`) MUST explicitly
 * specify `destructive` and `idempotent`; read-only tools (`readOnly: true`)
 * automatically emit `{ readOnlyHint: true, destructiveHint: false, idempotentHint: true }`.
 *
 * JSON Schema conversion is deferred lazily until `toDefinition()` is called
 * (and cached), avoiding eager work for filtered-out tools.
 */
export function defineTool<TSchema extends z.ZodType>(
  spec: DefineToolSpec<TSchema>,
): RegisteredTool {
  let cachedDefinition: ToolDefinition | null = null;
  const annotations: ToolAnnotations = spec.readOnly
    ? {
        title: spec.title ?? formatToolTitle(spec.name),
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: spec.openWorld ?? true,
      }
    : {
        title: spec.title ?? formatToolTitle(spec.name),
        readOnlyHint: false,
        destructiveHint: spec.destructive,
        idempotentHint: spec.idempotent,
        openWorldHint: spec.openWorld ?? true,
      };

  return {
    name: spec.name,
    description: spec.description,
    schema: spec.schema,
    ...(spec.outputSchema ? { outputSchema: spec.outputSchema } : {}),
    readOnly: spec.readOnly,
    annotations,
    async execute(ctx: ToolContext, rawArgs: unknown): Promise<McpToolResult> {
      const parsed = spec.schema.parse(rawArgs ?? {});
      const result = await spec.handler(ctx, parsed);
      return formatToolResult(result, {
        includeStructuredContent: spec.outputSchema !== undefined,
      });
    },
    toDefinition(): ToolDefinition {
      if (!cachedDefinition) {
        const outputSchema = spec.outputSchema
          ? toOutputJsonSchema(spec.outputSchema)
          : undefined;
        cachedDefinition = {
          name: spec.name,
          title: annotations.title,
          description: spec.description,
          inputSchema: toJsonSchema(spec.schema),
          ...(outputSchema ? { outputSchema } : {}),
          readOnly: spec.readOnly,
          annotations,
        };
      }
      return cachedDefinition;
    },
  };
}
