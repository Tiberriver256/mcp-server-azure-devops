import type {
  WorkItemQueryResult,
  WorkItemReference,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';

export const DEFAULT_WORK_ITEM_FIELDS: readonly string[] = [
  'System.Id',
  'System.Title',
  'System.State',
  'System.AssignedTo',
];

/**
 * Azure DevOps `getWorkItems` accepts at most 200 IDs per request.
 */
export const MAX_WORK_ITEM_BATCH_SIZE = 200;

/**
 * Azure DevOps WIQL `$top` caps flat query results at 20,000 work item references.
 */
export const MAX_WIQL_TOP = 20000;

const LINK_WIQL_QUERY_RE = /\bFROM\s+\[?WorkItemLinks\]?\b/i;

/**
 * Returns true when a WIQL query selects from `WorkItemLinks` (tree or one-hop
 * link query). Link queries must not be truncated with a flat `$top` limit
 * before `getQueryWorkItemRefs` deduplicates target IDs.
 */
export function isLinkWiqlQuery(query: string): boolean {
  return LINK_WIQL_QUERY_RE.test(query);
}

/**
 * Computes the server-side `$top` limit to pass to `witApi.queryByWiql` for a
 * flat WIQL query, requesting at most `skip + top` references.
 * Returns `undefined` when the query is a link query, when `skip`/`top` are
 * invalid for server-side capping, or when `skip + top` exceeds `MAX_WIQL_TOP`.
 */
export function computeWiqlTop(
  query: string,
  options: { readonly skip?: number; readonly top?: number } = {},
): number | undefined {
  if (isLinkWiqlQuery(query)) {
    return undefined;
  }
  const skip = options.skip ?? 0;
  const top = options.top ?? MAX_WORK_ITEM_BATCH_SIZE;
  if (
    !Number.isInteger(skip) ||
    skip < 0 ||
    !Number.isInteger(top) ||
    top <= 0
  ) {
    return undefined;
  }
  const limit = skip + top;
  if (limit > MAX_WIQL_TOP) {
    return undefined;
  }
  return limit;
}

export function escapeWiqlString(value: string): string {
  return value.replace(/'/g, "''");
}

/**
 * Constructs the default WIQL query for listing work items.
 * Team scoping is passed via `TeamContext`, not a WIQL `[System.TeamId]` field (which does not exist).
 */
export function constructDefaultWiql(projectId: string): string {
  return `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '${escapeWiqlString(projectId)}' ORDER BY [System.Id]`;
}

/**
 * Collects the work items a query returned, in result order.
 * Link queries (tree and one-hop, `FROM WorkItemLinks`) return `workItemRelations`
 * instead of `workItems`; each linked work item is a relation `target`.
 */
export function getQueryWorkItemRefs(
  queryResult: WorkItemQueryResult | undefined,
): WorkItemReference[] {
  if (queryResult?.workItems?.length) {
    return queryResult.workItems;
  }
  const seenIds = new Set<number>();
  const refs: WorkItemReference[] = [];
  for (const relation of queryResult?.workItemRelations ?? []) {
    const target = relation?.target;
    if (
      target !== undefined &&
      target !== null &&
      typeof target.id === 'number' &&
      Number.isFinite(target.id) &&
      !seenIds.has(target.id)
    ) {
      seenIds.add(target.id);
      refs.push(target);
    }
  }
  return refs;
}

/**
 * Applies in-memory `skip` and `top` pagination to query references and extracts
 * valid finite work item IDs.
 */
export function paginateWorkItemIds(
  workItemRefs: readonly WorkItemReference[],
  options: { readonly skip?: number; readonly top?: number } = {},
): number[] {
  let sliced = workItemRefs;
  if (options.skip !== undefined) {
    sliced = sliced.slice(options.skip);
  }
  const top = options.top ?? MAX_WORK_ITEM_BATCH_SIZE;
  sliced = sliced.slice(0, top);

  const ids: number[] = [];
  for (const ref of sliced) {
    if (typeof ref?.id === 'number' && Number.isFinite(ref.id)) {
      ids.push(ref.id);
    }
  }
  return ids;
}

/**
 * Splits a list of work item IDs into sequential batches capped at `batchSize`.
 */
export function chunkWorkItemIds(
  workItemIds: readonly number[],
  batchSize = MAX_WORK_ITEM_BATCH_SIZE,
): number[][] {
  if (workItemIds.length === 0) {
    return [];
  }
  const batches: number[][] = [];
  for (let offset = 0; offset < workItemIds.length; offset += batchSize) {
    batches.push(workItemIds.slice(offset, offset + batchSize));
  }
  return batches;
}

/**
 * Merges requested work item fields onto `DEFAULT_WORK_ITEM_FIELDS` without duplicates.
 */
export function mergeWorkItemFields(
  requestedFields?: readonly string[],
): string[] {
  return requestedFields
    ? [...new Set([...DEFAULT_WORK_ITEM_FIELDS, ...requestedFields])]
    : [...DEFAULT_WORK_ITEM_FIELDS];
}
