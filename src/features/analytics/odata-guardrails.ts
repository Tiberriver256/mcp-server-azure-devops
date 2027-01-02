import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsRateLimitError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/azure-devops-errors.ts';
import type { ApiErrorResponse } from '../../shared/errors/azure-devops-errors.ts';
import {
  extractHeader,
  isSameOrigin,
  parseRetryAfterValue,
} from '../../shared/http/http-primitives.ts';
import {
  ALLOWED_ENTITY_SETS,
  DEFAULT_ANALYTICS_TOP,
  DEFAULT_SELECT_BY_ENTITY_SET,
  HIGH_CARDINALITY_GROUPBY_COLUMNS,
  MAX_ANALYTICS_COLUMNS,
  MAX_ANALYTICS_TOP,
  SNAPSHOT_ENTITY_SETS,
} from './types.ts';
import type {
  AllowedEntitySet,
  AnalyticsScope,
  ODataVersion,
  QueryAnalyticsResult,
} from './types.ts';

const ALLOWED_ENTITY_SET_MAP: ReadonlyMap<string, AllowedEntitySet> = new Map(
  ALLOWED_ENTITY_SETS.map((name) => [name.toLowerCase(), name]),
);

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const UNSUPPORTED_ODATA_OPERATOR_RE =
  /(?:\b(countdistinct)\b|(\$search|\$crossjoin|\$rollup)\b|\b(topcount|topsum|toppercent|bottomcount|bottomsum|bottompercent|isdefined)\s*\()/i;

const GROUPBY_CLAUSE_RE = /\bgroupby\s*\(\s*\(([^)]*)\)/gi;
const NESTED_SELECT_RE = /\$select\s*=\s*([^;)]+)/gi;
const ENTITY_SET_BAD_CHARS_RE = /[()\\/?#\s]/;
const HTTP_STATUS_LINE_RE = /HTTP\/1\.[01]\s+(\d{3})(?:[ \t]+([^\r\n]*))?/i;
const HEADER_BODY_SPLIT_RE = /\r?\n\r?\n/;
const CRLF_OR_LF_RE = /\r?\n/;

const ISO_DATETIME_LITERAL_RE =
  /(?<![0-9A-Za-z-])\d{4}-\d{2}-\d{2}(?:[Tt]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?([Zz]|[+-]\d{2}:\d{2})?(?![0-9A-Za-z-])/g;

/**
 * Strip single-quoted OData string literals (`'...'`, with `''` escapes) so
 * syntax/security validators inspect only OData operators and identifiers.
 */
export function stripODataSingleQuotes(expr: string): string {
  const firstQuote = expr.indexOf("'");
  if (firstQuote === -1) {
    return expr;
  }
  let out = expr.slice(0, firstQuote);
  let i = firstQuote + 1;
  const len = expr.length;
  while (i < len) {
    const closeQuote = expr.indexOf("'", i);
    if (closeQuote === -1) {
      return out;
    }
    if (expr.charCodeAt(closeQuote + 1) === 39) {
      i = closeQuote + 2;
      continue;
    }
    out += "''";
    const nextQuote = expr.indexOf("'", closeQuote + 1);
    if (nextQuote === -1) {
      return out + expr.slice(closeQuote + 1);
    }
    out += expr.slice(closeQuote + 1, nextQuote);
    i = nextQuote + 1;
  }
  return out;
}

/**
 * Return true if an OData expression contains an unclosed single-quoted literal.
 */
export function hasUnclosedODataSingleQuote(expr: string): boolean {
  let pos = expr.indexOf("'");
  if (pos === -1) {
    return false;
  }
  let inQuote = false;
  const len = expr.length;
  while (pos !== -1 && pos < len) {
    if (inQuote && expr.charCodeAt(pos + 1) === 39) {
      pos = expr.indexOf("'", pos + 2);
    } else {
      inQuote = !inQuote;
      pos = expr.indexOf("'", pos + 1);
    }
  }
  return inQuote;
}

function validateBalancedQuotes(clauseName: string, expr?: string): void {
  if (expr && hasUnclosedODataSingleQuote(expr)) {
    throw new AzureDevOpsValidationError(
      `Invalid OData ${clauseName} expression: unbalanced single quote ('). Escape literal apostrophes by doubling them ('').`,
    );
  }
}
export function escapeODataStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Validate an `entitySet` identifier against path traversal, key addressing
 * (`WorkItems(123)`), query/fragment injection, and the known Analytics allowlist.
 */
export function validateEntitySet(rawEntitySet: string): AllowedEntitySet {
  const trimmed = rawEntitySet.trim();
  if (trimmed.length === 0) {
    throw new AzureDevOpsValidationError(
      `entitySet is required. Allowed entity sets: ${ALLOWED_ENTITY_SETS.join(', ')}`,
    );
  }

  if (ENTITY_SET_BAD_CHARS_RE.test(trimmed) || trimmed.includes('..')) {
    throw new AzureDevOpsValidationError(
      `Invalid entitySet '${trimmed}' (VS403483): entity key addressing (e.g. WorkItems(123)), property path addressing, path traversal ('..'), query characters, and whitespace are blocked in Analytics OData queries. Pass a plain entity set name (e.g. 'WorkItems') and use 'filter' instead.`,
    );
  }

  const canonical = ALLOWED_ENTITY_SET_MAP.get(trimmed.toLowerCase());
  if (!canonical) {
    throw new AzureDevOpsValidationError(
      `Invalid or unsupported entitySet '${trimmed}'. Allowed Azure DevOps Analytics entity sets: ${ALLOWED_ENTITY_SETS.join(', ')}`,
    );
  }

  return canonical;
}

/**
 * Validate an optional entitySet identifier for `$metadata` inspection without
 * restricting to the static allowlist (custom/future server entity sets still
 * work if they match safe identifier syntax).
 */
export function validateMetadataEntitySetName(rawEntitySet: string): string {
  const trimmed = rawEntitySet.trim();
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(trimmed)) {
    throw new AzureDevOpsValidationError(
      `Invalid entitySet '${trimmed}': must be a plain alphanumeric OData entity set identifier (no parentheses, slashes, '..', or query characters).`,
    );
  }
  return trimmed;
}

function findDateTimeWithoutTimezoneUnquoted(
  unquoted: string,
): string | undefined {
  if (!unquoted.includes('-')) {
    return undefined;
  }
  ISO_DATETIME_LITERAL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ISO_DATETIME_LITERAL_RE.exec(unquoted)) !== null) {
    if (!match[1]) {
      return match[0];
    }
  }
  return undefined;
}

