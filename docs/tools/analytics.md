# Analytics Tools

This reference documents the three read-only tools in the `analytics` toolset (alias: `odata`) for Model Context Protocol (MCP) users and runtime MCP client agents. Use these tools to inspect Open Data Protocol (OData) v4 metadata, run guarded queries and `$apply` aggregations, and compute curated Azure DevOps metrics.

## Compatibility and Access Caveats

All three tools work against both **Azure DevOps Services** (`https://analytics.dev.azure.com/{org}`) and **Azure DevOps Server** (using the configured collection URL).

| OData Version | Status | Product Support | Key Entity Sets Added |
| --- | --- | --- | --- |
| `v1.0` | General Availability | Services, Server 2019 (Analytics extension), Server 2020, Server 2022 | Core work tracking (`WorkItems`, `WorkItemRevisions`, `WorkItemSnapshot`, `Areas`, `Iterations`, `Teams`, `Users`) |
| `v2.0` | General Availability | Services, Server 2019 (Analytics extension), Server 2020, Server 2022 | Adds `Processes` and expanded filtering |
| `v3.0-preview` | Preview (recommended default) | Services, Server 2019 (Analytics extension), Server 2020, Server 2022 | Adds Pipelines (`Pipelines`, `PipelineRuns`, `PipelineJobs`, `Branches`) and Tests (`TestRuns`, `TestResults`, `TestResultsDaily`, `Tests`, `TestPoints`) |
| `v4.0-preview` | Preview | Services, Server 2022+ | Adds pool capacity snapshots (`ParallelPipelineJobsSnapshot`, `TaskAgentPoolSizeSnapshots`, `TaskAgentRequestSnapshots`) |

Review three requirements before querying Analytics:

- Grant **View analytics** set to **Allow** on the target project. Stakeholder licenses cannot query Analytics.
- Include Personal Access Token (PAT) scope `Analytics (Read)` (`vso.analytics`) or use Microsoft Entra ID.
- Account for two platform caveats before querying. Analytics ignores area-path security, so callers see work items across every area path. Analytics is also eventually consistent and lags seconds to minutes behind live REST APIs.

## OData Guardrails and Pagination

The server runs client-side guardrails in `src/features/analytics/odata-guardrails.ts` before issuing any HTTP call. These checks block all seven `[BLOCKED]` patterns that Azure DevOps Analytics rejects or mishandles:

| # | `[BLOCKED]` Rule | Server Error | Client-Side Guardrail Behavior |
| --- | --- | --- | --- |
| 1 | `[BLOCKED]` Non-aggregated queries on `*Snapshot` entity sets (`WorkItemSnapshot`, `WorkItemBoardSnapshot`, `TestPointHistorySnapshots`, `ParallelPipelineJobsSnapshot`, `TaskAgentPoolSizeSnapshots`, `TaskAgentRequestSnapshots`) | HTTP 400 (`VS403483`) | Requires `apply` containing `aggregate(...)` before sending any request. |
| 2 | `[BLOCKED]` Entity key addressing, property paths, traversal, or unknown entity sets (such as `WorkItems(123)`) | HTTP 400 (`VS403483`) | Enforces the 30-entry `ALLOWED_ENTITY_SETS` allowlist and rejects parentheses, slashes, `..`, query characters, and whitespace. |
| 3 | `[BLOCKED]` Expanding `Revisions` on `WorkItems` (`$expand=Revisions`) | HTTP 400 (`VS403483`) | Blocks `Revisions` inside `expand` on `WorkItems` and directs callers to query `WorkItemRevisions` directly. |
| 4 | `[BLOCKED]` High-cardinality unique key or free-text columns in `groupby(...)` (`WorkItemId`, `WorkItemSK`, `Title`, `PipelineRunId`, `TestResultId`, `Description`, and prototype keys) | HTTP 400 (`VS403522`) | Parses `groupby((...))` outside quoted literals and rejects blocked columns before sending. |
| 5 | `[BLOCKED]` Unsupported OData operators (`countdistinct`, `$search`, `$crossjoin`, `$rollup`, `topcount`, `topsum`, `toppercent`, `bottomcount`, `bottomsum`, `bottompercent`, `isdefined`) | HTTP 400 (`VS403483`) | Scans `apply`, `filter`, `expand`, and `orderby` outside single-quoted literals and rejects unsupported operators. |
| 6 | `[BLOCKED]` Multi-query `$batch` requests | HTTP 400 | Sends strictly one `GET` operation inside each `multipart/mixed` `POST .../$batch` request. |
| 7 | `[BLOCKED]` More than 800 selected columns in one query | HTTP 400 (`VS403670`) | Counts `select` plus nested `$select` columns inside `expand`, enforces `<= 800`, and injects a safe default `select` when both `select` and `apply` are omitted. |

