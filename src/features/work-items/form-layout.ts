/**
 * Pure-core Azure DevOps work item form layout (`xmlForm`) parser and field projector.
 *
 * Parses `WorkItemType.xmlForm` (`<FORM><WebLayout>...</WebLayout><Layout>...</Layout></FORM>`)
 * returned by `GET /{project}/_apis/wit/workitemtypes/{type}` on Azure DevOps Services
 * and Azure DevOps Server 2019–2022 to separate user-visible form fields from hidden
 * and internal system fields (`WEF_*`, `System.Watermark`, etc.).
 */

export interface WorkItemTypeFieldInput {
  readonly referenceName?: string | null;
  readonly name?: string | null;
  readonly alwaysRequired?: boolean | null;
  readonly helpText?: string | null;
  readonly defaultValue?: unknown;
  readonly allowedValues?: readonly string[] | null;
}

export interface WorkItemTypeInput {
  readonly name?: string;
  readonly referenceName?: string;
  readonly description?: string;
  readonly xmlForm?: string;
  readonly fieldInstances?: readonly WorkItemTypeFieldInput[];
  readonly fields?: readonly WorkItemTypeFieldInput[];
}

export interface WorkItemTypeFieldMetadata {
  readonly referenceName: string;
  readonly name: string;
  readonly alwaysRequired: boolean;
  readonly visibleOnForm: boolean;
  readonly helpText?: string;
  readonly defaultValue?: unknown;
  readonly allowedValues?: readonly string[];
}

export interface ParsedWorkItemFormLayout {
  readonly visibleFieldNames: readonly string[];
  readonly hiddenControlFieldNames: readonly string[];
  readonly hasXmlForm: boolean;
}

export interface WorkItemTypeMetadata {
  readonly name: string;
  readonly referenceName?: string;
  readonly description?: string;
  readonly visibleFields: readonly string[];
  readonly requiredFields: readonly string[];
  readonly hiddenFields: readonly string[];
  readonly fields: readonly WorkItemTypeFieldMetadata[];
}

export interface ProjectWorkItemFieldsOptions {
  readonly includeHiddenFields?: boolean;
  readonly fields?: readonly string[];
}

export interface ProjectedWorkItemFields {
  readonly fields: Record<string, unknown>;
  readonly hiddenFieldCount: number;
  readonly hiddenFieldNames: string[];
}

/**
 * Core identity and workflow fields retained when projecting a work item
 * unless explicitly hidden in the work item type form layout.
 */
export const CORE_WORK_ITEM_FIELDS: readonly string[] = [
  'System.Id',
  'System.TeamProject',
  'System.WorkItemType',
  'System.Title',
  'System.State',
  'System.AssignedTo',
  'System.AreaPath',
  'System.IterationPath',
  'System.Reason',
  'System.Tags',
  'System.CreatedDate',
  'System.CreatedBy',
  'System.ChangedDate',
  'System.ChangedBy',
];

const CORE_WORK_ITEM_FIELDS_LOWER: ReadonlySet<string> = new Set(
  CORE_WORK_ITEM_FIELDS.map((field) => field.toLowerCase()),
);

/**
 * Internal plumbing fields hidden during default projection and fallback
 * when `xmlForm` is absent or empty.
 */
export const INTERNAL_HIDDEN_FIELDS: readonly string[] = [
  'System.Watermark',
  'System.PersonId',
  'System.AuthorizedAs',
  'System.AuthorizedDate',
  'System.AreaId',
  'System.IterationId',
  'System.NodeName',
  'System.RevisedDate',
  'System.IsDeleted',
];

const INTERNAL_HIDDEN_FIELDS_LOWER: ReadonlySet<string> = new Set(
  INTERNAL_HIDDEN_FIELDS.map((field) => field.toLowerCase()),
);

const XML_ENTITY_RE = /&(#(?:x|X)[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g;
const XML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const WEB_LAYOUT_RE =
  /<(?:[A-Za-z_][\w.-]*:)?WebLayout\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?WebLayout>/i;

function isXmlNameStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
  );
}

