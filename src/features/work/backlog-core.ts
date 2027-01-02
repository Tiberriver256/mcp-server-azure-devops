import type {
  BacklogLevelConfiguration,
  BacklogLevelWorkItems,
  ReorderResult,
} from 'azure-devops-node-api/interfaces/WorkInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import { compareText, trimmedOrUndefined } from './planning-primitives.ts';

export const DEFAULT_BACKLOG_TOP = 50;
export const MAX_BACKLOG_TOP = 200;
export const DEFAULT_BACKLOG_SKIP = 0;
export const MAX_REORDER_IDS = 200;

const BACKLOG_TYPE_LABELS: Readonly<Record<number, string>> = {
  0: 'portfolio',
  1: 'requirement',
  2: 'task',
};

export interface BacklogLevel {
  id: string;
  name: string;
  rank?: number | undefined;
  type?: string | undefined;
  color?: string | undefined;
  workItemTypes: string[];
  defaultWorkItemType?: string | undefined;
  isHidden: boolean;
}

export interface BacklogWorkItemReference {
  id: number;
  parentId?: number | undefined;
  url?: string | undefined;
}

export interface BacklogPagingInput {
  readonly top?: number | undefined;
  readonly skip?: number | undefined;
}

export interface BacklogPaging {
  readonly top: number;
  readonly skip: number;
}

export interface BacklogWorkItemsPage {
  backlogId: string;
  total: number;
  count: number;
  top: number;
  skip: number;
  hasMore: boolean;
  nextSkip?: number | undefined;
  workItemIds: number[];
  references: BacklogWorkItemReference[];
}

export interface ReorderRequestInput {
  readonly ids: readonly number[];
  readonly previousId?: number | undefined;
  readonly nextId?: number | undefined;
  readonly iterationPath?: string | undefined;
}

export interface ReorderOperationPayload {
  ids: number[];
  previousId?: number;
  nextId?: number;
  iterationPath?: string;
}

export interface ReorderedWorkItem {
  id: number;
  order?: number | undefined;
}

function normalizeBacklogType(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return BACKLOG_TYPE_LABELS[value];
  }
  return trimmedOrUndefined(value)?.toLowerCase();
}

function compareBacklogLevels(a: BacklogLevel, b: BacklogLevel): number {
  const aRank = a.rank ?? Number.NEGATIVE_INFINITY;
  const bRank = b.rank ?? Number.NEGATIVE_INFINITY;
  if (aRank !== bRank) {
    return aRank > bRank ? -1 : 1;
  }
  return compareText(a.name, b.name) || compareText(a.id, b.id);
}

/**
 * Normalize backlog level configuration. Levels without an id are dropped
 * because no other tool can address them. Output is ordered from the highest
 * rank (portfolio levels such as Epic) down to the task backlog.
 */
export function normalizeBacklogLevels(
  raw: readonly BacklogLevelConfiguration[] | null | undefined,
): BacklogLevel[] {
  const levels: BacklogLevel[] = [];
  for (const entry of raw ?? []) {
    const id = trimmedOrUndefined(entry.id);
    if (id === undefined) {
      continue;
    }
    const workItemTypes: string[] = [];
    for (const reference of entry.workItemTypes ?? []) {
      const typeName = trimmedOrUndefined(reference.name);
      if (typeName !== undefined) {
        workItemTypes.push(typeName);
      }
    }
    levels.push({
      id,
      name: trimmedOrUndefined(entry.name) ?? id,
      rank: typeof entry.rank === 'number' ? entry.rank : undefined,
      type: normalizeBacklogType(entry.type),
      color: trimmedOrUndefined(entry.color),
      workItemTypes,
      defaultWorkItemType: trimmedOrUndefined(entry.defaultWorkItemType?.name),
      isHidden: entry.isHidden === true,
    });
  }
  return levels.sort(compareBacklogLevels);
}

export function normalizeBacklogId(backlogId: unknown): string {
  const normalized = trimmedOrUndefined(backlogId);
  if (normalized === undefined) {
    throw new AzureDevOpsValidationError(
      "backlogId must not be empty. Use the 'id' field from list_backlogs (for example, 'Microsoft.RequirementCategory').",
    );
  }
  return normalized;
}

