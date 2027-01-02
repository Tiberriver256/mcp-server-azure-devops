import { isDate } from '../../shared/domain/ado-normalization.ts';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';

export const DEFAULT_SAVED_QUERY_EXPAND = 'wiql';
export const DEFAULT_SAVED_QUERY_DEPTH = 1;
export const MAX_SAVED_QUERY_DEPTH = 2;
export const DEFAULT_SAVED_QUERY_TOP = 50;
export const MAX_SAVED_QUERY_TOP = 200;

/**
 * Numeric values mirror `QueryExpand` from `azure-devops-node-api`; a
 * differential test pins them to the SDK enum.
 */
export const SAVED_QUERY_EXPAND_VALUES = {
  none: 0,
  wiql: 1,
  clauses: 2,
  all: 3,
  minimal: 4,
} as const;

export type SavedQueryType = 'flat' | 'tree' | 'oneHop';

/**
 * Names mirror `QueryType` from `azure-devops-node-api`.
 */
const QUERY_TYPE_NAMES: Readonly<Record<number, SavedQueryType>> = {
  1: 'flat',
  2: 'tree',
  3: 'oneHop',
};

/**
 * Normalize an Azure DevOps `QueryType` enum value or string name to a known
 * saved query type (`flat`, `tree`, or `oneHop`).
 */
export function normalizeQueryType(
  queryType: number | string | null | undefined,
): SavedQueryType | undefined {
  if (typeof queryType === 'number') {
    return QUERY_TYPE_NAMES[queryType];
  }
  if (typeof queryType === 'string') {
    const normalized = queryType.trim().toLowerCase();
    if (normalized === 'flat') {
      return 'flat';
    }
    if (normalized === 'tree') {
      return 'tree';
    }
    if (normalized === 'onehop') {
      return 'oneHop';
    }
  }
  return undefined;
}

export type SavedQueryExpand = keyof typeof SAVED_QUERY_EXPAND_VALUES;

export interface SavedQueryInput {
  readonly query?: string | undefined;
  readonly expand?: SavedQueryExpand | undefined;
  readonly depth?: number | undefined;
  readonly execute?: boolean | undefined;
  readonly top?: number | undefined;
}

export interface SavedQueryPlan {
  readonly query?: string;
  readonly expand: SavedQueryExpand;
  readonly expandValue: number;
  readonly depth: number;
  readonly execute: boolean;
  readonly top: number;
}

/**
 * Validate and default `get_saved_query` input. `execute` needs a concrete
 * `query` because root folder listings have nothing to run.
 */
export function planSavedQuery(input: SavedQueryInput): SavedQueryPlan {
  const query = input.query?.trim() || undefined;
  const expand = input.expand ?? DEFAULT_SAVED_QUERY_EXPAND;
  const depth = input.depth ?? DEFAULT_SAVED_QUERY_DEPTH;
  const top = input.top ?? DEFAULT_SAVED_QUERY_TOP;
  const execute = input.execute ?? false;

  if (!Number.isInteger(depth) || depth < 0 || depth > MAX_SAVED_QUERY_DEPTH) {
    throw new AzureDevOpsValidationError(
      `depth must be an integer between 0 and ${MAX_SAVED_QUERY_DEPTH}`,
    );
  }
  if (!Number.isInteger(top) || top < 1 || top > MAX_SAVED_QUERY_TOP) {
    throw new AzureDevOpsValidationError(
      `top must be an integer between 1 and ${MAX_SAVED_QUERY_TOP}`,
    );
  }
  if (execute && query === undefined) {
    throw new AzureDevOpsValidationError(
      'execute requires query (a saved query ID or path); omit execute when listing root query folders',
    );
  }

  return {
    ...(query === undefined ? {} : { query }),
    expand,
    expandValue: SAVED_QUERY_EXPAND_VALUES[expand],
    depth,
    execute,
    top,
  };
}

export interface QueryItemLike {
  readonly id?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly isFolder?: boolean | null | undefined;
  readonly isPublic?: boolean | null | undefined;
  readonly isInvalidSyntax?: boolean | null | undefined;
  readonly hasChildren?: boolean | null | undefined;
  readonly queryType?: number | string | null | undefined;
  readonly wiql?: string | null | undefined;
  readonly columns?:
    | ReadonlyArray<{
        readonly referenceName?: string | null | undefined;
      } | null>
    | null
    | undefined;
  readonly sortColumns?:
    | ReadonlyArray<{
        readonly descending?: boolean | null | undefined;
        readonly field?: {
          readonly referenceName?: string | null | undefined;
        } | null;
      } | null>
    | null
    | undefined;
  readonly clauses?: unknown;
  readonly sourceClauses?: unknown;
  readonly targetClauses?: unknown;
  readonly linkClauses?: unknown;
  readonly createdDate?: Date | string | null | undefined;
  readonly lastModifiedDate?: Date | string | null | undefined;
  readonly children?: ReadonlyArray<QueryItemLike | null> | null | undefined;
}

