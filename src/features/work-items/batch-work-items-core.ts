import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import type { UpdateWorkItemOptions } from './types.ts';
import { buildUpdatePatchDocument } from './work-item-patch-core.ts';

export const MAX_BATCH_GET_IDS = 200;
export const MAX_BATCH_UPDATE_ITEMS = 50;
export const MAX_BATCH_UPDATE_CONCURRENCY = 5;
export const DEFAULT_BATCH_UPDATE_CONCURRENCY = 5;

/**
 * Numeric values mirror `WorkItemExpand` from `azure-devops-node-api`; a
 * differential test pins them to the SDK enum.
 */
export const BATCH_EXPAND_VALUES = {
  none: 0,
  relations: 1,
  fields: 2,
  links: 3,
  all: 4,
} as const;

/**
 * Numeric values mirror `WorkItemErrorPolicy` from `azure-devops-node-api`.
 */
export const BATCH_ERROR_POLICY_VALUES = {
  fail: 1,
  omit: 2,
} as const;

export type BatchExpand = keyof typeof BATCH_EXPAND_VALUES;
export type BatchErrorPolicy = keyof typeof BATCH_ERROR_POLICY_VALUES;

export interface BatchGetInput {
  readonly ids: readonly number[];
  readonly fields?: readonly string[] | undefined;
  readonly asOf?: string | undefined;
  readonly expand?: BatchExpand | undefined;
  readonly errorPolicy?: BatchErrorPolicy | undefined;
}

export interface BatchGetRequestPlan {
  readonly ids: number[];
  readonly fields?: string[];
  readonly asOf?: Date;
  readonly expand?: number;
  readonly errorPolicy: number;
  readonly errorPolicyName: BatchErrorPolicy;
}

const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * Parse an ISO 8601 date or date-time string into a `Date`, rejecting
 * impossible calendar values such as `2026-02-31` or `25:00`. Values without
 * a UTC offset are read as UTC.
 */
export function parseAsOf(asOf: string): Date {
  const trimmed = asOf.trim();
  const match = ISO_DATE_RE.exec(trimmed);
  const invalid = new AzureDevOpsValidationError(
    `asOf must be an ISO 8601 date or date-time (for example 2026-01-31 or 2026-01-31T12:00:00Z), received '${asOf}'`,
  );
  if (!match) {
    throw invalid;
  }
  const [, y, mo, d, h, mi, s, zone] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    Number(h ?? 0) > 23 ||
    Number(mi ?? 0) > 59 ||
    Number(s ?? 0) > 59
  ) {
    throw invalid;
  }
  let normalized = trimmed;
  if (h === undefined) {
    normalized = `${trimmed}T00:00:00Z`;
  } else if (zone === undefined) {
    normalized = `${trimmed}Z`;
  }
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    throw invalid;
  }
  return date;
}

/**
 * Deduplicate positive integer work item IDs (first occurrence wins) and
 * enforce `1..MAX_BATCH_GET_IDS` distinct IDs.
 */
export function normalizeBatchIds(ids: readonly number[]): number[] {
  const unique: number[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0) {
      throw new AzureDevOpsValidationError(
        `ids must contain only positive integers (received ${String(id)})`,
      );
    }
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  if (unique.length === 0) {
    throw new AzureDevOpsValidationError('ids must contain at least one ID');
  }
  if (unique.length > MAX_BATCH_GET_IDS) {
    throw new AzureDevOpsValidationError(
      `ids must contain at most ${MAX_BATCH_GET_IDS} distinct IDs (received ${unique.length})`,
    );
  }
  return unique;
}

/**
 * Validate `get_work_items_batch` input and translate it into SDK request
 * values. Azure DevOps rejects requests that combine `fields` with `$expand`,
 * so that combination fails fast here.
 */
export function planBatchGetRequest(input: BatchGetInput): BatchGetRequestPlan {
  const ids = normalizeBatchIds(input.ids);
  const fields = [
    ...new Set((input.fields ?? []).map((f) => f.trim()).filter(Boolean)),
  ];
  const expandName = input.expand;
  if (fields.length > 0 && expandName !== undefined && expandName !== 'none') {
    throw new AzureDevOpsValidationError(
      "fields and expand cannot be combined unless expand is 'none'",
    );
  }
  const errorPolicyName = input.errorPolicy ?? 'omit';
  return {
    ids,
    ...(fields.length > 0 ? { fields } : {}),
    ...(input.asOf === undefined ? {} : { asOf: parseAsOf(input.asOf) }),
    ...(expandName === undefined
      ? {}
      : { expand: BATCH_EXPAND_VALUES[expandName] }),
    errorPolicy: BATCH_ERROR_POLICY_VALUES[errorPolicyName],
    errorPolicyName,
  };
}