Additional transport and validation rules:

- **Timezone offsets**: Every unquoted `DateTimeOffset` literal in `filter` or `apply` must include `Z` or `±HH:MM` to prevent `VS403494`.
- **Automatic `$batch` upgrade**: Azure DevOps caps `GET` URLs at 3,000 characters and returns a misleading HTTP 404 when exceeded. Whenever a constructed `GET` URL exceeds 2,800 characters, `query_analytics` transparently switches to a single-operation `POST .../$batch` and sets `usedBatch: true` in the response.
- **Same-origin `@odata.nextLink` paging**: Azure DevOps returns up to 10,000 rows per server page with an `@odata.nextLink` URL. The server never auto-drains pages. Before returning or following a `nextLink`, the server verifies the exact scheme, host, and port against `analyticsBaseUrl`. It also confirms that the path stays within `/_odata/` for the active scope and `entitySet`. Then it re-validates every embedded query option (`$select`, `$filter`, `$apply`, `$expand`, `$orderby`, `$top`, `$skip`, `$count`, `$skiptoken`, `skiptoken`). The server strips or rejects off-origin and out-of-scope links (`nextLinkBlocked: true`) to prevent Server-Side Request Forgery (SSRF) and `Authorization` header leakage.

## Tools

### `get_analytics_schema`

Fetch and parse Azure DevOps Analytics OData `$metadata` Entity Data Model XML (EDMX). Use it to list available entity sets or inspect properties, `Custom_*` fields, and navigation properties.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required when `scope` is `"project"` and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `scope` | string | No | Metadata scope: `"project"` or `"organization"`. Defaults to `"project"`. |
| `version` | string | No | OData version: `"v1.0"`, `"v2.0"`, `"v3.0-preview"`, or `"v4.0-preview"`. Defaults to `"v3.0-preview"`. |
| `entitySet` | string | No | Plain alphanumeric OData entity set name to inspect in detail, such as `WorkItems` or `PipelineRuns`. Omit to list all entity sets. |

**Response**

When you omit `entitySet`, the tool returns `{ scope, projectId, version, entitySetCount, entitySets }`. When you pass `entitySet`, the tool returns full entity keys, properties, `Custom_*` fields, and navigation metadata:

```json
{
  "scope": "project",
  "projectId": "MyProject",
  "version": "v3.0-preview",
  "entitySet": "WorkItems",
  "entityType": "Microsoft.VisualStudio.Services.Analytics.Model.WorkItem",
  "isSnapshot": false,
  "requiresAggregation": false,
  "keys": ["WorkItemId"],
  "properties": [
    { "name": "WorkItemId", "type": "Edm.Int32", "nullable": false },
    { "name": "Title", "type": "Edm.String", "nullable": true }
  ],
  "customProperties": [
    { "name": "Custom_CustomerImpact", "type": "Edm.String", "nullable": true }
  ],
  "navigationProperties": [
    {
      "name": "Area",
      "type": "Microsoft.VisualStudio.Services.Analytics.Model.Area",
      "isCollection": false
    }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError`: Invalid `entitySet` syntax or missing `projectId` in `"project"` scope.
