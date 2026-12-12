import type {
  AccountRecentActivityWorkItemModel2,
  WorkItem,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import { escapeWiqlString } from '../list-work-items/query-result.ts';

export const MY_WORK_ITEM_MODES = [
  'assigned',
  'created',
  'recent_activity',
] as const;

export type MyWorkItemMode = (typeof MY_WORK_ITEM_MODES)[number];

export const WORK_ITEM_ACTIVITY_TYPES = [
  'visited',
  'edited',
  'deleted',
  'restored',
] as const;

export type WorkItemActivityType = (typeof WORK_ITEM_ACTIVITY_TYPES)[number];

export const CLOSED_WORK_ITEM_STATES = ['Closed', 'Done', 'Removed'] as const;

export const DEFAULT_MY_WORK_ITEMS_TOP = 50;
export const MAX_MY_WORK_ITEMS_TOP = 200;

export const DEFAULT_MY_WORK_ITEM_FIELDS: readonly string[] = [
  'System.Id',
  'System.Title',
  'System.State',
  'System.WorkItemType',
  'System.AssignedTo',
  'System.CreatedBy',
  'System.TeamProject',
  'System.ChangedDate',
  'System.AreaPath',
  'System.IterationPath',
  'Microsoft.VSTS.Common.Priority',
];

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isDateLike(
  value: unknown,
): value is { getTime: () => number; toISOString: () => string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getTime' in value &&
    typeof value.getTime === 'function' &&
    'toISOString' in value &&
    typeof value.toISOString === 'function'
  );
}

const CLOSED_STATES_LOWER = new Set(
  CLOSED_WORK_ITEM_STATES.map((state) => state.toLowerCase()),
);

const ACTIVITY_TYPE_BY_CODE: Readonly<Record<number, WorkItemActivityType>> = {
  0: 'visited',
  1: 'edited',
  2: 'deleted',
  3: 'restored',
};

const ACTIVITY_TYPE_BY_NAME: Readonly<Record<string, WorkItemActivityType>> = {
  visited: 'visited',
  edited: 'edited',
  deleted: 'deleted',
  restored: 'restored',
};

export interface BuildMyWorkItemsWiqlOptions {
  readonly mode: 'assigned' | 'created';
  readonly projectId?: string;
  readonly states?: readonly string[];
  readonly workItemTypes?: readonly string[];
  readonly excludeClosed?: boolean;
}

export interface FilterRecentActivityOptions {
  readonly projectId?: string;
  readonly activityTypes?: readonly WorkItemActivityType[];
  readonly states?: readonly string[];
  readonly workItemTypes?: readonly string[];
  readonly excludeClosed?: boolean;
  readonly top?: number;
  readonly skip?: number;
}

export interface MyWorkItemSummary {
  readonly id: number;
  readonly title?: string;
  readonly state?: string;
  readonly workItemType?: string;
  readonly project?: string;
  readonly assignedTo?: string;
  readonly createdBy?: string;
  readonly changedDate?: string;
  readonly activityDate?: string;
  readonly activityType?: WorkItemActivityType | 'unknown';
  readonly areaPath?: string;
  readonly iterationPath?: string;
  readonly priority?: number;
  readonly url?: string;
}

export interface ListMyWorkItemsResult {
  readonly mode: MyWorkItemMode;
  readonly projectId?: string;
  readonly count: number;
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly items: MyWorkItemSummary[];
}

function assertSafeWiqlLiteral(label: string, raw: string): string {
  const trimmed = raw.trim();
  if (hasControlChars(trimmed)) {
    throw new AzureDevOpsValidationError(
      `Invalid ${label}: control characters are not allowed in WIQL filters`,
    );
  }
  return escapeWiqlString(trimmed);
}

/**
 * Trim, drop blank entries, and deduplicate filter values case-insensitively
 * while preserving first-seen casing and order.
 */
export function normalizeFilterValues(values?: readonly string[]): string[] {
  if (!values || values.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(trimmed);
    }
  }
  return normalized;
}

/**
 * Validate `top` (1..200, default 50) and `skip` (>= 0, default 0).
 */