/**
 * Normalize a list of `$select` column entries (supporting individual names
 * or comma-delimited entries) into trimmed non-empty column names.
 */
export function normalizeSelectColumns(
  select?: readonly string[] | string,
): string[] {
  if (!select) {
    return [];
  }
  const rawItems = typeof select === 'string' ? [select] : select;
  const cols: string[] = [];
  for (const item of rawItems) {
    for (const part of item.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        cols.push(trimmed);
      }
    }
  }
  return cols;
}

function validateUnsupportedOperatorsUnquoted(
  clauseName: string,
  unquoted?: string,
): void {
  if (!unquoted) {
    return;
  }
  const match = UNSUPPORTED_ODATA_OPERATOR_RE.exec(unquoted);
  if (match) {
    const label = (match[1] ?? match[2] ?? match[3] ?? match[0]).toLowerCase();
    throw new AzureDevOpsValidationError(
      `Unsupported OData operator '${label}' in ${clauseName} (VS403483): Azure DevOps Analytics does not support ${label}.`,
    );
  }
}

function validateHighCardinalityGroupByUnquoted(unquoted: string): void {
  GROUPBY_CLAUSE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = GROUPBY_CLAUSE_RE.exec(unquoted)) !== null) {
    const rawList = match[1];
    if (rawList === undefined) {
      continue;
    }
    for (const part of rawList.split(',')) {
      const col = part.trim();
      if (col.length === 0) {
        continue;
      }
      const lower = col.toLowerCase();
      let leaf = lower;
      if (lower.includes('/')) {
        for (const rawSeg of lower.split('/')) {
          const seg = rawSeg.trim();
          if (seg.length === 0) {
            continue;
          }
          if (FORBIDDEN_PROTO_KEYS.has(seg)) {
            throw new AzureDevOpsValidationError(
              `Invalid groupby property '${col}' (VS403483): forbidden property segment '${seg}'.`,
            );
          }
          leaf = seg;
        }
      } else if (FORBIDDEN_PROTO_KEYS.has(lower)) {
        throw new AzureDevOpsValidationError(
          `Invalid groupby property '${col}' (VS403483): forbidden property segment '${lower}'.`,
        );
      }
      if (
        HIGH_CARDINALITY_GROUPBY_COLUMNS.has(lower) ||
        HIGH_CARDINALITY_GROUPBY_COLUMNS.has(leaf)
      ) {
        throw new AzureDevOpsValidationError(
          `Blocked high-cardinality groupby column '${col}' (VS403522): Azure DevOps Analytics rejects groupby() on unique key / high-cardinality fields such as WorkItemId, Title, PipelineRunId, or TestResultId. Group by lower-cardinality dimensions (e.g. State, WorkItemType, Area/AreaPath, DateSK) or use a filtered $select query instead.`,
        );
      }
    }
  }
}

