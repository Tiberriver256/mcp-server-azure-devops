import type { CreateWorkItemOptions, UpdateWorkItemOptions } from './types.ts';

export interface WorkItemPatchOperation {
  readonly op: 'add' | 'replace' | 'remove' | 'test';
  readonly path: string;
  readonly value?: unknown;
}

type CommonWorkItemScalarFields = Pick<
  UpdateWorkItemOptions,
  | 'title'
  | 'description'
  | 'descriptionFormat'
  | 'assignedTo'
  | 'areaPath'
  | 'iterationPath'
  | 'priority'
>;

function appendCommonScalarFields(
  document: WorkItemPatchOperation[],
  options: CommonWorkItemScalarFields,
  includeZeroPriority: boolean,
): void {
  if (options.title) {
    document.push({
      op: 'add',
      path: '/fields/System.Title',
      value: options.title,
    });
  }

  if (options.description) {
    document.push({
      op: 'add',
      path: '/fields/System.Description',
      value: options.description,
    });
  }

  if (options.descriptionFormat === 'markdown') {
    document.push({
      op: 'add',
      path: '/multilineFieldsFormat/System.Description',
      value: 'Markdown',
    });
  }

  if (options.assignedTo) {
    document.push({
      op: 'add',
      path: '/fields/System.AssignedTo',
      value: options.assignedTo,
    });
  }

  if (options.areaPath) {
    document.push({
      op: 'add',
      path: '/fields/System.AreaPath',
      value: options.areaPath,
    });
  }

  if (options.iterationPath) {
    document.push({
      op: 'add',
      path: '/fields/System.IterationPath',
      value: options.iterationPath,
    });
  }

  if (
    includeZeroPriority
      ? options.priority !== undefined
      : Boolean(options.priority)
  ) {
    document.push({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Common.Priority',
      value: options.priority,
    });
  }
}

function appendAdditionalFields(
  document: WorkItemPatchOperation[],
  additionalFields: UpdateWorkItemOptions['additionalFields'],
): void {
  if (additionalFields) {
    for (const [key, value] of Object.entries(additionalFields)) {
      document.push({
        op: 'add',
        path: `/fields/${key}`,
        value,
      });
    }
  }
}

/**
 * Build the JSON Patch document for `create_work_item`.
 *
 * Validates that `options.title` is non-empty and throws `Title is required`
 * before any API call is made.
 */
export function buildCreatePatchDocument(
  options: CreateWorkItemOptions,
  serverUrl?: string,
): WorkItemPatchOperation[] {
  if (!options.title) {
    throw new Error('Title is required');
  }

  const document: WorkItemPatchOperation[] = [];

  appendCommonScalarFields(document, options, true);

  if (options.parentId) {
    document.push({
      op: 'add',
      path: '/relations/-',
      value: {
        rel: 'System.LinkTypes.Hierarchy-Reverse',
        url: `${serverUrl}/_apis/wit/workItems/${options.parentId}`,
      },
    });
  }

  if (options.tags && options.tags.length > 0) {
    document.push({
      op: 'add',
      path: '/fields/System.Tags',
      value: options.tags.join('; '),
    });
  }

  appendAdditionalFields(document, options.additionalFields);

  return document;
}

/**
 * True when the update touches tags and therefore needs the work item's
 * current `System.Tags` value to build a correct JSON Patch operation.
 */
export function requiresCurrentTags(options: UpdateWorkItemOptions): boolean {
  return (
    options.tags !== undefined ||
    (options.tagsToAdd?.length ?? 0) > 0 ||
    (options.tagsToRemove?.length ?? 0) > 0
  );
}

/**
 * Parse a raw `System.Tags` value (`"a; b; c"`) into trimmed non-empty tags.
 */
export function parseTags(rawTags: unknown): string[] {
  const currentTagsStr = typeof rawTags === 'string' ? rawTags : '';
  return currentTagsStr
    .split(';')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

/**
 * Compute the next tag list for additive and subtractive updates. Matching is
 * case-insensitive, added tags keep their supplied casing, and existing tags
 * keep their stored casing.
 */
export function mergeTags(
  currentTags: readonly string[],
  tagsToAdd: readonly string[] | undefined,
  tagsToRemove: readonly string[] | undefined,
): string[] {
  let tagsList = [...currentTags];
  const seenLower = new Set<string>();
  for (const existing of tagsList) {
    seenLower.add(existing.toLowerCase());
  }

  for (const tag of tagsToAdd ?? []) {
    const trimmed = tag.trim();
    if (!trimmed) {
      continue;
    }
    const trimmedLower = trimmed.toLowerCase();
    if (!seenLower.has(trimmedLower)) {
      seenLower.add(trimmedLower);
      tagsList.push(trimmed);
    }
  }

  if (tagsToRemove) {
    const toRemove = new Set(tagsToRemove.map((t) => t.trim().toLowerCase()));
    tagsList = tagsList.filter((t) => !toRemove.has(t.toLowerCase()));
  }

  return tagsList;
}

/**
 * Build the JSON Patch document for `update_work_item` and
 * `update_work_items_batch`.
 *
 * Azure DevOps treats `op: 'add'` on `System.Tags` as additive, so an
 * overwrite uses `op: 'replace'` when the field already has a value and
 * `op: 'add'` when it is empty (JSON Patch `replace` fails on a missing
 * field). Pass `currentTagsRaw` (the live `System.Tags` value) whenever
 * {@link requiresCurrentTags} is true.
 *
 * Returns an empty array when the options contain nothing to update.
 */
export function buildUpdatePatchDocument(
  options: UpdateWorkItemOptions,
  currentTagsRaw?: unknown,
): WorkItemPatchOperation[] {
  const document: WorkItemPatchOperation[] = [];

  appendCommonScalarFields(document, options, false);

  if (options.state) {
    document.push({
      op: 'add',
      path: '/fields/System.State',
      value: options.state,
    });
  }

  if (requiresCurrentTags(options)) {
    const currentTagsStr =
      typeof currentTagsRaw === 'string' ? currentTagsRaw : '';
    const nextTags =
      options.tags !== undefined
        ? options.tags
        : mergeTags(
            parseTags(currentTagsStr),
            options.tagsToAdd,
            options.tagsToRemove,
          );
    document.push({
      op: currentTagsStr ? 'replace' : 'add',
      path: '/fields/System.Tags',
      value: nextTags.length > 0 ? nextTags.join('; ') : '',
    });
  }

  appendAdditionalFields(document, options.additionalFields);

  return document;
}
