import type { UpdateWorkItemOptions } from './types.ts';

export interface WorkItemPatchOperation {
  readonly op: 'add' | 'replace' | 'remove' | 'test';
  readonly path: string;
  readonly value?: unknown;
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

  for (const tag of tagsToAdd ?? []) {
    const trimmed = tag.trim();
    const trimmedLower = trimmed.toLowerCase();
    if (trimmed && !tagsList.some((t) => t.toLowerCase() === trimmedLower)) {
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

  if (options.priority) {
    document.push({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Common.Priority',
      value: options.priority,
    });
  }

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

  if (options.additionalFields) {
    for (const [key, value] of Object.entries(options.additionalFields)) {
      document.push({
        op: 'add',
        path: `/fields/${key}`,
        value,
      });
    }
  }

  return document;
}