function isXmlNameChar(code: number): boolean {
  return (
    isXmlNameStart(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 46
  );
}

function isXmlAttrNameChar(code: number): boolean {
  return isXmlNameChar(code) || code === 58;
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function decodeXmlEntities(value: string): string {
  if (!value.includes('&')) {
    return value;
  }
  return value.replace(XML_ENTITY_RE, (match, entity: string) => {
    switch (entity) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'amp':
        return '&';
      default: {
        const isHex = entity.startsWith('#x') || entity.startsWith('#X');
        const codePoint = Number.parseInt(
          isHex ? entity.slice(2) : entity.slice(1),
          isHex ? 16 : 10,
        );
        if (
          Number.isInteger(codePoint) &&
          codePoint >= 0 &&
          codePoint <= 0x10ffff
        ) {
          return String.fromCodePoint(codePoint);
        }
        return match;
      }
    }
  });
}

function stripXmlComments(xml: string): string {
  if (!xml.includes('<!--')) {
    return xml;
  }
  let result = xml;
  let previous: string;
  do {
    previous = result;
    result = result.replace(XML_COMMENT_RE, '');
  } while (result !== previous);
  return result;
}

function findTagEnd(xml: string, startIndex: number): number {
  let quote = 0;
  const len = xml.length;
  for (let i = startIndex; i < len; i += 1) {
    const code = xml.charCodeAt(i);
    if (quote !== 0) {
      if (code === quote) {
        quote = 0;
      }
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 62) {
      return i;
    }
  }
  return -1;
}

function scanControlAttributes(
  xml: string,
  start: number,
  end: number,
  needFieldName: boolean,
): { fieldName: string; isExplicitlyHidden: boolean } {
  let fieldName = '';
  let isExplicitlyHidden = false;
  let i = start;
  while (i < end) {
    while (i < end && isWhitespace(xml.charCodeAt(i))) {
      i += 1;
    }
    if (i >= end) {
      break;
    }
    if (!isXmlNameStart(xml.charCodeAt(i))) {
      i += 1;
      continue;
    }
    const nameStart = i;
    i += 1;
    while (i < end && isXmlAttrNameChar(xml.charCodeAt(i))) {
      i += 1;
    }
    const nameEnd = i;
    while (i < end && isWhitespace(xml.charCodeAt(i))) {
      i += 1;
    }
    if (i >= end || xml.charCodeAt(i) !== 61) {
      continue;
    }
    i += 1;
    while (i < end && isWhitespace(xml.charCodeAt(i))) {
      i += 1;
    }
    const quote = xml.charCodeAt(i);
    if (quote !== 34 && quote !== 39) {
      continue;
    }
    const valStart = i + 1;
    const valEnd = xml.indexOf(quote === 34 ? '"' : "'", valStart);
    const nameLen = nameEnd - nameStart;
    if (needFieldName && nameLen === 9) {
      if (xml.slice(nameStart, nameEnd).toLowerCase() === 'fieldname') {
        fieldName = decodeXmlEntities(xml.slice(valStart, valEnd)).trim();
      }
    } else if (nameLen === 7) {
      if (xml.slice(nameStart, nameEnd).toLowerCase() === 'visible') {
        isExplicitlyHidden =
          decodeXmlEntities(xml.slice(valStart, valEnd))
            .trim()
            .toLowerCase() === 'false';
      }
    }
    i = valEnd + 1;
  }
  return { fieldName, isExplicitlyHidden };
}

function scanControlFields(xml: string): ParsedWorkItemFormLayout {
  const visibleFieldNames: string[] = [];
  const visibleSeenLower = new Set<string>();
  const hiddenControlByLower = new Map<string, string>();
  const hiddenContainerStack: Array<{ readonly tag: string; depth: number }> =
    [];

  const len = xml.length;
  let pos = 0;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1 || lt + 1 >= len) {
      break;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const cdataEnd = xml.indexOf(']]>', lt + 9);
      if (cdataEnd === -1) {
        break;
      }
      pos = cdataEnd + 3;
      continue;
    }

    const first = xml.charCodeAt(lt + 1);
    if (first === 63 || first === 33) {
      const end = findTagEnd(xml, lt + 2);
      if (end === -1) {
        break;
      }
      pos = end + 1;
      continue;
    }

    const isClose = first === 47;
    const nameStart = isClose ? lt + 2 : lt + 1;
    if (nameStart >= len || !isXmlNameStart(xml.charCodeAt(nameStart))) {
      pos = lt + 1;
      continue;
    }

    let i = nameStart + 1;
    let colonPos = -1;
    while (i < len) {
      const code = xml.charCodeAt(i);
      if (code === 58 && colonPos === -1) {
        colonPos = i;
        i += 1;
      } else if (isXmlNameChar(code)) {
        i += 1;
      } else {
        break;
      }
    }
    const nameEnd = i;
    const localStart = colonPos !== -1 ? colonPos + 1 : nameStart;

    if (isClose) {
      const closeEnd = xml.indexOf('>', nameEnd);
      if (closeEnd === -1) {
        break;
      }
      if (hiddenContainerStack.length > 0) {
        const localTagLower = xml.slice(localStart, nameEnd).toLowerCase();
        const top = hiddenContainerStack[hiddenContainerStack.length - 1];
        if (top.tag === localTagLower) {
          top.depth -= 1;
          if (top.depth === 0) {
            hiddenContainerStack.pop();
          }
        }
      }
      pos = closeEnd + 1;
      continue;
    }

    const tagEnd = findTagEnd(xml, nameEnd);
    if (tagEnd === -1) {
      break;
    }

    let attrEnd = tagEnd;
    while (attrEnd > nameEnd && isWhitespace(xml.charCodeAt(attrEnd - 1))) {
      attrEnd -= 1;
    }
    const isSelfClosing =
      attrEnd > nameEnd && xml.charCodeAt(attrEnd - 1) === 47;
    if (isSelfClosing) {
      attrEnd -= 1;
    }

    const localLen = nameEnd - localStart;
    const isControl =
      localLen === 7 &&
      xml.slice(localStart, nameEnd).toLowerCase() === 'control';
    if (isControl) {
      if (nameEnd < attrEnd) {
        const { fieldName, isExplicitlyHidden } = scanControlAttributes(
          xml,
          nameEnd,
          attrEnd,
          true,
        );
        if (fieldName.length > 0) {
          const lower = fieldName.toLowerCase();
          const hidden = isExplicitlyHidden || hiddenContainerStack.length > 0;
          if (hidden) {
            if (
              !visibleSeenLower.has(lower) &&
              !hiddenControlByLower.has(lower)
            ) {
              hiddenControlByLower.set(lower, fieldName);
            }
          } else if (!visibleSeenLower.has(lower)) {
            visibleSeenLower.add(lower);
            hiddenControlByLower.delete(lower);
            visibleFieldNames.push(fieldName);
          }
        }
      }
    } else if (!isSelfClosing) {
      const localTagLower = xml.slice(localStart, nameEnd).toLowerCase();
      if (
        hiddenContainerStack.length > 0 &&
        hiddenContainerStack[hiddenContainerStack.length - 1].tag ===
          localTagLower
      ) {
        hiddenContainerStack[hiddenContainerStack.length - 1].depth += 1;
      } else if (nameEnd < attrEnd) {
        const { isExplicitlyHidden } = scanControlAttributes(
          xml,
          nameEnd,
          attrEnd,
          false,
        );
        if (isExplicitlyHidden) {
          hiddenContainerStack.push({ tag: localTagLower, depth: 1 });
        }
      }
    }

    pos = tagEnd + 1;
  }

  const hiddenControlFieldNames = [...hiddenControlByLower.values()];
  return {
    visibleFieldNames,
    hiddenControlFieldNames,
    hasXmlForm:
      visibleFieldNames.length > 0 || hiddenControlFieldNames.length > 0,
  };
}