function countExpandedSelectColumnsUnquoted(unquoted?: string): number {
  if (!unquoted || !unquoted.includes('$')) {
    return 0;
  }
  NESTED_SELECT_RE.lastIndex = 0;
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = NESTED_SELECT_RE.exec(unquoted)) !== null) {
    const rawList = match[1];
    if (rawList === undefined) {
      continue;
    }
    for (const part of rawList.split(',')) {
      if (part.trim().length > 0) {
        count += 1;
      }
    }
  }
  return count;
}

export interface ValidatedAnalyticsQuery {
  readonly entitySet: AllowedEntitySet;
  readonly selectColumns: readonly string[];
  readonly appliedDefaultSelect?: readonly string[] | undefined;
  readonly filter?: string | undefined;
  readonly apply?: string | undefined;
  readonly expand?: string | undefined;
  readonly orderby?: string | undefined;
  readonly top: number;
  readonly skip?: number | undefined;
  readonly count?: boolean | undefined;
}

export interface RawAnalyticsQueryInput {
  readonly entitySet: string;
  readonly select?: readonly string[] | string | undefined;
  readonly filter?: string | undefined;
  readonly apply?: string | undefined;
  readonly expand?: string | undefined;
  readonly orderby?: string | undefined;
  readonly top?: number | undefined;
  readonly skip?: number | undefined;
  readonly count?: boolean | undefined;
}

/**
 * Run all client-side Poka-Yoke guardrails on a `query_analytics` request
 * BEFORE any HTTP call is issued.
 */