export interface BatchOrderResult<T> {
  readonly items: T[];
  readonly missingIds: number[];
}

/**
 * Return returned work items in the requested ID order and report requested
 * IDs that the server omitted (`null`, `undefined`, or absent entries).
 */
export function orderBatchResults<
  T extends { readonly id?: number | undefined },
>(
  requestedIds: readonly number[],
  returned: ReadonlyArray<T | null | undefined> | null | undefined,
): BatchOrderResult<T> {
  const byId = new Map<number, T>();
  for (const item of returned ?? []) {
    if (item && typeof item.id === 'number' && !byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  const items: T[] = [];
  const missingIds: number[] = [];
  for (const id of requestedIds) {
    const item = byId.get(id);
    if (item) {
      items.push(item);
    } else {
      missingIds.push(id);
    }
  }
  return { items, missingIds };
}

export interface BatchUpdateItemInput extends UpdateWorkItemOptions {
  readonly workItemId: number;
}

export interface BatchUpdateInput {
  readonly items: readonly BatchUpdateItemInput[];
  readonly continueOnError?: boolean | undefined;
  readonly concurrency?: number | undefined;
}

export interface BatchUpdatePlan {
  readonly items: BatchUpdateItemInput[];
  readonly continueOnError: boolean;
  readonly concurrency: number;
}

/**
 * Validate `update_work_items_batch` input before any network call. Rejects
 * malformed batches whole so no partial writes happen for bad input.
 */
export function planBatchUpdate(input: BatchUpdateInput): BatchUpdatePlan {
  if (input.items.length === 0) {
    throw new AzureDevOpsValidationError(
      'items must contain at least one item',
    );
  }
  if (input.items.length > MAX_BATCH_UPDATE_ITEMS) {
    throw new AzureDevOpsValidationError(
      `items must contain at most ${MAX_BATCH_UPDATE_ITEMS} entries (received ${input.items.length})`,
    );
  }

  const concurrency = input.concurrency ?? DEFAULT_BATCH_UPDATE_CONCURRENCY;
  if (
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > MAX_BATCH_UPDATE_CONCURRENCY
  ) {
    throw new AzureDevOpsValidationError(
      `concurrency must be an integer between 1 and ${MAX_BATCH_UPDATE_CONCURRENCY}`,
    );
  }

  const seen = new Set<number>();
  input.items.forEach((item, index) => {
    if (!Number.isInteger(item.workItemId) || item.workItemId <= 0) {
      throw new AzureDevOpsValidationError(
        `items[${index}].workItemId must be a positive integer`,
      );
    }
    if (seen.has(item.workItemId)) {
      throw new AzureDevOpsValidationError(
        `items[${index}].workItemId ${item.workItemId} is duplicated; combine updates for one work item into a single entry`,
      );
    }
    seen.add(item.workItemId);
    if (buildUpdatePatchDocument(item).length === 0) {
      throw new AzureDevOpsValidationError(
        `items[${index}] (work item ${item.workItemId}) must include at least one field to update`,
      );
    }
  });

  return {
    items: [...input.items],
    continueOnError: input.continueOnError ?? true,
    concurrency,
  };
}

export type BatchUpdateItemResult<W> =
  | { readonly workItemId: number; readonly status: 'succeeded'; workItem: W }
  | { readonly workItemId: number; readonly status: 'failed'; error: string }
  | { readonly workItemId: number; readonly status: 'skipped'; reason: string };

export interface BatchUpdateSummary<W> {
  readonly total: number;
  readonly succeededCount: number;
  readonly failedCount: number;
  readonly skippedCount: number;
  readonly results: BatchUpdateItemResult<W>[];
}

export function describeBatchError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function summarizeBatchUpdate<W>(
  results: readonly BatchUpdateItemResult<W>[],
): BatchUpdateSummary<W> {
  let succeededCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  for (const result of results) {
    if (result.status === 'succeeded') {
      succeededCount += 1;
    } else if (result.status === 'failed') {
      failedCount += 1;
    } else {
      skippedCount += 1;
    }
  }
  return {
    total: results.length,
    succeededCount,
    failedCount,
    skippedCount,
    results: [...results],
  };
}