- `AzureDevOpsAuthenticationError`: Invalid or expired PAT or Microsoft Entra ID credentials (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Missing **View analytics** permission or `vso.analytics` PAT scope (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Analytics disabled, Analytics extension missing on Server, unsupported OData `version`, or requested `entitySet` not present in `$metadata` (HTTP 404).
- `AzureDevOpsRateLimitError`: Analytics rate limit exceeded (HTTP 429).
- `AzureDevOpsError`: Timeout (`TF400733`), HTTP 503/504, or unexpected transport error.

**Example**

```json
{
  "projectId": "MyProject",
  "entitySet": "WorkItems",
  "version": "v3.0-preview"
}
```

### `query_analytics`

Execute a guarded read-only OData v4 query or `$apply` aggregation across Work Tracking, Pipelines, and Test Analytics entities.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `entitySet` | string | Yes | Plain allowlisted OData entity set name, such as `WorkItems`, `WorkItemRevisions`, `WorkItemSnapshot`, `PipelineRuns`, or `TestResultsDaily`. |
| `projectId` | string | Conditional | Project ID or name. Required when `scope` is `"project"` and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `scope` | string | No | Query scope: `"project"` or `"organization"`. Defaults to `"project"`. `"organization"` requires **View analytics** across projects. |
| `version` | string | No | OData version: `"v1.0"`, `"v2.0"`, `"v3.0-preview"`, or `"v4.0-preview"`. Defaults to `"v3.0-preview"`. |
| `select` | string[] | No | Fields to return (`$select`, max 800 columns total). Omitting both `select` and `apply` injects a bounded default projection on non-snapshot entities. |
| `filter` | string | No | OData `$filter` expression. All `DateTimeOffset` literals must include a timezone offset (`Z` or `±HH:MM`). |
| `apply` | string | Conditional | OData `$apply` aggregation pipeline. Required with `aggregate(...)` for all `*Snapshot` entity sets. |
| `expand` | string | No | OData `$expand` clause with nested `$select`, such as `AssignedTo($select=UserName)`. The server blocks expanding `Revisions` on `WorkItems`. |
| `orderby` | string | No | OData `$orderby` clause, such as `StoryPoints desc`. |
| `top` | integer | No | Maximum rows to return (`1` to `1000`). Defaults to `100`. |
| `skip` | integer | No | Non-negative row offset (`$skip`). Prefer `nextLink` for large result sets. |
| `count` | boolean | No | When `true`, sends `$count=true` and returns `@odata.count`. Defaults to `false`. |
| `nextLink` | string | No | Same-origin `@odata.nextLink` URL from a previous `query_analytics` response. The server rejects cross-origin or out-of-scope URLs before sending. |

**Response**

Returns a `QueryAnalyticsResult` object:

```json
{
  "entitySet": "WorkItems",
  "scope": "project",
  "projectId": "MyProject",
  "version": "v3.0-preview",
  "@odata.count": 42,
  "appliedDefaultSelect": [
    "WorkItemId",
    "Title",
    "WorkItemType",
    "State",
    "StateCategory",
    "Priority",
    "StoryPoints",
    "ChangedDate"
  ],
  "returnedCount": 2,
  "value": [
    {
      "WorkItemId": 101,
      "Title": "Harden OData guardrails",
      "WorkItemType": "User Story",
      "State": "Active",
      "StoryPoints": 5
    }
  ]
}
```

When a query upgrades to `POST .../$batch`, the response includes `"usedBatch": true`. When Azure DevOps emits a rejected `@odata.nextLink`, the response sets `"nextLinkBlocked": true` and includes a message in `warnings`.

**Error Cases**

- `AzureDevOpsValidationError`: Guardrail violation (`VS403483`, `VS403494`, `VS403522`, `VS403670`), invalid `top` or `skip`, or untrusted `nextLink` (HTTP 400 or 412).
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Missing **View analytics** permission or `vso.analytics` PAT scope (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Analytics endpoint, project, or OData version unavailable (HTTP 404).
- `AzureDevOpsRateLimitError`: Analytics rate limit exceeded with `retryAfter` timestamp (HTTP 429).
- `AzureDevOpsError`: Server query timeout (`TF400733`), client timeout, HTTP 503/504, or malformed `$batch` response.

**Example**

```json
{
  "projectId": "MyProject",
  "entitySet": "WorkItems",
  "select": ["WorkItemId", "Title", "State", "StoryPoints"],
  "filter": "State eq 'Active' and ChangedDate ge 2026-11-01T00:00:00Z",
  "orderby": "StoryPoints desc",
  "top": 25,
  "count": true
}
```

### `get_analytics_metrics`

Compile and execute one of six curated Azure DevOps Analytics `$apply` metric presets.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Supported Metric Presets**

| `metric` Value | Target `entitySet` | Applicable Filters | Computed Fields |
| --- | --- | --- | --- |
| `pipeline_pass_rate` | `PipelineRuns` | `days`, `startDate`, `endDate`, `pipelineName`, `branchName` | `TotalRuns`, `SucceededRuns`, `FailedRuns`, `PartiallySucceededRuns`, `CanceledRuns`, `PassRatePercent` |
| `pipeline_duration_percentiles` | `PipelineRuns` | `days`, `startDate`, `endDate`, `pipelineName`, `branchName` | `TotalRuns`, `AvgTotalDurationSeconds`, `MinTotalDurationSeconds`, `MaxTotalDurationSeconds`, `AvgQueueDurationSeconds`, `AvgRunDurationSeconds` |
| `flaky_tests` | `TestResultsDaily` | `days`, `startDate`, `endDate`, `workflow`, `pipelineName`, `branchName` | `FlakyCount`, `TotalResults`, `FailedCount`, `PassedCount`, `FlakyRatePercent` |
| `failed_tests` | `TestResultsDaily` | `days`, `startDate`, `endDate`, `workflow`, `pipelineName`, `branchName` | `FailedCount`, `TotalResults`, `PassedCount`, `FlakyCount`, `FailRatePercent` |
| `work_item_cycle_time` | `WorkItems` | `days`, `startDate`, `endDate`, `workItemType`, `areaPath`, `iterationPath` | `CompletedCount`, `AvgCycleTimeDays`, `AvgLeadTimeDays`, `MinCycleTimeDays`, `MaxCycleTimeDays` |
| `work_item_counts` | `WorkItems` | `days`, `startDate`, `endDate`, `workItemType`, `areaPath`, `iterationPath` | `Count`, `TotalStoryPoints` grouped by `WorkItemType`, `State`, and `StateCategory` |

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `metric` | string | Yes | Curated metric preset: `"pipeline_pass_rate"`, `"pipeline_duration_percentiles"`, `"flaky_tests"`, `"failed_tests"`, `"work_item_cycle_time"`, or `"work_item_counts"`. |
| `projectId` | string | Conditional | Project ID or name. Required when `scope` is `"project"` and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `scope` | string | No | Aggregation scope: `"project"` or `"organization"`. Defaults to `"project"`. |
| `version` | string | No | OData version: `"v1.0"`, `"v2.0"`, `"v3.0-preview"`, or `"v4.0-preview"`. Defaults to `"v3.0-preview"`. Pipeline and test presets require `v3.0-preview` or `v4.0-preview`. |
| `days` | integer | No | Rolling lookback window in days (`1` to `3650`). Defaults to all history. |
| `startDate` | string | No | Inclusive ISO-8601 `DateTimeOffset` with timezone offset (`Z` or `±HH:MM`), such as `2026-11-01T00:00:00Z`. |
| `endDate` | string | No | Inclusive ISO-8601 `DateTimeOffset` with timezone offset (`Z` or `±HH:MM`). |
| `pipelineName` | string | No | Exact pipeline name filter for `pipeline_*`, `flaky_tests`, and `failed_tests` presets. |
| `branchName` | string | No | Branch name filter such as `refs/heads/main` for `pipeline_*`, `flaky_tests`, and `failed_tests` presets. |
| `workflow` | string | No | Test workflow filter (`"Build"` or `"Release"`) for `flaky_tests` and `failed_tests`. |
| `workItemType` | string | No | Exact work item type filter such as `User Story` or `Bug` for `work_item_*` presets. |
| `areaPath` | string | No | Exact `AreaPath` filter for `work_item_*` presets. |
| `iterationPath` | string | No | Exact `IterationPath` filter for `work_item_*` presets. |
| `top` | integer | No | Maximum aggregated metric groups to return (`1` to `1000`). Defaults to `100`. |

**Response**

Returns an `AnalyticsMetricsResult` object including the exact compiled `appliedQuery`:

```json
{
  "metric": "pipeline_pass_rate",
  "entitySet": "PipelineRuns",
  "scope": "project",
  "projectId": "MyProject",
  "version": "v3.0-preview",
  "appliedQuery": {
    "apply": "filter(CompletedDateSK ge 20261105)/groupby((Pipeline/PipelineId,Pipeline/PipelineName),aggregate($count as TotalRuns,SucceededCount with sum as SucceededRuns,FailedCount with sum as FailedRuns,PartiallySucceededCount with sum as PartiallySucceededRuns,CanceledCount with sum as CanceledRuns))",
    "orderby": "TotalRuns desc",
    "top": 100
  },
  "returnedCount": 1,
  "value": [
    {
      "Pipeline": { "PipelineId": 7, "PipelineName": "CI-Main" },
      "TotalRuns": 20,
      "SucceededRuns": 19,
      "FailedRuns": 1,
      "PartiallySucceededRuns": 0,
      "CanceledRuns": 0,
      "PassRatePercent": 95
    }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError`: Unknown `metric` value, missing timezone offset on `startDate` or `endDate`, out-of-range `days` or `top`, or missing `projectId` in `"project"` scope.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Missing **View analytics** permission or `vso.analytics` PAT scope (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Analytics disabled or OData version unsupported on target server (HTTP 404).
- `AzureDevOpsRateLimitError`: Analytics rate limit exceeded (HTTP 429).
- `AzureDevOpsError`: Query timeout (`TF400733`) or unexpected service error.

**Example**

```json
{
  "projectId": "MyProject",
  "metric": "pipeline_pass_rate",
  "days": 30,
  "branchName": "refs/heads/main",
  "top": 20
}
```