export function validateAnalyticsQuery(
  input: RawAnalyticsQueryInput,
): ValidatedAnalyticsQuery {
  // Guard #1: strict entitySet allowlist + block key addressing & traversal
  const entitySet = validateEntitySet(input.entitySet);

  const filter = input.filter?.trim() || undefined;
  const apply = input.apply?.trim() || undefined;
  const expand = input.expand?.trim() || undefined;
  const orderby = input.orderby?.trim() || undefined;

  // Guard #1b: reject unbalanced single quotes before stripping literals
  validateBalancedQuotes('filter', filter);
  validateBalancedQuotes('apply', apply);
  validateBalancedQuotes('expand', expand);
  validateBalancedQuotes('orderby', orderby);

  // Strip OData single-quoted string literals once per clause and reuse across all guards
  const unquotedFilter = filter ? stripODataSingleQuotes(filter) : undefined;
  const unquotedApply = apply ? stripODataSingleQuotes(apply) : undefined;
  const unquotedExpand = expand ? stripODataSingleQuotes(expand) : undefined;
  const unquotedOrderby = orderby ? stripODataSingleQuotes(orderby) : undefined;

  // Guard #2: block non-aggregated queries on *Snapshot entities
  if (SNAPSHOT_ENTITY_SETS.has(entitySet)) {
    if (!unquotedApply || !/\baggregate\s*\(/i.test(unquotedApply)) {
      throw new AzureDevOpsValidationError(
        `Non-aggregated queries against snapshot entity '${entitySet}' are blocked (VS403483). Snapshot entities require a server-side $apply aggregation (for example: "groupby((DateSK,State),aggregate($count as ItemCount))").`,
      );
    }
  }

  // Guard #3: block $expand containing Revisions on WorkItems
  if (entitySet === 'WorkItems' && unquotedExpand) {
    if (/\brevisions\b/i.test(unquotedExpand)) {
      throw new AzureDevOpsValidationError(
        `Expanding 'Revisions' on WorkItems is blocked by Azure DevOps Analytics (VS403483). Query the 'WorkItemRevisions' entity set directly instead (filtered by WorkItemId or RevisedDateSK).`,
      );
    }
  }

  // Guard #4: block unsupported OData clauses/functions across all query options
  validateUnsupportedOperatorsUnquoted('apply', unquotedApply);
  validateUnsupportedOperatorsUnquoted('filter', unquotedFilter);
  validateUnsupportedOperatorsUnquoted('expand', unquotedExpand);
  validateUnsupportedOperatorsUnquoted('orderby', unquotedOrderby);

  // Guard #5: block high-cardinality unique-key groupby (VS403522)
  if (unquotedApply) {
    validateHighCardinalityGroupByUnquoted(unquotedApply);
  }

  // Guard #6: validate DateTimeOffset literals include timezone offset (VS403494)
  const badFilterDate = unquotedFilter
    ? findDateTimeWithoutTimezoneUnquoted(unquotedFilter)
    : undefined;
  if (badFilterDate) {
    throw new AzureDevOpsValidationError(
      `DateTimeOffset literal '${badFilterDate}' in filter is missing a timezone offset (VS403494). Use ISO 8601 with explicit UTC 'Z' or offset '±HH:MM' (for example: '2026-11-01T00:00:00Z' or '2026-11-01T00:00:00+05:30').`,
    );
  }
  const badApplyDate = unquotedApply
    ? findDateTimeWithoutTimezoneUnquoted(unquotedApply)
    : undefined;
  if (badApplyDate) {
    throw new AzureDevOpsValidationError(
      `DateTimeOffset literal '${badApplyDate}' in apply is missing a timezone offset (VS403494). Use ISO 8601 with explicit UTC 'Z' or offset '±HH:MM' (for example: '2026-11-01T00:00:00Z' or '2026-11-01T00:00:00+05:30').`,
    );
  }

  // Guard #7: column limit (<= 800, VS403670) + safe bounded default $select
  let selectColumns = normalizeSelectColumns(input.select);
  let appliedDefaultSelect: readonly string[] | undefined;

  if (selectColumns.length === 0 && !apply) {
    const defaults = DEFAULT_SELECT_BY_ENTITY_SET[entitySet];
    if (defaults && defaults.length > 0) {
      selectColumns = [...defaults];
      appliedDefaultSelect = defaults;
    } else {
      throw new AzureDevOpsValidationError(
        `Querying '${entitySet}' requires an explicit 'select' or 'apply' parameter to prevent exceeding Azure DevOps Analytics' 800-column limit (VS403670).`,
      );
    }
  }

  const totalSelectedColumns =
    selectColumns.length + countExpandedSelectColumnsUnquoted(unquotedExpand);
  if (totalSelectedColumns > MAX_ANALYTICS_COLUMNS) {
    throw new AzureDevOpsValidationError(
      `Query selects ${totalSelectedColumns} columns, exceeding Azure DevOps Analytics' maximum limit of ${MAX_ANALYTICS_COLUMNS} columns (VS403670). Reduce columns in 'select' (and nested $select inside 'expand') to ${MAX_ANALYTICS_COLUMNS} or fewer.`,
    );
  }

  // Guard #8: hard $top cap (1..1000) and non-negative $skip
  const top = input.top ?? DEFAULT_ANALYTICS_TOP;
  if (!Number.isInteger(top) || top < 1 || top > MAX_ANALYTICS_TOP) {
    throw new AzureDevOpsValidationError(
      `Invalid 'top' value (${String(input.top)}): must be an integer between 1 and ${MAX_ANALYTICS_TOP} (max ${MAX_ANALYTICS_TOP} rows per query).`,
    );
  }

  if (
    input.skip !== undefined &&
    (!Number.isInteger(input.skip) || input.skip < 0)
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid 'skip' value (${String(input.skip)}): must be a non-negative integer.`,
    );
  }

  return {
    entitySet,
    selectColumns,
    appliedDefaultSelect,
    filter,
    apply,
    expand,
    orderby,
    top,
    skip: input.skip,
    count: input.count,
  };
}

/**
 * Validate a caller-supplied `@odata.nextLink` against the Analytics origin
 * before issuing any request (prevents SSRF and Authorization header leakage).
 */
export function validateSameOriginNextLink(
  nextLink: string,
  analyticsBaseUrl: string,
  expectedODataBaseUrl?: string,
  expectedEntitySet?: string,
): string {
  const trimmed = nextLink.trim();
  if (!isSameOrigin(trimmed, analyticsBaseUrl)) {
    throw new AzureDevOpsValidationError(
      `Rejected untrusted cross-origin nextLink: pagination URLs must share the exact same-origin scheme, host, and port as the configured Azure DevOps Analytics endpoint.`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AzureDevOpsValidationError(
      `Invalid nextLink URL: expected a valid same-origin Azure DevOps OData pagination URL.`,
    );
  }

  if (!/\/_odata\//i.test(parsed.pathname)) {
    throw new AzureDevOpsValidationError(
      `Rejected untrusted nextLink: URL path must target an Azure DevOps Analytics '/_odata/' endpoint.`,
    );
  }

  if (expectedODataBaseUrl) {
    const basePath = new URL(expectedODataBaseUrl).pathname.replace(/\/+$/, '');
    const expectedPrefix = expectedEntitySet
      ? `${basePath}/${encodeURIComponent(expectedEntitySet)}`
      : `${basePath}/`;
    const normalizedPath = parsed.pathname.toLowerCase();
    const normalizedPrefix = expectedPrefix.toLowerCase();
    const matchesPrefix = expectedEntitySet
      ? normalizedPath.replace(/\/+$/, '') === normalizedPrefix
      : normalizedPath.startsWith(normalizedPrefix);
    if (!matchesPrefix) {
      throw new AzureDevOpsValidationError(
        `Rejected out-of-scope nextLink: pagination URL must stay within the configured Analytics scope and entity set.`,
      );
    }
  }

  return trimmed;
}

const ALLOWED_NEXT_LINK_QUERY_PARAMS: ReadonlySet<string> = new Set([
  '$select',
  '$filter',
  '$apply',
  '$expand',
  '$orderby',
  '$top',
  '$skip',
  '$count',
  '$skiptoken',
  'skiptoken',
]);
const ALLOWED_NEXT_LINK_QUERY_PARAMS_LABEL = Array.from(
  ALLOWED_NEXT_LINK_QUERY_PARAMS,
).join(', ');

function parseStrictODataInteger(raw: string, paramName: string): number {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new AzureDevOpsValidationError(
      `Invalid '${paramName}' query option in nextLink ('${raw}'): must be an integer.`,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    throw new AzureDevOpsValidationError(
      `Invalid '${paramName}' query option in nextLink ('${raw}'): must be a safe integer.`,
    );
  }
  return parsed;
}

/**
 * Validate all query options embedded in a caller-supplied `@odata.nextLink`
 * against the same Analytics guardrails (`validateAnalyticsQuery`) — including
 * `$expand` column & nested `$select` checks — and reject unsupported OData
 * system query options (`$search`, `$format`, `$compute`, `$levels`) as well as
 * duplicate parameters.
 */
export function validateNextLinkQueryOptions(
  nextLink: string,
  entitySet: string,
): ValidatedAnalyticsQuery {
  let parsed: URL;
  try {
    parsed = new URL(nextLink);
  } catch {
    throw new AzureDevOpsValidationError(
      `Invalid nextLink URL: expected a valid same-origin Azure DevOps OData pagination URL.`,
    );
  }

  const seenParams = new Map<string, string>();
  for (const [rawKey, rawValue] of parsed.searchParams.entries()) {
    const key = rawKey.toLowerCase();
    if (!ALLOWED_NEXT_LINK_QUERY_PARAMS.has(key)) {
      throw new AzureDevOpsValidationError(
        `Rejected nextLink with forbidden or unsupported query option '${rawKey}': allowed nextLink query options are ${ALLOWED_NEXT_LINK_QUERY_PARAMS_LABEL}.`,
      );
    }
    if (seenParams.has(key)) {
      throw new AzureDevOpsValidationError(
        `Rejected nextLink with duplicate query option '${rawKey}'.`,
      );
    }
    seenParams.set(key, rawValue);
  }

  const rawTop = seenParams.get('$top');
  const top =
    rawTop !== undefined ? parseStrictODataInteger(rawTop, '$top') : undefined;

  const rawSkip = seenParams.get('$skip');
  const skip =
    rawSkip !== undefined
      ? parseStrictODataInteger(rawSkip, '$skip')
      : undefined;

  const rawCount = seenParams.get('$count');
  let count: boolean | undefined;
  if (rawCount !== undefined) {
    const normalizedCount = rawCount.trim().toLowerCase();
    if (normalizedCount !== 'true' && normalizedCount !== 'false') {
      throw new AzureDevOpsValidationError(
        `Invalid '$count' query option in nextLink ('${rawCount}'): must be 'true' or 'false'.`,
      );
    }
    count = normalizedCount === 'true';
  }

  return validateAnalyticsQuery({
    entitySet,
    select: seenParams.get('$select'),
    filter: seenParams.get('$filter'),
    apply: seenParams.get('$apply'),
    expand: seenParams.get('$expand'),
    orderby: seenParams.get('$orderby'),
    top,
    skip,
    count,
  });
}

/**
 * Build the Analytics OData base URL for either project scope (default) or
 * organization/collection scope.
 */
export function buildODataBaseUrl(params: {
  analyticsBaseUrl: string;
  scope: AnalyticsScope;
  projectId?: string | undefined;
  version: ODataVersion;
}): string {
  const cleanBase = params.analyticsBaseUrl.replace(/\/+$/, '');
  if (params.scope === 'project') {
    if (!params.projectId) {
      throw new AzureDevOpsValidationError(
        'projectId is required for project-scoped Analytics queries (provide projectId, set AZURE_DEVOPS_DEFAULT_PROJECT, or explicitly set scope: "organization").',
      );
    }
    return `${cleanBase}/${encodeURIComponent(params.projectId)}/_odata/${encodeURIComponent(params.version)}`;
  }
  return `${cleanBase}/_odata/${encodeURIComponent(params.version)}`;
}

/**
 * Build OData query parameters dictionary for a validated query.
 */
export function buildODataQueryParams(
  query: ValidatedAnalyticsQuery,
): Record<string, string | number | boolean | undefined> {
  return {
    $select:
      query.selectColumns.length > 0
        ? query.selectColumns.join(',')
        : undefined,
    $filter: query.filter,
    $apply: query.apply,
    $expand: query.expand,
    $orderby: query.orderby,
    $top: query.top,
    $skip: query.skip,
    $count: query.count ? 'true' : undefined,
  };
}

/**
 * Derive an OData-service-relative path + query string (for example
 * `WorkItems?$select=WorkItemId`) from a full OData URL and its service base URL.
 */
export function extractODataServiceRelativeTarget(
  targetUrl: string,
  odataBaseUrl: string,
): string {
  const parsed = new URL(targetUrl);
  const basePrefix = `${new URL(odataBaseUrl).pathname.replace(/\/+$/, '')}/`;
  const serviceRelativePath = parsed.pathname
    .toLowerCase()
    .startsWith(basePrefix.toLowerCase())
    ? parsed.pathname.slice(basePrefix.length)
    : parsed.pathname.replace(/^\/+/, '');
  return `${serviceRelativePath}${parsed.search}`;
}

/**
 * Build a single-operation `multipart/mixed` OData v4 `$batch` request payload.
 * Azure DevOps Analytics allows at most 1 GET operation per `$batch` POST,
 * specifically to bypass the 3,000-character GET URL limit.
 */
export function buildSingleOpBatchPayload(
  relativeTargetUrl: string,
  boundary: string,
): {
  boundary: string;
  contentType: string;
  body: string;
} {
  if (
    relativeTargetUrl.includes('\r') ||
    relativeTargetUrl.includes('\n') ||
    relativeTargetUrl.includes('\u0000')
  ) {
    throw new AzureDevOpsValidationError(
      'Invalid OData $batch target URL: CR, LF, and NUL characters are forbidden.',
    );
  }
  if (
    boundary.trim().length === 0 ||
    boundary.includes('\u0000') ||
    /[\r\n\s;"]/.test(boundary)
  ) {
    throw new AzureDevOpsValidationError(
      'Invalid OData $batch boundary: must be a non-empty token without whitespace, quotes, semicolons, CR, LF, or NUL.',
    );
  }
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/http\r\n` +
    `Content-Transfer-Encoding: binary\r\n\r\n` +
    `GET ${relativeTargetUrl} HTTP/1.1\r\n` +
    `Accept: application/json\r\n\r\n` +
    `--${boundary}--\r\n`;

  return {
    boundary,
    contentType: `multipart/mixed; boundary=${boundary}`,
    body,
  };
}

export interface ParsedBatchInnerResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Record<string, string>;
  readonly data: unknown;
}

/**
 * Parse a single-operation OData v4 `multipart/mixed` `$batch` response.
 */
export function parseSingleOpBatchResponse(
  responseBody: string,
  contentTypeHeader?: string,
): ParsedBatchInnerResponse {
  const ct = contentTypeHeader ?? '';
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(ct);
  let boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];

  if (!boundary) {
    const firstBoundaryMatch = /^--([^\r\n]+)/m.exec(responseBody);
    boundary = firstBoundaryMatch?.[1]?.trim();
  }

  if (!boundary) {
    throw new AzureDevOpsError(
      'Failed to parse OData $batch response: missing multipart boundary.',
    );
  }

  const marker = `--${boundary}`;
  const markerLen = marker.length;
  const bodyLen = responseBody.length;

  const findNextDelimiter = (
    fromIndex: number,
  ): { start: number; end: number } | null => {
    let searchPos = fromIndex;
    while (searchPos < bodyLen) {
      const idx = responseBody.indexOf(marker, searchPos);
      if (idx === -1) {
        return null;
      }
      // Must start at index 0 or immediately after \n (with optional preceding \r)
      let delimStart = idx;
      if (idx > 0) {
        if (responseBody.charCodeAt(idx - 1) !== 10) {
          searchPos = idx + 1;
          continue;
        }
        delimStart =
          idx >= 2 && responseBody.charCodeAt(idx - 2) === 13
            ? idx - 2
            : idx - 1;
      }
      let after = idx + markerLen;
      if (
        after + 1 < bodyLen &&
        responseBody.charCodeAt(after) === 45 &&
        responseBody.charCodeAt(after + 1) === 45
      ) {
        after += 2;
      }
      if (
        after === bodyLen ||
        responseBody.charCodeAt(after) === 10 ||
        responseBody.charCodeAt(after) === 13
      ) {
        return { start: delimStart, end: after };
      }
      searchPos = idx + 1;
    }
    return null;
  };

  let partStart = 0;
  let reachedEnd = false;
  while (!reachedEnd) {
    const nextDelim = findNextDelimiter(partStart);
    const rawPart = nextDelim
      ? responseBody.slice(partStart, nextDelim.start)
      : responseBody.slice(partStart);
    if (nextDelim) {
      partStart = nextDelim.end;
    } else {
      reachedEnd = true;
    }

    const trimmed = rawPart.trim();
    if (!trimmed || trimmed === '--') {
      continue;
    }

    const statusLineMatch = HTTP_STATUS_LINE_RE.exec(trimmed);
    if (!statusLineMatch) {
      continue;
    }

    const statusCode = statusLineMatch[1];
    if (statusCode === undefined) {
      continue;
    }
    const status = Number.parseInt(statusCode, 10);
    const statusText = (statusLineMatch[2] ?? '').trim();
    const afterStatus = trimmed.slice(
      statusLineMatch.index + statusLineMatch[0].length,
    );

    const headerBodySplit = HEADER_BODY_SPLIT_RE.exec(afterStatus);
    const rawHeaders = headerBodySplit
      ? afterStatus.slice(0, headerBodySplit.index)
      : '';
    const rawInnerBody = headerBodySplit
      ? afterStatus.slice(headerBodySplit.index + headerBodySplit[0].length)
      : '';

    const headers: Record<string, string> = {};
    for (const line of rawHeaders.split(CRLF_OR_LF_RE)) {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        const key = line.slice(0, colonIdx).trim().toLowerCase();
        const val = line.slice(colonIdx + 1).trim();
        headers[key] = val;
      }
    }

    const bodyTrimmed = rawInnerBody.trim();
    let data: unknown = undefined;
    if (bodyTrimmed.length > 0) {
      try {
        data = JSON.parse(bodyTrimmed);
      } catch {
        data = bodyTrimmed;
      }
    }

    return {
      status,
      statusText,
      headers,
      data,
    };
  }

  throw new AzureDevOpsError(
    'Failed to parse OData $batch response: no inner HTTP response part found.',
  );
}