export interface SavedQueryItem {
  id?: string;
  name?: string;
  path?: string;
  isFolder: boolean;
  isPublic?: boolean;
  isInvalidSyntax?: boolean;
  hasChildren?: boolean;
  queryType?: string;
  wiql?: string;
  columns?: string[];
  sortColumns?: Array<{ field: string; descending: boolean }>;
  clauses?: unknown;
  sourceClauses?: unknown;
  targetClauses?: unknown;
  linkClauses?: unknown;
  createdDate?: string;
  lastModifiedDate?: string;
  children?: SavedQueryItem[];
}

function toIso(value: Date | string | null | undefined): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (isDate(value)) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  return undefined;
}

function isTypedArray<T>(
  value: readonly T[] | null | undefined,
): value is readonly T[] {
  return Array.isArray(value);
}

/**
 * Convert an SDK `QueryHierarchyItem` into the stable output shape: numeric
 * enums become names, dates become ISO strings, and unset fields are dropped.
 */
export function normalizeQueryItem(item: QueryItemLike): SavedQueryItem {
  const createdDate = toIso(item.createdDate);
  const lastModifiedDate = toIso(item.lastModifiedDate);
  return {
    isFolder: item.isFolder === true,
    ...(typeof item.id === 'string' ? { id: item.id } : {}),
    ...(typeof item.name === 'string' ? { name: item.name } : {}),
    ...(typeof item.path === 'string' ? { path: item.path } : {}),
    ...(typeof item.isPublic === 'boolean' ? { isPublic: item.isPublic } : {}),
    ...(typeof item.isInvalidSyntax === 'boolean'
      ? { isInvalidSyntax: item.isInvalidSyntax }
      : {}),
    ...(typeof item.hasChildren === 'boolean'
      ? { hasChildren: item.hasChildren }
      : {}),
    ...(typeof item.queryType === 'number'
      ? {
          queryType: QUERY_TYPE_NAMES[item.queryType] ?? String(item.queryType),
        }
      : typeof item.queryType === 'string'
        ? { queryType: item.queryType }
        : {}),
    ...(typeof item.wiql === 'string' ? { wiql: item.wiql } : {}),
    ...(isTypedArray(item.columns)
      ? {
          columns: item.columns.flatMap((c) =>
            typeof c?.referenceName === 'string' && c.referenceName.length > 0
              ? [c.referenceName]
              : [],
          ),
        }
      : {}),
    ...(isTypedArray(item.sortColumns)
      ? {
          sortColumns: item.sortColumns.flatMap((c) =>
            typeof c?.field?.referenceName === 'string' &&
            c.field.referenceName.length > 0
              ? [
                  {
                    field: c.field.referenceName,
                    descending: c.descending === true,
                  },
                ]
              : [],
          ),
        }
      : {}),
    ...(item.clauses !== undefined && item.clauses !== null
      ? { clauses: item.clauses }
      : {}),
    ...(item.sourceClauses !== undefined && item.sourceClauses !== null
      ? { sourceClauses: item.sourceClauses }
      : {}),
    ...(item.targetClauses !== undefined && item.targetClauses !== null
      ? { targetClauses: item.targetClauses }
      : {}),
    ...(item.linkClauses !== undefined && item.linkClauses !== null
      ? { linkClauses: item.linkClauses }
      : {}),
    ...(createdDate === undefined ? {} : { createdDate }),
    ...(lastModifiedDate === undefined ? {} : { lastModifiedDate }),
    ...(isTypedArray(item.children)
      ? {
          children: item.children
            .filter((child): child is QueryItemLike => child !== null)
            .map(normalizeQueryItem),
        }
      : {}),
  };
}

export type QueryExecutionPlan =
  | { readonly kind: 'wiql'; readonly wiql: string }
  | { readonly kind: 'queryId'; readonly queryId: string };

/**
 * Decide how to run a fetched saved query. Prefer the returned WIQL text and
 * fall back to `queryById` when the WIQL was not expanded.
 */
export function planQueryExecution(item: QueryItemLike): QueryExecutionPlan {
  if (item.isFolder === true) {
    throw new AzureDevOpsValidationError(
      `Cannot execute query folder '${item.path ?? item.name ?? item.id ?? ''}'; pass a saved query ID or path instead`,
    );
  }
  const wiql = item.wiql?.trim();
  if (wiql) {
    return { kind: 'wiql', wiql };
  }
  if (item.id) {
    return { kind: 'queryId', queryId: item.id };
  }
  throw new AzureDevOpsValidationError(
    'Saved query has neither WIQL text nor an ID, so it cannot be executed',
  );
}
