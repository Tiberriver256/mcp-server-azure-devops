/**
 * Pure-core dynamic JSON Schema synthesizer for Azure DevOps work item tools.
 *
 * Builds a deterministic, process-aware Draft-07 JSON Schema catalog from live
 * project `WorkItemType[]` and optional `WorkItemField[]` metadata, and applies
 * it non-mutatingly to work item tool `outputSchema` definitions in `tools/list`.
 */

import {
  CORE_WORK_ITEM_FIELDS,
  extractWorkItemTypeMetadata,
  isInternalHiddenField,
  parseXmlFormLayout,
} from './form-layout.ts';
import type {
  ParsedWorkItemFormLayout,
  WorkItemTypeInput,
} from './form-layout.ts';

export const DEFAULT_MAX_DYNAMIC_FIELDS = 120;
const MAX_TITLE_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 240;
const MAX_EXAMPLES = 12;
const MAX_EXAMPLE_LENGTH = 80;
const MAX_TYPES_IN_DESCRIPTION = 6;

const FORBIDDEN_SCHEMA_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export type DynamicJsonSchemaType =
  | readonly ['number', 'null']
  | readonly ['boolean', 'null']
  | readonly ['object', 'string', 'null']
  | readonly ['string', 'null'];

export interface DynamicWorkItemTypeInput extends WorkItemTypeInput {
  readonly isDisabled?: boolean;
}

export interface WorkItemFieldDefinitionInput {
  readonly referenceName?: string;
  readonly name?: string;
  readonly type?: number | string;
  readonly isIdentity?: boolean;
  readonly description?: string;
}

export interface DynamicFieldJsonSchema {
  readonly title: string;
  readonly description: string;
  readonly type?: DynamicJsonSchemaType;
  readonly examples?: readonly string[];
}

export interface DynamicWorkItemFieldEntry {
  readonly referenceName: string;
  readonly title: string;
  readonly description: string;
  readonly type?: DynamicJsonSchemaType;
  readonly examples?: readonly string[];
  readonly workItemTypes: readonly string[];
  readonly isCore: boolean;
}

export interface PrewarmedFormLayoutEntry {
  readonly workItemTypeName: string;
  readonly layout: ParsedWorkItemFormLayout;
}

export interface ProjectWorkItemFieldCatalog {
  readonly projectId: string;
  readonly workItemTypeNames: readonly string[];
  readonly fields: readonly DynamicWorkItemFieldEntry[];
  readonly totalVisibleFieldCount: number;
  readonly truncated: boolean;
  readonly formLayouts: readonly PrewarmedFormLayoutEntry[];
}

export interface BuildProjectWorkItemFieldCatalogParams {
  readonly projectId: string;
  readonly workItemTypes: readonly DynamicWorkItemTypeInput[];
  readonly fieldDefinitions?: readonly WorkItemFieldDefinitionInput[];
  readonly maxFields?: number;
}

export interface McpListedToolLike {
  readonly name: string;
  readonly outputSchema?: Record<string, unknown> | undefined;
  readonly [key: string]: unknown;
}

const TARGET_FIELD_PATHS: Readonly<Record<string, readonly string[]>> = {
  get_work_item: ['properties', 'fields'],
  create_work_item: ['properties', 'fields'],
  update_work_item: ['properties', 'fields'],
  list_work_items: ['properties', 'items', 'items', 'properties', 'fields'],
  get_work_items_batch: [
    'properties',
    'items',
    'items',
    'properties',
    'fields',
  ],
  update_work_items_batch: [
    'properties',
    'results',
    'items',
    'properties',
    'workItem',
    'properties',
    'fields',
  ],
};

export const DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES: ReadonlySet<string> = new Set(
  Object.keys(TARGET_FIELD_PATHS),
);

const CORE_FIELD_ORDER_LOWER = new Map<string, number>(
  CORE_WORK_ITEM_FIELDS.map((field, idx) => [field.toLowerCase(), idx]),
);

const CORE_FALLBACK_TYPES_LOWER: ReadonlyMap<string, DynamicJsonSchemaType> =
  new Map<string, DynamicJsonSchemaType>([
    ['system.id', ['number', 'null']],
    ['system.teamproject', ['string', 'null']],
    ['system.workitemtype', ['string', 'null']],
    ['system.title', ['string', 'null']],
    ['system.state', ['string', 'null']],
    ['system.assignedto', ['object', 'string', 'null']],
    ['system.areapath', ['string', 'null']],
    ['system.iterationpath', ['string', 'null']],
    ['system.reason', ['string', 'null']],
    ['system.tags', ['string', 'null']],
    ['system.createddate', ['string', 'null']],
    ['system.createdby', ['object', 'string', 'null']],
    ['system.changeddate', ['string', 'null']],
    ['system.changedby', ['object', 'string', 'null']],
  ]);

