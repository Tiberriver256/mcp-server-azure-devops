import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { queryAnalytics } from '../query-analytics/feature.ts';
import type { GetAnalyticsMetricsInput } from '../schemas.ts';
import { DEFAULT_ANALYTICS_TOP, DEFAULT_ODATA_VERSION } from '../types.ts';
import type { AnalyticsMetricsResult } from '../types.ts';
import { compileAnalyticsMetricPreset } from './metric-presets.ts';

export {
  compileAnalyticsMetricPreset,
  formatUtcDateSk,
  formatUtcIsoDateTime,
} from './metric-presets.ts';
export type { CompiledPresetQuery } from './metric-presets.ts';

/**
 * Run a curated Azure DevOps Analytics `$apply` metric preset (CI pass rates,
 * pipeline durations, flaky/failed tests, work item cycle time, and counts).
 */
export async function getAnalyticsMetrics(
  ctx: ToolContext,
  input: GetAnalyticsMetricsInput,
): Promise<AnalyticsMetricsResult> {
  const scope = input.scope ?? 'project';
  const version = input.version ?? DEFAULT_ODATA_VERSION;
  const top = input.top ?? DEFAULT_ANALYTICS_TOP;

  const compiled = compileAnalyticsMetricPreset(input, new Date());

  const queryResult = await queryAnalytics(ctx, {
    entitySet: compiled.entitySet,
    projectId: input.projectId,
    organizationId: input.organizationId,
    scope,
    version,
    apply: compiled.apply,
    orderby: compiled.orderby,
    top,
  });

  const filteredRows = compiled.filterRow
    ? queryResult.value.filter(compiled.filterRow)
    : queryResult.value;
  const rows = compiled.enrichRow
    ? filteredRows.map(compiled.enrichRow)
    : filteredRows;

  return {
    metric: input.metric,
    entitySet: compiled.entitySet,
    scope: queryResult.scope,
    ...(queryResult.projectId ? { projectId: queryResult.projectId } : {}),
    version: queryResult.version,
    appliedQuery: {
      apply: compiled.apply,
      ...(compiled.orderby ? { orderby: compiled.orderby } : {}),
      top,
    },
    returnedCount: rows.length,
    value: rows,
    ...(queryResult.warnings ? { warnings: queryResult.warnings } : {}),
  };
}
