import { createLazyLoader } from '../../shared/lazy-load.ts';
import { defineTool } from '../../shared/registry/tool-registry.ts';
import type { RegisteredTool } from '../../shared/registry/tool-registry.ts';
import {
  GetAnalyticsMetricsSchema,
  GetAnalyticsSchemaSchema,
  QueryAnalyticsSchema,
} from './schemas.ts';
import {
  GetAnalyticsMetricsOutputSchema,
  GetAnalyticsSchemaOutputSchema,
  QueryAnalyticsOutputSchema,
} from './output-schemas.ts';

const loadGetAnalyticsSchema = createLazyLoader(
  './features/analytics/get-analytics-schema/feature.js',
  () => import('./get-analytics-schema/feature.ts'),
);
const loadQueryAnalytics = createLazyLoader(
  './features/analytics/query-analytics/feature.js',
  () => import('./query-analytics/feature.ts'),
);
const loadGetAnalyticsMetrics = createLazyLoader(
  './features/analytics/get-analytics-metrics/feature.js',
  () => import('./get-analytics-metrics/feature.ts'),
);

export interface AnalyticsFeatureModule {
  readonly toolset: 'analytics';
  readonly tools: readonly RegisteredTool[];
}

export const analyticsTools: readonly RegisteredTool[] = [
  defineTool({
    name: 'get_analytics_schema',
    description:
      'Inspect Azure DevOps Analytics OData $metadata schema to list available entity sets or inspect exact properties, Custom_* fields, and navigation properties of a chosen entity set (supports Azure DevOps Services and Azure DevOps Server).',
    schema: GetAnalyticsSchemaSchema,
    outputSchema: GetAnalyticsSchemaOutputSchema,
    readOnly: true,
    handler: async (ctx, args) => {
      const { getAnalyticsSchema } = await loadGetAnalyticsSchema();
      return await getAnalyticsSchema(ctx, args);
    },
  }),
  defineTool({
    name: 'query_analytics',
    description:
      'Execute guarded read-only Azure DevOps Analytics OData v4 queries and $apply aggregations across Work Tracking, Pipelines, and Test entities (supports Azure DevOps Services and Azure DevOps Server). IMPORTANT CAVEATS: (1) Analytics has no area-path-level security, so users with View analytics permission see work items across all area paths in the project. (2) Analytics data has eventual consistency lag (seconds to minutes behind real-time state). Use REST APIs for real-time checks and OData Analytics for historical trends and aggregations.',
    schema: QueryAnalyticsSchema,
    outputSchema: QueryAnalyticsOutputSchema,
    readOnly: true,
    handler: async (ctx, args) => {
      const { queryAnalytics } = await loadQueryAnalytics();
      return await queryAnalytics(ctx, args);
    },
  }),
  defineTool({
    name: 'get_analytics_metrics',
    description:
      'Run curated Azure DevOps Analytics OData $apply metric presets (pipeline_pass_rate, pipeline_duration_percentiles, flaky_tests, failed_tests, work_item_cycle_time, work_item_counts). Note: Analytics has no area-path-level security and exhibits eventual consistency lag behind real-time state.',
    schema: GetAnalyticsMetricsSchema,
    outputSchema: GetAnalyticsMetricsOutputSchema,
    readOnly: true,
    handler: async (ctx, args) => {
      const { getAnalyticsMetrics } = await loadGetAnalyticsMetrics();
      return await getAnalyticsMetrics(ctx, args);
    },
  }),
];

export const analyticsFeature: AnalyticsFeatureModule = {
  toolset: 'analytics',
  tools: analyticsTools,
};