export function validateBacklogPaging(
  input: BacklogPagingInput,
): BacklogPaging {
  const top = input.top ?? DEFAULT_BACKLOG_TOP;
  const skip = input.skip ?? DEFAULT_BACKLOG_SKIP;
  if (!Number.isInteger(top) || top < 1 || top > MAX_BACKLOG_TOP) {
    throw new AzureDevOpsValidationError(
      `Invalid top '${String(top)}': must be an integer between 1 and ${MAX_BACKLOG_TOP}.`,
    );
  }
  if (!Number.isInteger(skip) || skip < 0) {
    throw new AzureDevOpsValidationError(
      `Invalid skip '${String(skip)}': must be a non-negative integer.`,
    );
  }
  return { top, skip };
}

/**
 * Extract unique work item references in backlog order (first occurrence
 * wins) and slice one page. The service returns the full ordered backlog, so
 * paging happens here.
 */
export function normalizeBacklogWorkItems(
  raw: BacklogLevelWorkItems | null | undefined,
  backlogId: string,
  paging: BacklogPaging,
): BacklogWorkItemsPage {
  const seen = new Set<number>();
  const all: BacklogWorkItemReference[] = [];
  for (const link of raw?.workItems ?? []) {
    const id = link.target?.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const parentId = link.source?.id;
    all.push({
      id,
      parentId: typeof parentId === 'number' ? parentId : undefined,
      url: trimmedOrUndefined(link.target?.url),
    });
  }

  const references = all.slice(paging.skip, paging.skip + paging.top);
  const nextSkip = paging.skip + references.length;
  const hasMore = nextSkip < all.length;
  return {
    backlogId,
    total: all.length,
    count: references.length,
    top: paging.top,
    skip: paging.skip,
    hasMore,
    nextSkip: hasMore ? nextSkip : undefined,
    workItemIds: references.map((reference) => reference.id),
    references,
  };
}

function assertNonNegativeInteger(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new AzureDevOpsValidationError(
      `Invalid ${field} '${String(value)}': must be a non-negative integer (0 means the start or end of the list).`,
    );
  }
}

/**
 * Validate a reorder request and build the REST `ReorderOperation` body.
 */
export function validateReorderRequest(
  input: ReorderRequestInput,
): ReorderOperationPayload {
  const { ids, previousId, nextId } = input;
  if (ids.length < 1 || ids.length > MAX_REORDER_IDS) {
    throw new AzureDevOpsValidationError(
      `ids must contain between 1 and ${MAX_REORDER_IDS} work item IDs (received ${ids.length}).`,
    );
  }
  const seen = new Set<number>();
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 1) {
      throw new AzureDevOpsValidationError(
        `Invalid work item ID '${String(id)}': must be a positive integer.`,
      );
    }
    if (seen.has(id)) {
      throw new AzureDevOpsValidationError(
        `Duplicate work item ID ${id} in ids: each work item can appear only once.`,
      );
    }
    seen.add(id);
  }

  const iterationPath = trimmedOrUndefined(input.iterationPath);
  if (previousId === undefined && nextId === undefined && !iterationPath) {
    throw new AzureDevOpsValidationError(
      'Provide previousId, nextId, or iterationPath so Azure DevOps knows where to place the work items.',
    );
  }
  for (const [field, anchor] of [
    ['previousId', previousId],
    ['nextId', nextId],
  ] as const) {
    if (anchor === undefined) {
      continue;
    }
    assertNonNegativeInteger(anchor, field);
    if (seen.has(anchor)) {
      throw new AzureDevOpsValidationError(
        `${field} ${anchor} must not also appear in ids.`,
      );
    }
  }

  return {
    ids: [...ids],
    ...(previousId !== undefined ? { previousId } : {}),
    ...(nextId !== undefined ? { nextId } : {}),
    ...(iterationPath !== undefined ? { iterationPath } : {}),
  };
}

export function normalizeReorderResults(
  raw: readonly ReorderResult[] | null | undefined,
): ReorderedWorkItem[] {
  const results: ReorderedWorkItem[] = [];
  for (const entry of raw ?? []) {
    if (typeof entry.id === 'number') {
      results.push({
        id: entry.id,
        order: typeof entry.order === 'number' ? entry.order : undefined,
      });
    }
  }
  return results;
}