/**
 * Return true when a work item field reference name belongs to known internal
 * Azure DevOps plumbing (`WEF_*` Kanban extension fields, `System.Watermark`, etc.).
 */
export function isInternalHiddenField(referenceName: string): boolean {
  const lower = referenceName.trim().toLowerCase();
  return lower.startsWith('wef_') || INTERNAL_HIDDEN_FIELDS_LOWER.has(lower);
}

/**
 * Build a normalized session-cache key for a `(organization, project, workItemType)` tuple.
 */
export function buildFormLayoutCacheKey(
  organizationKey: string,
  projectName: string,
  workItemType: string,
): string {
  return `workItemFormLayout:${organizationKey.trim().toLowerCase()}\0${projectName.trim().toLowerCase()}\0${workItemType.trim().toLowerCase()}`;
}

/**
 * Parse an Azure DevOps `WorkItemType.xmlForm` document into ordered visible
 * `<Control FieldName="...">` reference names while skipping `Visible="false"`
 * controls and containers.
 *
 * When `<WebLayout>` is present and declares controls, it takes precedence over
 * the legacy `<Layout>` section so modern web form visibility wins.
 */
export function parseXmlFormLayout(xmlForm?: string): ParsedWorkItemFormLayout {
  if (typeof xmlForm !== 'string' || xmlForm.trim().length === 0) {
    return {
      visibleFieldNames: [],
      hiddenControlFieldNames: [],
      hasXmlForm: false,
    };
  }

  const cleaned = stripXmlComments(xmlForm);
  const literalWebStart = cleaned.indexOf('<WebLayout>');
  if (literalWebStart !== -1) {
    const literalWebEnd = cleaned.indexOf('</WebLayout>', literalWebStart + 11);
    if (literalWebEnd !== -1) {
      const webLayout = scanControlFields(
        cleaned.slice(literalWebStart + 11, literalWebEnd),
      );
      if (webLayout.hasXmlForm) {
        return webLayout;
      }
    }
  } else {
    const webLayoutMatch = WEB_LAYOUT_RE.exec(cleaned);
    if (webLayoutMatch) {
      const webLayout = scanControlFields(webLayoutMatch[1]);
      if (webLayout.hasXmlForm) {
        return webLayout;
      }
    }
  }

  return scanControlFields(cleaned);
}

