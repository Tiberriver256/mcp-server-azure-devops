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
 * Azure DevOps WIQL queries accept a maximum server-side `$top` of 20,000 items.
 */
export const MAX_WIQL_TOP = 20000;

const LINK_WIQL_PATTERN = /\bFROM\s+(?:\[WorkItemLinks\]|WorkItemLinks\b)/i;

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
 * Detects whether a WIQL query targets `WorkItemLinks` (tree or one-hop link query).
 */
export function isLinkWiqlQuery(wiql: string): boolean {
  return LINK_WIQL_PATTERN.test(wiql);
}

/**
 * Computes a bounded server-side `$top` value for Azure DevOps `queryByWiql` / `queryById`.
 * Returns `undefined` when `skip` is negative/non-finite or `top` is non-finite/`<= 0`,
 * and otherwise returns an integer clamped to `[1, MAX_WIQL_TOP]`.
 */
export function computeServerQueryTop(
  options: { readonly skip?: number; readonly top?: number } = {},
): number | undefined {
  const effectiveSkip = options.skip ?? 0;
  const effectiveTop = options.top ?? MAX_WORK_ITEM_BATCH_SIZE;

  if (
    !Number.isFinite(effectiveSkip) ||
    effectiveSkip < 0 ||
    !Number.isFinite(effectiveTop) ||
    effectiveTop <= 0
  ) {
    return undefined;
  }

  return Math.min(
    MAX_WIQL_TOP,
    Math.max(1, Math.ceil(effectiveSkip + effectiveTop)),
  );
}

/**
 * Returns `true` when a bounded `queryById` call returned a link-query
 * (`workItemRelations`) payload that hit the server `$top` cap and deduplicated
 * to fewer unique target references than requested, requiring an unbounded retry.
 */
export function shouldFallbackLinkQueryById(
  queryResult: WorkItemQueryResult | undefined,
  deduplicatedRefs: readonly WorkItemReference[],
  serverTop: number,
): boolean {
  if (queryResult?.workItems?.length) {
    return false;
  }
  const relations = queryResult?.workItemRelations;
  if (!Array.isArray(relations)) {
    return false;
  }
  return relations.length >= serverTop && deduplicatedRefs.length < serverTop;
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
