import { escapeODataStringLiteral } from '../odata-guardrails.ts';
import type { GetAnalyticsMetricsInput } from '../schemas.ts';
import type { AllowedEntitySet } from '../types.ts';

export interface CompiledPresetQuery {
  readonly entitySet: AllowedEntitySet;
  readonly apply: string;
  readonly orderby?: string;
  readonly filterRow?: (row: Record<string, unknown>) => boolean;
  readonly enrichRow?: (
    row: Record<string, unknown>,
  ) => Record<string, unknown>;
}

const MS_PER_DAY = 86_400_000;

function computeLookbackUtcDate(days: number, now: Date): Date {
  return new Date(now.getTime() - days * MS_PER_DAY);
}

/**
 * Format a UTC `Date` into an Azure DevOps Analytics `DateSK` integer (`YYYYMMDD`).
 */
export function formatUtcDateSk(date: Date): number {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return Number.parseInt(`${year}${month}${day}`, 10);
}

/**
 * Format a UTC `Date` as an ISO 8601 `DateTimeOffset` with explicit `Z` suffix.
 */
export function formatUtcIsoDateTime(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function asFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function roundPercent(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 0;
  }
  return Math.round((numerator / denominator) * 10_000) / 100;
}

function buildFilterPrefix(clauses: readonly string[]): string {
  if (clauses.length === 0) {
    return '';
  }
  return `filter(${clauses.join(' and ')})/`;
}

interface DateWindowFields {
  readonly lookbackField: string;
  readonly rangeField: string;
  readonly lookbackFormat: 'dateSk' | 'isoDateTime';
}

function appendDateWindowClauses(
  clauses: string[],
  input: GetAnalyticsMetricsInput,
  now: Date,
  fields: DateWindowFields,
): void {
  if (input.days !== undefined) {
    const lookbackDate = computeLookbackUtcDate(input.days, now);
    const minValue =
      fields.lookbackFormat === 'dateSk'
        ? formatUtcDateSk(lookbackDate)
        : formatUtcIsoDateTime(lookbackDate);
    clauses.push(`${fields.lookbackField} ge ${minValue}`);
  }
  if (input.startDate) {
    clauses.push(`${fields.rangeField} ge ${input.startDate}`);
  }
  if (input.endDate) {
    clauses.push(`${fields.rangeField} le ${input.endDate}`);
  }
}

function appendStringFilter(
  clauses: string[],
  field: string,
  value: string | undefined,
): void {
  if (value) {
    clauses.push(`${field} eq ${escapeODataStringLiteral(value)}`);
  }
}

function appendPipelineFilterClauses(
  clauses: string[],
  input: GetAnalyticsMetricsInput,
  now: Date,
): void {
  appendDateWindowClauses(clauses, input, now, {
    lookbackField: 'CompletedDateSK',
    rangeField: 'CompletedDate',
    lookbackFormat: 'dateSk',
  });
  appendStringFilter(clauses, 'Pipeline/PipelineName', input.pipelineName);
  appendStringFilter(clauses, 'Branch/BranchName', input.branchName);
}

function appendTestFilterClauses(
  clauses: string[],
  input: GetAnalyticsMetricsInput,
  now: Date,
): void {
  appendDateWindowClauses(clauses, input, now, {
    lookbackField: 'DateSK',
    rangeField: 'Date/Date',
    lookbackFormat: 'dateSk',
  });
  appendStringFilter(clauses, 'Workflow', input.workflow);
  appendStringFilter(clauses, 'Pipeline/PipelineName', input.pipelineName);
  appendStringFilter(clauses, 'Branch/BranchName', input.branchName);
}

function appendWorkItemDimensionFilters(
  clauses: string[],
  input: GetAnalyticsMetricsInput,
): void {
  appendStringFilter(clauses, 'WorkItemType', input.workItemType);
  appendStringFilter(clauses, 'Area/AreaPath', input.areaPath);
  appendStringFilter(clauses, 'Iteration/IterationPath', input.iterationPath);
}

/**
 * Compile a curated metric preset into Microsoft's verified Azure DevOps
 * Analytics OData `$apply` aggregation query.
 */