/**
 * Extract normalized work item type metadata (`visibleFields`, `requiredFields`,
 * `hiddenFields`, and detailed `fields`) from an Azure DevOps `WorkItemType`
 * response combining `xmlForm` layout order with `fieldInstances` metadata.
 */
export function extractWorkItemTypeMetadata(
  workItemType: WorkItemTypeInput,
  fallbackTypeName = '',
): WorkItemTypeMetadata {
  const layout = parseXmlFormLayout(workItemType.xmlForm);
  const rawInstances = workItemType.fieldInstances ?? workItemType.fields ?? [];

  const instanceByLower = new Map<string, WorkItemTypeFieldInput>();
  const instanceOrder: string[] = [];

  for (const field of rawInstances) {
    const refName = field.referenceName?.trim();
    if (!refName) {
      continue;
    }
    const lower = refName.toLowerCase();
    if (!instanceByLower.has(lower)) {
      instanceByLower.set(lower, field);
      instanceOrder.push(refName);
    }
  }

  const visibleFields: string[] = [];
  const visibleLower = new Set<string>();
  const hiddenFields: string[] = [];
  const hiddenLower = new Set<string>();
  const requiredFields: string[] = [];

  if (layout.hasXmlForm) {
    for (const refName of layout.visibleFieldNames) {
      const lower = refName.toLowerCase();
      const canonical =
        instanceByLower.get(lower)?.referenceName?.trim() || refName;
      visibleLower.add(lower);
      visibleFields.push(canonical);
    }

    for (const refName of layout.hiddenControlFieldNames) {
      const lower = refName.toLowerCase();
      const canonical =
        instanceByLower.get(lower)?.referenceName?.trim() || refName;
      hiddenLower.add(lower);
      hiddenFields.push(canonical);
    }

    for (const refName of instanceOrder) {
      const lower = refName.toLowerCase();
      if (!visibleLower.has(lower) && !hiddenLower.has(lower)) {
        hiddenLower.add(lower);
        hiddenFields.push(refName);
      }
    }
  } else {
    for (const refName of instanceOrder) {
      const lower = refName.toLowerCase();
      if (isInternalHiddenField(refName)) {
        hiddenLower.add(lower);
        hiddenFields.push(refName);
      } else {
        visibleLower.add(lower);
        visibleFields.push(refName);
      }
    }
  }

  const fields: WorkItemTypeFieldMetadata[] = [];
  const emitFieldMetadata = (refName: string, visibleOnForm: boolean): void => {
    const lower = refName.toLowerCase();
    const inst = instanceByLower.get(lower);
    const alwaysRequired = inst?.alwaysRequired === true;
    if (alwaysRequired) {
      requiredFields.push(refName);
    }
    const helpText = inst?.helpText?.trim();
    const rawAllowedValues: readonly string[] | null | undefined =
      inst?.allowedValues;
    const allowedValues = Array.isArray(rawAllowedValues)
      ? ([...(rawAllowedValues as readonly string[])] as string[])
      : undefined;
    fields.push({
      referenceName: refName,
      name: inst?.name?.trim() || refName,
      alwaysRequired,
      visibleOnForm,
      ...(helpText ? { helpText } : {}),
      ...(inst?.defaultValue !== undefined
        ? { defaultValue: inst.defaultValue }
        : {}),
      ...(allowedValues !== undefined ? { allowedValues } : {}),
    });
  };

  for (const refName of visibleFields) {
    emitFieldMetadata(refName, true);
  }
  for (const refName of hiddenFields) {
    emitFieldMetadata(refName, false);
  }

  const name = workItemType.name?.trim() || fallbackTypeName.trim();
  const referenceName = workItemType.referenceName?.trim();
  const description = workItemType.description?.trim();

  return {
    name,
    ...(referenceName ? { referenceName } : {}),
    ...(description ? { description } : {}),
    visibleFields,
    requiredFields,
    hiddenFields,
    fields,
  };
}

