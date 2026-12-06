import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import {
  buildODataBaseUrl,
  buildODataQueryParams,
  formatODataQueryResult,
  validateAnalyticsQuery,
  validateEntitySet,
  validateNextLinkQueryOptions,
  validateSameOriginNextLink,
} from '../odata-guardrails.ts';
import { executeODataGetOrBatch } from '../odata-transport.ts';
import type { QueryAnalyticsInput } from '../schemas.ts';
import { DEFAULT_ODATA_VERSION } from '../types.ts';
import type { QueryAnalyticsResult } from '../types.ts';

/**
 * Execute a guarded Azure DevOps Analytics OData v4 query with full
 * client-side Poka-Yoke validation, automatic single-op `$batch` fallback for
 * >2,800-char GET URLs, and strict same-origin `@odata.nextLink` enforcement.
 */
export async function queryAnalytics(
  ctx: ToolContext,
  input: QueryAnalyticsInput,
): Promise<QueryAnalyticsResult> {
  const scope = input.scope ?? 'project';
  const version = input.version ?? DEFAULT_ODATA_VERSION;
  const projectId =
    scope === 'project' ? ctx.resolveProjectId(input.projectId) : undefined;
  const baseUrls = input.organizationId
    ? ctx.resolveBaseUrls({ organizationId: input.organizationId })
    : ctx.baseUrls;

  const odataBaseUrl = buildODataBaseUrl({
    analyticsBaseUrl: baseUrls.analyticsBaseUrl,
    scope,
    projectId,
    version,
  });

  if (input.nextLink !== undefined && input.nextLink.trim().length > 0) {
    const canonicalEntitySet = validateEntitySet(input.entitySet);
    const safeNextLink = validateSameOriginNextLink(
      input.nextLink,
      baseUrls.analyticsBaseUrl,
      odataBaseUrl,
      canonicalEntitySet,
    );
    validateNextLinkQueryOptions(safeNextLink, canonicalEntitySet);
    const { payload, usedBatch } = await executeODataGetOrBatch(ctx, {
      odataBaseUrl,
      url: safeNextLink,
      version,
      context: `fetching nextLink page for Analytics entitySet '${canonicalEntitySet}'`,
    });
    return formatODataQueryResult({
      payload,
      entitySet: canonicalEntitySet,
      scope,
      projectId,
      version,
      analyticsBaseUrl: baseUrls.analyticsBaseUrl,
      odataBaseUrl,
      usedBatch,
    });
  }

  const validated = validateAnalyticsQuery(input);
  const query = buildODataQueryParams(validated);
  const entityUrl = `${odataBaseUrl}/${encodeURIComponent(validated.entitySet)}`;
  const { payload, usedBatch } = await executeODataGetOrBatch(ctx, {
    odataBaseUrl,
    url: entityUrl,
    query,
    version,
    context: `querying Analytics entitySet '${validated.entitySet}'`,
  });

  return formatODataQueryResult({
    payload,
    entitySet: validated.entitySet,
    scope,
    projectId,
    version,
    analyticsBaseUrl: baseUrls.analyticsBaseUrl,
    odataBaseUrl,
    usedBatch,
    appliedDefaultSelect: validated.appliedDefaultSelect,
  });
}