export function compileAnalyticsMetricPreset(
  input: GetAnalyticsMetricsInput,
  now: Date,
): CompiledPresetQuery {
  const filterClauses: string[] = [];

  switch (input.metric) {
    case 'pipeline_pass_rate': {
      appendPipelineFilterClauses(filterClauses, input, now);

      const apply =
        `${buildFilterPrefix(filterClauses)}` +
        `groupby((Pipeline/PipelineId,Pipeline/PipelineName),` +
        `aggregate($count as TotalRuns,` +
        `SucceededCount with sum as SucceededRuns,` +
        `FailedCount with sum as FailedRuns,` +
        `PartiallySucceededCount with sum as PartiallySucceededRuns,` +
        `CanceledCount with sum as CanceledRuns))`;

      return {
        entitySet: 'PipelineRuns',
        apply,
        orderby: 'TotalRuns desc',
        enrichRow: (row) => {
          const total = asFiniteNumber(row['TotalRuns']);
          const succeeded = asFiniteNumber(row['SucceededRuns']);
          return {
            ...row,
            PassRatePercent: roundPercent(succeeded, total),
          };
        },
      };
    }

    case 'pipeline_duration_percentiles': {
      appendPipelineFilterClauses(filterClauses, input, now);

      const apply =
        `${buildFilterPrefix(filterClauses)}` +
        `groupby((Pipeline/PipelineId,Pipeline/PipelineName),` +
        `aggregate($count as TotalRuns,` +
        `TotalDurationSeconds with average as AvgTotalDurationSeconds,` +
        `TotalDurationSeconds with min as MinTotalDurationSeconds,` +
        `TotalDurationSeconds with max as MaxTotalDurationSeconds,` +
        `QueueDurationSeconds with average as AvgQueueDurationSeconds,` +
        `RunDurationSeconds with average as AvgRunDurationSeconds))`;

      return {
        entitySet: 'PipelineRuns',
        apply,
        orderby: 'AvgTotalDurationSeconds desc',
      };
    }

    case 'flaky_tests': {
      appendTestFilterClauses(filterClauses, input, now);

      const apply =
        `${buildFilterPrefix(filterClauses)}` +
        `groupby((Test/TestName),` +
        `aggregate(ResultFlakyCount with sum as FlakyCount,` +
        `ResultCount with sum as TotalResults,` +
        `ResultFailCount with sum as FailedCount,` +
        `ResultPassCount with sum as PassedCount))` +
        `/filter(FlakyCount gt 0)`;

      return {
        entitySet: 'TestResultsDaily',
        apply,
        orderby: 'FlakyCount desc',
        filterRow: (row) => asFiniteNumber(row['FlakyCount']) > 0,
        enrichRow: (row) => {
          const total = asFiniteNumber(row['TotalResults']);
          const flaky = asFiniteNumber(row['FlakyCount']);
          return {
            ...row,
            FlakyRatePercent: roundPercent(flaky, total),
          };
        },
      };
    }

    case 'failed_tests': {
      appendTestFilterClauses(filterClauses, input, now);

      const apply =
        `${buildFilterPrefix(filterClauses)}` +
        `groupby((Test/TestName),` +
        `aggregate(ResultFailCount with sum as FailedCount,` +
        `ResultCount with sum as TotalResults,` +
        `ResultPassCount with sum as PassedCount,` +
        `ResultFlakyCount with sum as FlakyCount))` +
        `/filter(FailedCount gt 0)`;

      return {
        entitySet: 'TestResultsDaily',
        apply,
        orderby: 'FailedCount desc',
        filterRow: (row) => asFiniteNumber(row['FailedCount']) > 0,
        enrichRow: (row) => {
          const total = asFiniteNumber(row['TotalResults']);
          const failed = asFiniteNumber(row['FailedCount']);
          return {
            ...row,
            FailRatePercent: roundPercent(failed, total),
          };
        },
      };
    }

    case 'work_item_cycle_time': {
      filterClauses.push("StateCategory eq 'Completed'");
      appendDateWindowClauses(filterClauses, input, now, {
        lookbackField: 'CompletedDateSK',
        rangeField: 'CompletedDate',
        lookbackFormat: 'dateSk',
      });
      appendWorkItemDimensionFilters(filterClauses, input);

      const apply =
        `${buildFilterPrefix(filterClauses)}` +
        `groupby((WorkItemType),` +
        `aggregate($count as CompletedCount,` +
        `CycleTimeDays with average as AvgCycleTimeDays,` +
        `LeadTimeDays with average as AvgLeadTimeDays,` +
        `CycleTimeDays with min as MinCycleTimeDays,` +
        `CycleTimeDays with max as MaxCycleTimeDays))`;

      return {
        entitySet: 'WorkItems',
        apply,
        orderby: 'CompletedCount desc',
      };
    }

    case 'work_item_counts': {
      appendDateWindowClauses(filterClauses, input, now, {
        lookbackField: 'ChangedDate',
        rangeField: 'ChangedDate',
        lookbackFormat: 'isoDateTime',
      });
      appendWorkItemDimensionFilters(filterClauses, input);

      const apply =
        `${buildFilterPrefix(filterClauses)}` +
        `groupby((WorkItemType,State,StateCategory),` +
        `aggregate($count as Count,StoryPoints with sum as TotalStoryPoints))`;

      return {
        entitySet: 'WorkItems',
        apply,
        orderby: 'Count desc',
      };
    }
  }
}