const DECISION_CORE_FALLBACK = -1;
const DECISION_HIDDEN = -2;
const MAX_KEY_DECISION_CACHE_SIZE = 512;

interface CompiledLayoutIndex {
  readonly visibleOrderIndex: ReadonlyMap<string, number>;
  readonly hiddenControlLower: ReadonlySet<string>;
  readonly visibleCount: number;
  readonly keyDecisionCache: Map<string, number>;
}

const layoutIndexCache = new WeakMap<
  ParsedWorkItemFormLayout,
  CompiledLayoutIndex
>();

function getCompiledLayoutIndex(
  layout: ParsedWorkItemFormLayout,
): CompiledLayoutIndex {
  const cached = layoutIndexCache.get(layout);
  if (cached) {
    return cached;
  }
  const visibleOrderIndex = new Map<string, number>();
  const visibleCount = layout.visibleFieldNames.length;
  for (let i = 0; i < visibleCount; i += 1) {
    visibleOrderIndex.set(layout.visibleFieldNames[i].toLowerCase(), i);
  }
  const hiddenControlLower = new Set<string>();
  for (let i = 0; i < layout.hiddenControlFieldNames.length; i += 1) {
    hiddenControlLower.add(layout.hiddenControlFieldNames[i].toLowerCase());
  }
  const compiled: CompiledLayoutIndex = {
    visibleOrderIndex,
    hiddenControlLower,
    visibleCount,
    keyDecisionCache: new Map<string, number>(),
  };
  layoutIndexCache.set(layout, compiled);
  return compiled;
}

/**
 * Project a work item's `fields` dictionary into visible fields plus a summary
 * of hidden fields (`hiddenFieldCount`, `hiddenFieldNames`).
 *
 * Partition invariants guaranteed for every input:
 * - `keys(result.fields) ∪ result.hiddenFieldNames = keys(rawFields)`
 * - `keys(result.fields) ∩ result.hiddenFieldNames = ∅`
 * - `result.hiddenFieldCount === result.hiddenFieldNames.length`
 * - Idempotent: re-projecting `result.fields` with the same layout and options
 *   yields identical `fields` with `hiddenFieldCount === 0`.
 */
