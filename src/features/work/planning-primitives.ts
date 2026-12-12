import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';

const ISO_INPUT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

export interface ParsedDateRange {
  readonly start: Date;
  readonly end: Date;
}

/**
 * Parse an ISO 8601 calendar date (`YYYY-MM-DD`, read as UTC midnight) or an
 * ISO 8601 date-time that carries an explicit `Z` or `+hh:mm` offset. Local
 * time without an offset is rejected so results never depend on the host
 * time zone.
 */
export function parseIsoDateInput(value: unknown, field: string): Date {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  const match = ISO_INPUT_PATTERN.exec(trimmed);
  if (match === null) {
    throw new AzureDevOpsValidationError(
      `Invalid ${field} '${String(value)}': use an ISO 8601 date such as 2026-12-14 or 2026-12-14T00:00:00Z.`,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  const parsed = new Date(trimmed);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    Number.isNaN(parsed.getTime())
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid ${field} '${trimmed}': not a real calendar date or time.`,
    );
  }
  return parsed;
}

/**
 * Parse a start/end pair and require `start <= end`.
 */
export function parseIsoDateRange(
  start: unknown,
  end: unknown,
  startField: string,
  endField: string,
): ParsedDateRange {
  const parsedStart = parseIsoDateInput(start, startField);
  const parsedEnd = parseIsoDateInput(end, endField);
  if (parsedStart.getTime() > parsedEnd.getTime()) {
    throw new AzureDevOpsValidationError(
      `Invalid date range: ${startField} (${parsedStart.toISOString()}) must be on or before ${endField} (${parsedEnd.toISOString()}).`,
    );
  }
  return { start: parsedStart, end: parsedEnd };
}

function isDate(value: unknown): value is Date {
  return Object.prototype.toString.call(value) === '[object Date]';
}

/**
 * Convert a `Date` or date string from the Azure DevOps SDK into an ISO 8601
 * string. Returns `undefined` for missing or unparsable values.
 */
export function toIsoString(value: unknown): string | undefined {
  if (isDate(value)) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  }
  return undefined;
}

/**
 * Locale-independent code point ordering so output is identical on every host.
 */
export function compareText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

/**
 * Round a capacity sum to two decimals so floating point noise such as
 * `0.1 + 0.2` never reaches callers.
 */
export function roundCapacity(value: number): number {
  return Math.round(value * 100) / 100;
}

export function trimmedOrUndefined(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