export interface ExtractedODataErrorDetails {
  readonly code?: string | undefined;
  readonly message?: string | undefined;
  readonly apiData?: ApiErrorResponse | undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function extractODataErrorDetails(
  responseData: unknown,
): ExtractedODataErrorDetails {
  if (!isPlainRecord(responseData)) {
    return {};
  }

  const apiData: ApiErrorResponse = { ...responseData };
  const nestedError = responseData['error'];
  if (isPlainRecord(nestedError)) {
    const code =
      typeof nestedError['code'] === 'string' &&
      nestedError['code'].trim().length > 0
        ? nestedError['code'].trim()
        : undefined;
    const message =
      typeof nestedError['message'] === 'string' &&
      nestedError['message'].trim().length > 0
        ? nestedError['message'].trim()
        : undefined;
    return { code, message, apiData };
  }

  const topMessage =
    typeof responseData['message'] === 'string' &&
    responseData['message'].trim().length > 0
      ? responseData['message'].trim()
      : undefined;

  return { message: topMessage, apiData };
}

function normalizeRows(rawValue: unknown): Record<string, unknown>[] {
  if (!Array.isArray(rawValue)) {
    return [];
  }
  const rows: Record<string, unknown>[] = [];
  for (const item of rawValue) {
    if (isPlainRecord(item)) {
      rows.push(item);
    }
  }
  return rows;
}

/**
 * Format and validate a raw OData query response payload into a
 * `QueryAnalyticsResult`, normalizing rows and stripping any untrusted
 * cross-origin or out-of-scope `@odata.nextLink`.
 */
export function formatODataQueryResult(params: {
  payload: unknown;
  entitySet: string;
  scope: AnalyticsScope;
  projectId?: string | undefined;
  version: ODataVersion;
  analyticsBaseUrl: string;
  odataBaseUrl: string;
  usedBatch: boolean;
  appliedDefaultSelect?: readonly string[] | undefined;
}): QueryAnalyticsResult {
  if (!isPlainRecord(params.payload)) {
    throw new AzureDevOpsError(
      `Unexpected non-object OData response from Analytics entitySet '${params.entitySet}'.`,
    );
  }

  const rows = normalizeRows(params.payload['value']);
  const odataContext =
    typeof params.payload['@odata.context'] === 'string'
      ? params.payload['@odata.context']
      : undefined;
  const odataCount =
    typeof params.payload['@odata.count'] === 'number' &&
    Number.isFinite(params.payload['@odata.count'])
      ? params.payload['@odata.count']
      : undefined;

  const warnings: string[] = [];
  let safeNextLink: string | undefined;
  let nextLinkBlocked = false;

  const rawNextLink = params.payload['@odata.nextLink'];
  if (typeof rawNextLink === 'string' && rawNextLink.trim().length > 0) {
    try {
      safeNextLink = validateSameOriginNextLink(
        rawNextLink,
        params.analyticsBaseUrl,
        params.odataBaseUrl,
        params.entitySet,
      );
    } catch {
      nextLinkBlocked = true;
      warnings.push(
        'Stripped untrusted cross-origin or out-of-scope @odata.nextLink from Analytics response.',
      );
    }
  }

  return {
    entitySet: params.entitySet,
    scope: params.scope,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    version: params.version,
    ...(odataContext !== undefined ? { '@odata.context': odataContext } : {}),
    ...(odataCount !== undefined ? { '@odata.count': odataCount } : {}),
    ...(safeNextLink !== undefined ? { '@odata.nextLink': safeNextLink } : {}),
    ...(nextLinkBlocked ? { nextLinkBlocked: true } : {}),
    ...(params.usedBatch ? { usedBatch: true } : {}),
    ...(params.appliedDefaultSelect
      ? { appliedDefaultSelect: params.appliedDefaultSelect }
      : {}),
    returnedCount: rows.length,
    value: rows,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * Pure mapping from an Analytics HTTP status + payload into an actionable
 * `AzureDevOpsError` (404 disabled/extension/version, 403 View analytics /
 * vso.analytics, 429 throttling, TF400733 timeout, VS403* codes).
 */
export function mapAnalyticsStatusError(params: {
  readonly status: number;
  readonly message: string;
  readonly responseData?: unknown;
  readonly headers?: Record<string, string>;
  readonly context: string;
  readonly version: ODataVersion;
  readonly nowMs: number;
}): AzureDevOpsError {
  const details = extractODataErrorDetails(params.responseData);
  const baseMessage = details.message ?? params.message;
  const combinedText = `${details.code ?? ''} ${baseMessage}`;

  if (/TF400733/i.test(combinedText)) {
    return new AzureDevOpsError(
      `Analytics query timed out while ${params.context} (TF400733): ${baseMessage}. Narrow the date range in 'filter', aggregate server-side with 'apply', or reduce '$expand' joins.`,
    );
  }

  switch (params.status) {
    case 400:
    case 412: {
      let hint = '';
      if (/VS403670/i.test(combinedText)) {
        hint =
          " Hint: Pass explicit 'select' (including nested $select in 'expand') with 800 or fewer columns.";
      } else if (/VS403494/i.test(combinedText)) {
        hint =
          " Hint: Include an explicit timezone offset ('Z' or '±HH:MM') on all DateTimeOffset literals.";
      } else if (/VS403522/i.test(combinedText)) {
        hint =
          ' Hint: Avoid grouping by high-cardinality unique key columns (such as WorkItemId or Title).';
      }
      return new AzureDevOpsValidationError(
        `Invalid Analytics OData query while ${params.context}: ${baseMessage}${hint}`,
        details.apiData,
      );
    }
    case 203:
    case 401:
      return new AzureDevOpsAuthenticationError(
        `Authentication failed while ${params.context}: ${baseMessage}. Verify your PAT or Microsoft Entra ID credentials.`,
      );
    case 403:
      return new AzureDevOpsPermissionError(
        `Permission denied while ${params.context} (HTTP 403): ${baseMessage}. Analytics requires the 'View analytics' project permission (Stakeholder access level is not permitted) and PAT scope 'Analytics (Read)' (vso.analytics). If using scope: 'organization', ensure access to all projects or switch to project scope.`,
      );
    case 404:
      return new AzureDevOpsResourceNotFoundError(
        `Analytics OData endpoint not available while ${params.context} (HTTP 404): ${baseMessage}. Analytics may not be enabled or installed on this server (Azure DevOps Server requires the Analytics extension), OData version '${params.version}' may not be supported (try 'v3.0-preview' or 'v2.0'), or the project/entitySet may not exist.`,
      );
    case 429:
      return new AzureDevOpsRateLimitError(
        `Analytics rate limit exceeded while ${params.context} (HTTP 429): ${baseMessage}. Reduce query volume, narrow date filters, or aggregate server-side with '$apply'.`,
        parseRetryAfterValue(
          extractHeader(params.headers, 'retry-after'),
          params.nowMs,
        ),
      );
    case 503:
    case 504:
      return new AzureDevOpsError(
        `Analytics service temporarily unavailable or timed out while ${params.context} (HTTP ${params.status}): ${baseMessage}. Retry with a narrower date range or '$apply' aggregation.`,
      );
    default:
      return new AzureDevOpsError(
        `Analytics OData request failed while ${params.context} (HTTP ${params.status}): ${baseMessage}`,
      );
  }
}