export function validateMyWorkItemsPagination(
  top?: number,
  skip?: number,
): { readonly top: number; readonly skip: number } {
  const resolvedTop = top ?? DEFAULT_MY_WORK_ITEMS_TOP;
  const resolvedSkip = skip ?? 0;

  if (
    !Number.isInteger(resolvedTop) ||
    resolvedTop < 1 ||
    resolvedTop > MAX_MY_WORK_ITEMS_TOP
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid top value '${resolvedTop}'. Must be an integer between 1 and ${MAX_MY_WORK_ITEMS_TOP}.`,
    );
  }
  if (!Number.isInteger(resolvedSkip) || resolvedSkip < 0) {
    throw new AzureDevOpsValidationError(
      `Invalid skip value '${resolvedSkip}'. Must be a non-negative integer.`,
    );
  }
  return { top: resolvedTop, skip: resolvedSkip };
}

/**
 * Build a deterministic, injection-safe WIQL query for `assigned` or `created`
 * work items owned by the authenticated caller (`@Me`).
 */
export function buildMyWorkItemsWiql(
  options: BuildMyWorkItemsWiqlOptions,
): string {
  const clauses: string[] = [
    options.mode === 'assigned'
      ? '[System.AssignedTo] = @Me'
      : '[System.CreatedBy] = @Me',
  ];

  const projectId = options.projectId?.trim();
  if (projectId) {
    const escapedProject = assertSafeWiqlLiteral('projectId', projectId);
    clauses.push(`[System.TeamProject] = '${escapedProject}'`);
  }

  const states = normalizeFilterValues(options.states);
  if (states.length > 0) {
    const quoted = states
      .map((state) => `'${assertSafeWiqlLiteral('states', state)}'`)
      .join(', ');
    clauses.push(`[System.State] IN (${quoted})`);
  } else if (options.excludeClosed !== false) {
    const closed = CLOSED_WORK_ITEM_STATES.map((state) => `'${state}'`).join(
      ', ',
    );
    clauses.push(`[System.State] NOT IN (${closed})`);
  }

  const workItemTypes = normalizeFilterValues(options.workItemTypes);
  if (workItemTypes.length > 0) {
    const quoted = workItemTypes
      .map((type) => `'${assertSafeWiqlLiteral('workItemTypes', type)}'`)
      .join(', ');
    clauses.push(`[System.WorkItemType] IN (${quoted})`);
  }

  return `SELECT [System.Id] FROM WorkItems WHERE ${clauses.join(' AND ')} ORDER BY [System.ChangedDate] DESC, [System.Id] ASC`;
}

/**
 * Normalize an Azure DevOps `WorkItemRecentActivityType` numeric or string value.
 */
export function normalizeActivityType(
  raw: number | string | undefined,
): WorkItemActivityType | 'unknown' {
  if (typeof raw === 'number') {
    return ACTIVITY_TYPE_BY_CODE[raw] ?? 'unknown';
  }
  if (typeof raw === 'string') {
    return ACTIVITY_TYPE_BY_NAME[raw.trim().toLowerCase()] ?? 'unknown';
  }
  return 'unknown';
}

/**
 * Normalize a `Date` or date string into a canonical ISO-8601 timestamp string.
 */
export function toIsoDateString(value: unknown): string | undefined {
  if (isDateLike(value)) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? value.toISOString() : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  }
  return undefined;
}

/**
 * Extract a display name or unique name from an Azure DevOps `IdentityRef` or string field.
 */
export function extractIdentityDisplayName(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'object' && value !== null) {
    if ('displayName' in value && typeof value.displayName === 'string') {
      const trimmed = value.displayName.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
    if ('uniqueName' in value && typeof value.uniqueName === 'string') {
      const trimmed = value.uniqueName.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function parseSortableMs(iso?: string): number {
  if (!iso) {
    return Number.NEGATIVE_INFINITY;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/**
 * Normalize a hydrated Azure DevOps `WorkItem` into a compact `MyWorkItemSummary`.
 */
export function normalizeWorkItemSummary(
  item: WorkItem,
): MyWorkItemSummary | undefined {
  const rawId = item.id;
  if (typeof rawId !== 'number' || !Number.isSafeInteger(rawId)) {
    return undefined;
  }
  const fields = item.fields ?? {};
  const title = asNonEmptyString(fields['System.Title']);
  const state = asNonEmptyString(fields['System.State']);
  const workItemType = asNonEmptyString(fields['System.WorkItemType']);
  const project = asNonEmptyString(fields['System.TeamProject']);
  const assignedTo = extractIdentityDisplayName(fields['System.AssignedTo']);
  const createdBy = extractIdentityDisplayName(fields['System.CreatedBy']);
  const rawChanged: unknown = fields['System.ChangedDate'];
  const changedDate = toIsoDateString(rawChanged);
  const areaPath = asNonEmptyString(fields['System.AreaPath']);
  const iterationPath = asNonEmptyString(fields['System.IterationPath']);
  const priority = asFiniteNumber(fields['Microsoft.VSTS.Common.Priority']);
  const url = asNonEmptyString(item.url);

  return {
    id: rawId,
    ...(title !== undefined ? { title } : {}),
    ...(state !== undefined ? { state } : {}),
    ...(workItemType !== undefined ? { workItemType } : {}),
    ...(project !== undefined ? { project } : {}),
    ...(assignedTo !== undefined ? { assignedTo } : {}),
    ...(createdBy !== undefined ? { createdBy } : {}),
    ...(changedDate !== undefined ? { changedDate } : {}),
    ...(areaPath !== undefined ? { areaPath } : {}),
    ...(iterationPath !== undefined ? { iterationPath } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

/**
 * Sort work item summaries deterministically by most recent timestamp descending
 * (`activityDate ?? changedDate`), tie-breaking by `id` ascending.
 */
export function sortMyWorkItems(
  items: readonly MyWorkItemSummary[],
): MyWorkItemSummary[] {
  return [...items].sort((a, b) => {
    const aMs = parseSortableMs(a.activityDate ?? a.changedDate);
    const bMs = parseSortableMs(b.activityDate ?? b.changedDate);
    if (aMs !== bMs) {
      return bMs - aMs;
    }
    return a.id - b.id;
  });
}

/**
 * Filter, deterministically sort, and paginate `witApi.getRecentActivityData()`
 * items into a `ListMyWorkItemsResult`.
 */
export function buildRecentActivityResponse(
  rawItems: readonly AccountRecentActivityWorkItemModel2[],
  options: FilterRecentActivityOptions = {},
): ListMyWorkItemsResult {
  const { top, skip } = validateMyWorkItemsPagination(
    options.top,
    options.skip,
  );
  const projectFilter = options.projectId?.trim().toLowerCase();
  const stateSet = new Set(
    normalizeFilterValues(options.states).map((s) => s.toLowerCase()),
  );
  const typeSet = new Set(
    normalizeFilterValues(options.workItemTypes).map((t) => t.toLowerCase()),
  );
  const activitySet = new Set(
    (options.activityTypes ?? []).map((t) => t.toLowerCase()),
  );
  const excludeClosed = options.excludeClosed === true && stateSet.size === 0;

  const summaries: MyWorkItemSummary[] = [];
  for (const raw of rawItems) {
    if (typeof raw.id !== 'number' || !Number.isSafeInteger(raw.id)) {
      continue;
    }

    const project = asNonEmptyString(raw.teamProject);
    if (projectFilter && project?.toLowerCase() !== projectFilter) {
      continue;
    }

    const activityType = normalizeActivityType(raw.activityType);
    if (activitySet.size > 0 && !activitySet.has(activityType)) {
      continue;
    }

    const state = asNonEmptyString(raw.state);
    if (stateSet.size > 0 && (!state || !stateSet.has(state.toLowerCase()))) {
      continue;
    }
    if (
      excludeClosed &&
      state &&
      CLOSED_STATES_LOWER.has(state.toLowerCase())
    ) {
      continue;
    }

    const workItemType = asNonEmptyString(raw.workItemType);
    if (
      typeSet.size > 0 &&
      (!workItemType || !typeSet.has(workItemType.toLowerCase()))
    ) {
      continue;
    }

    const title = asNonEmptyString(raw.title);
    const assignedTo = extractIdentityDisplayName(raw.assignedTo);
    const changedDate = toIsoDateString(raw.changedDate);
    const activityDate = toIsoDateString(raw.activityDate);

    summaries.push({
      id: raw.id,
      ...(title !== undefined ? { title } : {}),
      ...(state !== undefined ? { state } : {}),
      ...(workItemType !== undefined ? { workItemType } : {}),
      ...(project !== undefined ? { project } : {}),
      ...(assignedTo !== undefined ? { assignedTo } : {}),
      ...(changedDate !== undefined ? { changedDate } : {}),
      ...(activityDate !== undefined ? { activityDate } : {}),
      activityType,
    });
  }

  const sorted = sortMyWorkItems(summaries);
  const totalCount = sorted.length;
  const paged = sorted.slice(skip, skip + top);
  const normalizedProjectId = options.projectId?.trim() || undefined;

  return {
    mode: 'recent_activity',
    ...(normalizedProjectId !== undefined
      ? { projectId: normalizedProjectId }
      : {}),
    count: paged.length,
    totalCount,
    hasMore: skip + paged.length < totalCount,
    items: paged,
  };
}