export function projectWorkItemFields(
  rawFields: Readonly<Record<string, unknown>>,
  layout?: ParsedWorkItemFormLayout,
  options?: ProjectWorkItemFieldsOptions,
): ProjectedWorkItemFields {
  const keys = Object.keys(rawFields);
  if (keys.length === 0) {
    return {
      fields: {},
      hiddenFieldCount: 0,
      hiddenFieldNames: [],
    };
  }

  if (options?.includeHiddenFields === true) {
    return {
      fields: { ...rawFields },
      hiddenFieldCount: 0,
      hiddenFieldNames: [],
    };
  }

  const requestedFields = options?.fields
    ?.map((f) => f.trim().toLowerCase())
    .filter((f) => f.length > 0);

  if (requestedFields && requestedFields.length > 0) {
    const requestedSet = new Set(requestedFields);
    const projected: Record<string, unknown> = {};
    const hiddenFieldNames: string[] = [];
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (requestedSet.has(key.toLowerCase())) {
        projected[key] = rawFields[key];
      } else {
        hiddenFieldNames.push(key);
      }
    }
    return {
      fields: projected,
      hiddenFieldCount: hiddenFieldNames.length,
      hiddenFieldNames,
    };
  }

  if (layout?.hasXmlForm) {
    const {
      visibleOrderIndex,
      hiddenControlLower,
      visibleCount,
      keyDecisionCache,
    } = getCompiledLayoutIndex(layout);

    const slotKeys = new Array<string | undefined>(visibleCount);
    let extraVisibleEntries: Array<{
      readonly key: string;
      readonly order: number;
    }> | null = null;
    const coreFallbackKeys: string[] = [];
    const hiddenFieldNames: string[] = [];

    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      let decision = keyDecisionCache.get(key);
      if (decision === undefined) {
        const lower = key.toLowerCase();
        const order = visibleOrderIndex.get(lower);
        if (order !== undefined) {
          decision = order;
        } else if (
          !hiddenControlLower.has(lower) &&
          CORE_WORK_ITEM_FIELDS_LOWER.has(lower)
        ) {
          decision = DECISION_CORE_FALLBACK;
        } else {
          decision = DECISION_HIDDEN;
        }
        if (keyDecisionCache.size < MAX_KEY_DECISION_CACHE_SIZE) {
          keyDecisionCache.set(key, decision);
        }
      }

      if (decision >= 0) {
        if (slotKeys[decision] === undefined) {
          slotKeys[decision] = key;
        } else {
          extraVisibleEntries ??= [];
          extraVisibleEntries.push({ key, order: decision });
        }
      } else if (decision === DECISION_CORE_FALLBACK) {
        coreFallbackKeys.push(key);
      } else {
        hiddenFieldNames.push(key);
      }
    }

    const projected: Record<string, unknown> = {};
    for (let i = 0; i < visibleCount; i += 1) {
      const key = slotKeys[i];
      if (key !== undefined) {
        projected[key] = rawFields[key];
        if (extraVisibleEntries !== null) {
          for (let j = 0; j < extraVisibleEntries.length; j += 1) {
            const extra = extraVisibleEntries[j];
            if (extra.order === i) {
              projected[extra.key] = rawFields[extra.key];
            }
          }
        }
      }
    }
    for (let i = 0; i < coreFallbackKeys.length; i += 1) {
      const key = coreFallbackKeys[i];
      projected[key] = rawFields[key];
    }

    return {
      fields: projected,
      hiddenFieldCount: hiddenFieldNames.length,
      hiddenFieldNames,
    };
  }

  // Fallback when xmlForm is unavailable/empty: preserve all non-internal fields
  const projected: Record<string, unknown> = {};
  const hiddenFieldNames: string[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (isInternalHiddenField(key)) {
      hiddenFieldNames.push(key);
    } else {
      projected[key] = rawFields[key];
    }
  }
  return {
    fields: projected,
    hiddenFieldCount: hiddenFieldNames.length,
    hiddenFieldNames,
  };
}
