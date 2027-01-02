import { AzureDevOpsValidationError } from '../errors/azure-devops-errors.ts';

export interface AdoIdentitySummary {
  readonly id?: string;
  readonly displayName?: string;
  readonly uniqueName?: string;
}

export interface OffsetPaginationBounds {
  readonly defaultTop: number;
  readonly maxTop: number;
}

export interface ValidatedOffsetPagination {
  readonly top: number;
  readonly skip: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Return the trimmed string when `value` is a non-empty string, or `undefined`.
 */
export function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Trim strings, skip empty or whitespace-only entries, and deduplicate
 * case-insensitively while preserving first-seen casing and order.
 */
export function normalizeUniqueStrings(values?: readonly string[]): string[] {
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
 * Cross-realm-safe `Date` check that avoids megamorphic `Object.prototype.toString.call`
 * on primitive values.
 */
export function isDate(value: unknown): value is Date {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.prototype.toString.call(value) === '[object Date]'
  );
}

/**
 * Format a `Date` as an ISO-8601 string, or preserve a trimmed non-empty raw
 * string as-is without re-parsing through `Date.parse`.
 */
export function toIsoDateStringPreservingRaw(
  value: Date | string | null | undefined,
): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (isDate(value)) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  return undefined;
}

/**
 * Structural check for a `Date`-like object exposing `getTime()` and `toISOString()`.
 */
export function isDateLike(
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

/**
 * Parse a date string with `Date.parse` into a canonical ISO-8601 timestamp string.
 * Non-string values (including `Date` instances) return `undefined`.
 */
export function parseIsoDateString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/**
 * Normalize a `Date`-like object or parseable date string into a canonical
 * ISO-8601 timestamp string.
 */
export function parseIsoDate(value: unknown): string | undefined {
  if (isDateLike(value)) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? value.toISOString() : undefined;
  }
  return parseIsoDateString(value);
}

/**
 * Normalize an identity reference using untrimmed truthiness checks on `id`,
 * `displayName`, and `uniqueName`. Returns `undefined` when no fields are truthy.
 */
export function normalizeIdentityRef(
  identity: AdoIdentitySummary | null | undefined,
): AdoIdentitySummary | undefined {
  if (!identity) {
    return undefined;
  }
  const summary: AdoIdentitySummary = {
    ...(identity.id ? { id: identity.id } : {}),
    ...(identity.displayName ? { displayName: identity.displayName } : {}),
    ...(identity.uniqueName ? { uniqueName: identity.uniqueName } : {}),
  };
  return Object.keys(summary).length > 0 ? summary : undefined;
}

/**
 * Safely summarize an unknown identity record by trimming `id`, `displayName`,
 * and `uniqueName` via `asNonEmptyString`. Returns `undefined` for non-records
 * or when all fields are empty/whitespace.
 */
export function summarizeIdentity(
  value: unknown,
): AdoIdentitySummary | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = asNonEmptyString(value['id']);
  const displayName = asNonEmptyString(value['displayName']);
  const uniqueName = asNonEmptyString(value['uniqueName']);
  if (
    id === undefined &&
    displayName === undefined &&
    uniqueName === undefined
  ) {
    return undefined;
  }
  return {
    ...(id !== undefined ? { id } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(uniqueName !== undefined ? { uniqueName } : {}),
  };
}

/**
 * Validate offset-based pagination parameters (`top` in `1..bounds.maxTop`,
 * defaulting to `bounds.defaultTop`; `skip >= 0`, defaulting to `0`).
 */
export function validateOffsetPagination(
  top: number | undefined,
  skip: number | undefined,
  bounds: OffsetPaginationBounds,
): ValidatedOffsetPagination {
  const resolvedTop = top ?? bounds.defaultTop;
  const resolvedSkip = skip ?? 0;

  if (
    !Number.isInteger(resolvedTop) ||
    resolvedTop < 1 ||
    resolvedTop > bounds.maxTop
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid top value '${resolvedTop}'. Must be an integer between 1 and ${bounds.maxTop}.`,
    );
  }
  if (!Number.isInteger(resolvedSkip) || resolvedSkip < 0) {
    throw new AzureDevOpsValidationError(
      `Invalid skip value '${resolvedSkip}'. Must be a non-negative integer.`,
    );
  }
  return { top: resolvedTop, skip: resolvedSkip };
}