const CORE_FALLBACK_TITLES_LOWER: ReadonlyMap<string, string> = new Map<
  string,
  string
>([
  ['system.id', 'ID'],
  ['system.teamproject', 'Team Project'],
  ['system.workitemtype', 'Work Item Type'],
  ['system.title', 'Title'],
  ['system.state', 'State'],
  ['system.assignedto', 'Assigned To'],
  ['system.areapath', 'Area Path'],
  ['system.iterationpath', 'Iteration Path'],
  ['system.reason', 'Reason'],
  ['system.tags', 'Tags'],
  ['system.createddate', 'Created Date'],
  ['system.createdby', 'Created By'],
  ['system.changeddate', 'Changed Date'],
  ['system.changedby', 'Changed By'],
]);

function sanitizeText(raw: string, maxLength: number): string {
  let out = '';
  let prevWasSpace = true;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 32 || code === 127) {
      if (!prevWasSpace) {
        out += ' ';
        prevWasSpace = true;
      }
    } else {
      out += raw[i];
      prevWasSpace = false;
    }
  }
  const collapsed = out.trimEnd();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLength - 3).trimEnd()}...`;
}

function compareAsciiLower(a: string, b: string): number {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  if (al < bl) {
    return -1;
  }
  if (al > bl) {
    return 1;
  }
  return 0;
}

/**
 * Map an Azure DevOps `WorkItemField.type` (numeric enum or string name) to a
 * safe Draft-07 JSON Schema `type` union that never falsely rejects valid live
 * Azure DevOps payloads.
 */
export function mapAzureDevOpsFieldType(
  rawType: number | string | undefined,
): DynamicJsonSchemaType | undefined {
  if (typeof rawType === 'number') {
    switch (rawType) {
      case 1: // Integer
      case 7: // Double
      case 12: // PicklistInteger
      case 13: // PicklistDouble
        return ['number', 'null'];
      case 9: // Boolean
        return ['boolean', 'null'];
      case 10: // Identity
        return ['object', 'string', 'null'];
      case 0: // String
      case 2: // DateTime
      case 3: // PlainText
      case 4: // Html
      case 5: // TreePath
      case 6: // History
      case 8: // Guid
      case 11: // PicklistString
        return ['string', 'null'];
      default:
        return undefined;
    }
  }
  if (typeof rawType === 'string') {
    switch (rawType.trim().toLowerCase()) {
      case 'integer':
      case 'double':
      case 'picklistinteger':
      case 'picklistdouble':
        return ['number', 'null'];
      case 'boolean':
        return ['boolean', 'null'];
      case 'identity':
        return ['object', 'string', 'null'];
      case 'string':
      case 'datetime':
      case 'plaintext':
      case 'html':
      case 'treepath':
      case 'history':
      case 'guid':
      case 'pickliststring':
        return ['string', 'null'];
      default:
        return undefined;
    }
  }
  return undefined;
}

interface FieldAccumulator {
  referenceName: string;
  title?: string;
  helpText?: string;
  readonly workItemTypes: Set<string>;
  readonly examples: Set<string>;
  readonly isCore: boolean;
}

function buildFieldDescription(
  workItemTypes: readonly string[],
  helpText: string | undefined,
  isCore: boolean,
): string {
  const parts: string[] = [];
  if (workItemTypes.length > 0) {
    const shown = workItemTypes.slice(0, MAX_TYPES_IN_DESCRIPTION);
    const remaining = workItemTypes.length - shown.length;
    const suffix = remaining > 0 ? ` (+${remaining} more)` : '';
    parts.push(`Shown on: ${shown.join(', ')}${suffix}.`);
  } else if (isCore) {
    parts.push('Core work item field.');
  }
  if (helpText) {
    parts.push(helpText);
  }
  return sanitizeText(parts.join(' '), MAX_DESCRIPTION_LENGTH);
}

/**
 * Build a deterministic, bounded catalog of process-aware work item fields
 * from project `WorkItemType[]` and optional `WorkItemField[]` definitions.
 */
export function buildProjectWorkItemFieldCatalog(
  params: BuildProjectWorkItemFieldCatalogParams,
): ProjectWorkItemFieldCatalog {
  const projectId = params.projectId.trim();
  const maxFields =
    typeof params.maxFields === 'number' &&
    Number.isInteger(params.maxFields) &&
    params.maxFields > 0
      ? params.maxFields
      : DEFAULT_MAX_DYNAMIC_FIELDS;

  const activeTypes = params.workItemTypes
    .filter((wit) => wit.isDisabled !== true)
    .sort((a, b) => {
      const aName = (a.name ?? '').trim();
      const bName = (b.name ?? '').trim();
      const aLower = aName.toLowerCase();
      const bLower = bName.toLowerCase();
      if (aLower !== bLower) {
        return aLower < bLower ? -1 : 1;
      }
      if (aName !== bName) {
        return aName < bName ? -1 : 1;
      }
      return 0;
    });
  if (activeTypes.length === 0) {
    return {
      projectId,
      workItemTypeNames: [],
      fields: [],
      totalVisibleFieldCount: 0,
      truncated: false,
      formLayouts: [],
    };
  }

  const fieldDefsByLower = new Map<string, WorkItemFieldDefinitionInput>();
  for (const def of params.fieldDefinitions ?? []) {
    const refName = def.referenceName?.trim();
    if (!refName) {
      continue;
    }
    const lower = refName.toLowerCase();
    if (!fieldDefsByLower.has(lower)) {
      fieldDefsByLower.set(lower, def);
    }
  }

  const workItemTypeNames: string[] = [];
  const canonicalTypeNameByLower = new Map<string, string>();
  const formLayouts: PrewarmedFormLayoutEntry[] = [];
  const accumulators = new Map<string, FieldAccumulator>();

  const ensureAccumulator = (
    referenceName: string,
    isCore: boolean,
  ): FieldAccumulator => {
    const lower = referenceName.toLowerCase();
    const existing = accumulators.get(lower);
    if (existing) {
      return existing;
    }
    const created: FieldAccumulator = {
      referenceName,
      workItemTypes: new Set<string>(),
      examples: new Set<string>(),
      isCore,
    };
    accumulators.set(lower, created);
    return created;
  };

  for (const wit of activeTypes) {
    const layout = parseXmlFormLayout(wit.xmlForm);
    const metadata = extractWorkItemTypeMetadata(wit);
    let typeName = metadata.name;

    if (typeName.length > 0) {
      const typeLower = typeName.toLowerCase();
      const existingCanonical = canonicalTypeNameByLower.get(typeLower);
      if (existingCanonical) {
        typeName = existingCanonical;
      } else {
        canonicalTypeNameByLower.set(typeLower, typeName);
        workItemTypeNames.push(typeName);
        formLayouts.push({ workItemTypeName: typeName, layout });
      }
    }

    for (const field of metadata.fields) {
      const refName = field.referenceName.trim();
      const lower = refName.toLowerCase();
      if (FORBIDDEN_SCHEMA_KEYS.has(lower) || isInternalHiddenField(refName)) {
        continue;
      }

      const isCore = CORE_FIELD_ORDER_LOWER.has(lower);
      if (!field.visibleOnForm && !isCore) {
        continue;
      }

      const acc = ensureAccumulator(refName, isCore);
      if (field.visibleOnForm && typeName.length > 0) {
        acc.workItemTypes.add(typeName);
      }
      if (
        !acc.title &&
        field.name.trim().length > 0 &&
        field.name !== refName
      ) {
        acc.title = field.name.trim();
      }
      if (!acc.helpText && field.helpText) {
        acc.helpText = field.helpText;
      }
      if (field.allowedValues) {
        for (const rawVal of field.allowedValues) {
          if (acc.examples.size >= MAX_EXAMPLES) {
            break;
          }
          const sanitizedVal = sanitizeText(rawVal, MAX_EXAMPLE_LENGTH);
          if (sanitizedVal.length > 0) {
            acc.examples.add(sanitizedVal);
          }
        }
      }
    }
  }

  for (const coreRef of CORE_WORK_ITEM_FIELDS) {
    ensureAccumulator(coreRef, true);
  }

  const allEntries: DynamicWorkItemFieldEntry[] = [];
  for (const [lower, acc] of accumulators.entries()) {
    const def = fieldDefsByLower.get(lower);
    const canonicalRef = def?.referenceName?.trim() || acc.referenceName;
    const rawTitle =
      def?.name?.trim() ||
      acc.title ||
      CORE_FALLBACK_TITLES_LOWER.get(lower) ||
      canonicalRef;
    const title = sanitizeText(rawTitle, MAX_TITLE_LENGTH);
    const rawHelpText = acc.helpText ?? def?.description?.trim();
    const sortedTypes = [...acc.workItemTypes].sort(compareAsciiLower);
    const description = buildFieldDescription(
      sortedTypes,
      rawHelpText,
      acc.isCore,
    );
    const mappedType: DynamicJsonSchemaType | undefined =
      def?.isIdentity === true
        ? ['object', 'string', 'null']
        : (mapAzureDevOpsFieldType(def?.type) ??
          CORE_FALLBACK_TYPES_LOWER.get(lower));
    const examples =
      acc.examples.size > 0
        ? [...acc.examples].sort(compareAsciiLower)
        : undefined;

    allEntries.push({
      referenceName: canonicalRef,
      title,
      description,
      ...(mappedType ? { type: mappedType } : {}),
      ...(examples ? { examples } : {}),
      workItemTypes: sortedTypes,
      isCore: acc.isCore,
    });
  }

  allEntries.sort((a, b) => {
    const coreA = CORE_FIELD_ORDER_LOWER.get(a.referenceName.toLowerCase());
    const coreB = CORE_FIELD_ORDER_LOWER.get(b.referenceName.toLowerCase());
    if (coreA !== undefined && coreB !== undefined) {
      return coreA - coreB;
    }
    if (coreA !== undefined) {
      return -1;
    }
    if (coreB !== undefined) {
      return 1;
    }
    if (b.workItemTypes.length !== a.workItemTypes.length) {
      return b.workItemTypes.length - a.workItemTypes.length;
    }
    return compareAsciiLower(a.referenceName, b.referenceName);
  });

  const totalVisibleFieldCount = allEntries.length;
  const truncated = totalVisibleFieldCount > maxFields;
  const fields = truncated ? allEntries.slice(0, maxFields) : allEntries;

  return {
    projectId,
    workItemTypeNames: [...workItemTypeNames].sort(compareAsciiLower),
    fields,
    totalVisibleFieldCount,
    truncated,
    formLayouts,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildDynamicFieldsSchema(
  catalog: ProjectWorkItemFieldCatalog,
): Record<string, unknown> {
  const properties: Record<string, DynamicFieldJsonSchema> = {};
  for (const field of catalog.fields) {
    const schema: {
      title: string;
      description: string;
      type?: DynamicJsonSchemaType;
      examples?: readonly string[];
    } = {
      title: field.title,
      description: field.description,
    };
    if (field.type) {
      schema.type = field.type;
    }
    if (field.examples) {
      schema.examples = field.examples;
    }
    Object.defineProperty(properties, field.referenceName, {
      value: schema,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  const typeCount = catalog.workItemTypeNames.length;
  const projectLabel = catalog.projectId
    ? `project "${sanitizeText(catalog.projectId, MAX_TITLE_LENGTH)}"`
    : 'the active project';
  const typeSummary =
    typeCount === 1
      ? '1 active work item type'
      : `${typeCount} active work item types`;

  return {
    type: ['object', 'null'],
    description: `Process-aware work item fields for ${projectLabel} (${typeSummary}). Additional hidden or cross-project fields are allowed.`,
    properties,
    additionalProperties: true,
  };
}

function replaceAtPath(
  root: Record<string, unknown>,
  path: readonly string[],
  replacement: Record<string, unknown>,
  depth = 0,
): Record<string, unknown> | undefined {
  const key = path[depth];
  if (key === undefined || !Object.hasOwn(root, key)) {
    return undefined;
  }
  const current = root[key];
  if (!isPlainRecord(current)) {
    return undefined;
  }
  if (depth === path.length - 1) {
    return {
      ...root,
      [key]: replacement,
    };
  }
  const updatedChild = replaceAtPath(current, path, replacement, depth + 1);
  if (!updatedChild) {
    return undefined;
  }
  return {
    ...root,
    [key]: updatedChild,
  };
}

/**
 * Non-mutatingly enrich work item `fields` JSON Schemas on supported work-item
 * tools using a synthesized project field catalog. Untouched tools retain their
 * exact object references.
 */
export function applyDynamicWorkItemOutputSchemas<T extends McpListedToolLike>(
  tools: readonly T[],
  catalog: ProjectWorkItemFieldCatalog,
): T[] {
  if (catalog.fields.length === 0) {
    return [...tools];
  }

  const fieldsSchema = buildDynamicFieldsSchema(catalog);
  return tools.map((tool) => {
    const path = TARGET_FIELD_PATHS[tool.name];
    if (!path || !tool.outputSchema) {
      return tool;
    }
    const updatedSchema = replaceAtPath(tool.outputSchema, path, fieldsSchema);
    if (!updatedSchema) {
      return tool;
    }
    return {
      ...tool,
      outputSchema: updatedSchema,
    };
  });
}
