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

function hasToJsonMethod(value: object): value is { toJSON(): unknown } {
  return 'toJSON' in value && typeof value.toJSON === 'function';
}

function clonePrefixKeys(
  source: Record<string, unknown>,
  stopKey: string,
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const prevKey in source) {
    if (!Object.hasOwn(source, prevKey)) {
      continue;
    }
    if (prevKey === stopKey) {
      break;
    }
    copy[prevKey] = source[prevKey];
  }
  return copy;
}

function normalizeJsonValue(
  value: unknown,
  seen?: Set<object>,
  skipToJson = false,
  forceClone = false,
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

  if (!skipToJson && hasToJsonMethod(value)) {
    const converted = value.toJSON();
    return normalizeJsonValue(converted, seen, true, converted === value);
  }

  const activeSeen = seen ?? new Set<object>();
  if (activeSeen.has(value)) {
    throw new TypeError('Converting circular structure to JSON');
  }

  activeSeen.add(value);
  try {
    if (Array.isArray(value)) {
      const arr: readonly unknown[] = value;
      const len = arr.length;
      const isPlainArray =
        !forceClone && Object.getPrototypeOf(arr) === Array.prototype;
      let out: unknown[] | null = isPlainArray ? null : new Array<unknown>(len);

      for (let i = 0; i < len; i += 1) {
        const isHole = !(i in arr);
        const rawElement: unknown = isHole ? undefined : arr[i];
        const normalized = isHole
          ? OMIT_JSON_VALUE
          : normalizeJsonValue(rawElement, activeSeen);
        const finalElement = normalized === OMIT_JSON_VALUE ? null : normalized;

        if (out === null) {
          if (isHole || finalElement !== rawElement) {
            out = new Array<unknown>(len);
            for (let j = 0; j < i; j += 1) {
              out[j] = arr[j];
            }
            out[i] = finalElement;
          }
        } else {
          out[i] = finalElement;
        }
      }
      return out ?? arr;
    }

    if (!isPlainRecord(value)) {
      return OMIT_JSON_VALUE;
    }
    const isPlainProto =
      !forceClone && Object.getPrototypeOf(value) === Object.prototype;
    let out: Record<string, unknown> | null = isPlainProto ? null : {};

    for (const key in value) {
      if (!Object.hasOwn(value, key)) {
        continue;
      }
      const propValue = value[key];
      const normalized = normalizeJsonValue(propValue, activeSeen);
      if (normalized === OMIT_JSON_VALUE) {
        if (out === null) {
          out = clonePrefixKeys(value, key);
        }
        continue;
      }
      if (key === '__proto__') {
        if (out === null) {
          out = clonePrefixKeys(value, key);
        }
        Object.defineProperty(out, key, {
          value: normalized,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
      if (out === null) {
        if (normalized !== propValue) {
          out = clonePrefixKeys(value, key);
          out[key] = normalized;
        }
      } else {
        out[key] = normalized;
      }
    }
    return out ?? value;
  } finally {
    activeSeen.delete(value);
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
 *
 * Note: `structuredContent` uses copy-on-write normalization and may share
 * object or array references with `data` when no normalization is needed;
 * callers must not mutate payloads after returning them.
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
 *
 * Note: `structuredContent` uses copy-on-write normalization and may share
 * object or array references with `data` when no normalization is needed;
 * callers must not mutate payloads after returning them.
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
 *
 * Note: `structuredContent` uses copy-on-write normalization and may share
 * object or array references with `value` when no normalization is needed;
 * callers must not mutate payloads after returning them.
 */
export function formatToolResult(
  value: unknown,
  options?: FormatToolResultOptions,
): McpToolResult {
  if (isMcpToolResult(value)) {
    return value;
  }
  const text =
    value === undefined
      ? ''
      : typeof value === 'string'
        ? value
        : (JSON.stringify(value, null, 2) ?? '');
  if (
    options?.includeStructuredContent &&
    isPlainRecord(value) &&
    text.length > 0
  ) {
    const normalized = normalizeJsonValue(value);
    if (isPlainRecord(normalized)) {
      return {
        content: [{ type: 'text', text }],
        structuredContent: normalized,
      };
    }
  }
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
