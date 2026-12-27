# Pipelines Toolset Reference

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The `pipelines` Model Context Protocol (MCP) toolset exposes 16 tools for inspecting, creating, renaming, troubleshooting, retrying, and triggering Azure DevOps pipelines. Each tool section lists annotations, compatibility, parameters, responses, error cases, and JSON examples.

## Overview

Use the `pipelines` toolset to discover, create, rename, and inspect pipelines and view definition revisions. You can also inspect runs, build changes, pending approvals, text artifacts, timelines, and logs. In addition, the toolset supports build test results, triggering runs, and retrying or canceling stages.

- [`list_pipelines`](#list_pipelines)
- [`get_pipeline`](#get_pipeline)
- [`list_pipeline_runs`](#list_pipeline_runs)
- [`list_my_pipeline_runs`](#list_my_pipeline_runs)
- [`list_my_pending_approvals`](#list_my_pending_approvals)
- [`get_pipeline_run`](#get_pipeline_run)
- [`download_pipeline_artifact`](#download_pipeline_artifact)
- [`pipeline_timeline`](#pipeline_timeline)
- [`get_pipeline_log`](#get_pipeline_log)
- [`trigger_pipeline`](#trigger_pipeline)
- [`get_build_test_results`](#get_build_test_results)
- [`retry_pipeline_stage`](#retry_pipeline_stage)
- [`get_build_changes`](#get_build_changes)
- [`list_pipeline_revisions`](#list_pipeline_revisions)
- [`create_pipeline`](#create_pipeline)
- [`rename_pipeline`](#rename_pipeline)

## Referencing Pipelines and Runs by Name

All six run-scoped tools (`get_pipeline_run`, `download_pipeline_artifact`, `pipeline_timeline`, `get_pipeline_log`, `get_build_test_results`, and `retry_pipeline_stage`) accept the UI names shown in Azure DevOps as an alternative to numeric IDs.

| Numeric Identifier | Name Alternative | Example |
| --- | --- | --- |
| `pipelineId` | `pipelineName` | `CI Build` or `Backend/Deploy` |
| `runId` | `buildNumber` | `20240115.3` |

- Provide either `runId` or `buildNumber` on run-scoped tools, and provide at most one of `pipelineId` or `pipelineName`.
- Combine `buildNumber` (`Build.BuildNumber`) with `pipelineName` or `pipelineId` whenever possible. Omitting the pipeline searches the entire project and fails when multiple runs share a build number.
- Prefix `pipelineName` with its folder path (such as `Backend/Deploy`, or `/Deploy` for the root folder) when two pipelines share the same name.
- `buildNumber` matches exact strings and treats `*` literally rather than as a wildcard.
- When no pipeline matches, the tool suggests similar names. When a pipeline name or build number is ambiguous, the error lists matching candidates.
- The three pipeline-scoped tools (`get_pipeline`, `list_pipeline_runs`, and `trigger_pipeline`) require exactly one of `pipelineId` or `pipelineName`.

## Tools

### `list_pipelines`

List pipelines (build definitions) in an Azure DevOps project.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+ (REST API `6.0-preview.1` or newer). Azure DevOps Server 2019 Release to Manufacturing (RTM) (API `5.0`) does not support `_apis/pipelines` and returns `AzureDevOpsValidationError`. For classic builds on Server 2019, use `pipeline_timeline`, `get_pipeline_log`, or `get_build_test_results`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `top` | number | No | Maximum number of pipelines to return. |
| `orderBy` | string | No | Sort field and direction, such as `createdDate desc` or `name asc`. |
| `continuationToken` | string | No | Continuation token returned by a previous page response. |

**Response**

Returns a JSON array of pipeline objects with `id`, `revision`, `name`, `folder`, and `url`. In structured output (`structuredContent`), returns `{ items, count, continuationToken? }` and includes `continuationToken` when more pages exist.

```json
[
  {
    "id": 4,
    "revision": 2,
    "name": "Node.js build pipeline",
    "folder": "\\",
    "url": "https://dev.azure.com/my-org/MyProject/_apis/pipelines/4"
  }
]
```

**Error Cases**

- `AzureDevOpsValidationError` on Azure DevOps Server 2019 RTM (API `5.0`) because `_apis/pipelines` is absent.
- `AzureDevOpsResourceNotFoundError` when the project does not exist.
- `AzureDevOpsAuthenticationError` or permission error when credentials lack build read access (`vso.build`).

**Example**

```json
{
  "projectId": "MyProject",
  "top": 10,
  "orderBy": "name asc"
}
```

### `get_pipeline`

Get configuration and metadata for a specific pipeline identified by `pipelineId` or `pipelineName`.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+ (REST API `6.0-preview.1` or newer). Azure DevOps Server 2019 RTM (API `5.0`) does not support `_apis/pipelines` and returns `AzureDevOpsValidationError`. For classic builds on Server 2019, use `pipeline_timeline`, `get_pipeline_log`, or `get_build_test_results`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `pipelineId` | integer | Conditional | Numeric ID of the pipeline. Provide exactly one of `pipelineId` or `pipelineName`. |
| `pipelineName` | string | Conditional | Pipeline name (optionally `Folder/Name`). Provide exactly one of `pipelineId` or `pipelineName`. |
| `pipelineVersion` | integer | No | Specific pipeline revision to retrieve. Defaults to the latest version. |

**Response**

Returns a pipeline object with `id`, `revision`, `name`, `folder`, `url`, `_links`, and `configuration` (YAML path and repository metadata).

**Error Cases**

- `AzureDevOpsResourceNotFoundError` when the project or pipeline does not exist (suggests similar names when `pipelineName` misses).
- `AzureDevOpsValidationError` on Azure DevOps Server 2019 RTM (API `5.0`), or when you pass both or neither of `pipelineId` and `pipelineName`. The tool also throws this error when `pipelineName` matches multiple folders.
- `AzureDevOpsAuthenticationError` when authentication fails.

**Example**

```json
{
  "projectId": "MyProject",
  "pipelineName": "Backend/Deploy",
  "pipelineVersion": 2
}
```

### `list_pipeline_runs`

List recent runs for a pipeline identified by `pipelineId` or `pipelineName`, with optional branch, state, result, and date filters.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+ (REST API `6.0-preview.1` or newer). Azure DevOps Server 2019 RTM (API `5.0`) does not support `_apis/pipelines` and returns `AzureDevOpsValidationError`. For classic builds on Server 2019, use `pipeline_timeline`, `get_pipeline_log`, or `get_build_test_results`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `pipelineId` | integer | Conditional | Numeric pipeline ID. Provide exactly one of `pipelineId` or `pipelineName`. |
| `pipelineName` | string | Conditional | Pipeline name (optionally `Folder/Name`). Provide exactly one of `pipelineId` or `pipelineName`. |
| `top` | integer | No | Maximum number of runs to return (`1` to `100`, default `50`). |
| `continuationToken` | string | No | Continuation token returned by a previous page response. |
| `branch` | string | No | Filter runs by branch name such as `main` or `refs/heads/main`. |
| `state` | string | No | Filter by run state: `unknown`, `notStarted`, `inProgress`, `completed`, `canceling`, `cancelling`, or `postponed`. |
| `result` | string | No | Filter by final result: `unknown`, `succeeded`, `partiallySucceeded`, `failed`, `canceled`, or `none`. |
| `createdFrom` | string | No | Filter runs created at or after this ISO 8601 timestamp. |
| `createdTo` | string | No | Filter runs created at or before this ISO 8601 timestamp. |
| `orderBy` | string | No | Sort order: `createdDate desc` (default) or `createdDate asc`. |

**Response**

Returns `{ runs: PipelineRun[], continuationToken?: string }`. Each run contains `id`, `name`, `createdDate`, `state`, `result`, `pipeline`, and `_links`.

**Error Cases**

- `AzureDevOpsValidationError` on Azure DevOps Server 2019 RTM (API `5.0`), or when you pass both or neither of `pipelineId` and `pipelineName`. The tool also throws this error for invalid filter enums.
- `AzureDevOpsResourceNotFoundError` when the pipeline or project does not exist.
- `AzureDevOpsAuthenticationError` when authentication fails.

**Example**

```json
{
  "projectId": "MyProject",
  "pipelineId": 42,
  "branch": "main",
  "result": "failed",
  "top": 10
}
```

### `list_my_pipeline_runs`

List recent pipeline runs requested for the authenticated caller across all pipelines in a project. The tool queries the Build API (`_apis/build/builds?requestedFor=...`) so it works across Azure DevOps Services and Azure DevOps Server 2019 through 2022.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `pipelineIds` | integer[] | No | List of pipeline (build definition) IDs to filter by across the project. |
| `branch` | string | No | Branch filter such as `main` or `refs/heads/main`. |
| `status` | string | No | Build status filter: `all`, `inProgress`, `completed`, `canceling`, `cancelling`, `postponed`, `notStarted`, or `none`. |
| `result` | string | No | Build result filter: `succeeded`, `partiallySucceeded`, `failed`, `canceled`, or `none`. |
| `top` | integer | No | Maximum number of runs to return (`1` to `100`). Defaults to `25`. |
| `continuationToken` | string | No | Continuation token from a previous `list_my_pipeline_runs` response. |

**Response**

Returns `{ userId, userDisplayName?, projectId, count, hasMore, continuationToken?, runs }` in both `structuredContent` and JSON text. Runs sort deterministically by `queueTime` descending and tie-break by `id` descending.

**Error Cases**

- `AzureDevOpsValidationError` when `projectId` is unset or when `top` or `pipelineIds` is invalid.
- `AzureDevOpsResourceNotFoundError` when the authenticated caller identity or project cannot be resolved.
- `AzureDevOpsAuthenticationError` when credentials lack build read access (`vso.build`).

**Example**

```json
{
  "projectId": "MyProject",
  "branch": "main",
  "status": "completed",
  "top": 25
}
```

### `list_my_pending_approvals`

List pipeline approvals assigned to the authenticated caller, ordered oldest-first so you see the longest-waiting approvals first.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+ (REST API `6.0-preview.1` or newer). Azure DevOps Server 2019 RTM (API `5.0`) does not support `_apis/pipelines` and returns `AzureDevOpsValidationError`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `state` | string | No | Approval state filter: `pending` (default), `approved`, `rejected`, `skipped`, `canceled`, `timedOut`, or `all`. |
| `top` | integer | No | Maximum number of approvals to return (`1` to `100`). Defaults to `50`. |

**Response**

Returns `{ userId, userDisplayName?, projectId, state, count, totalCount, hasMore, approvals }` in both `structuredContent` and JSON text. Approvals sort deterministically oldest-first by `createdOn` ascending and tie-break by `id` ascending.

**Error Cases**

- `AzureDevOpsValidationError` on Azure DevOps Server 2019 RTM (API `5.0`) because `_apis/pipelines` is absent, or when `projectId` or `top` is invalid.
- `AzureDevOpsResourceNotFoundError` when the authenticated caller identity or project does not exist.
- `AzureDevOpsAuthenticationError` when credentials lack build read access (`vso.build`).

**Example**

```json
{
  "projectId": "MyProject",
  "state": "pending",
  "top": 50
}
```

### `get_pipeline_run`

Get full details and artifact summaries for a specific pipeline run identified by `runId` or by `buildNumber` with an optional pipeline scope. Set `includeArtifactFiles` to `true` to expand artifact file listings.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+ (REST API `6.0-preview.1` or newer). Azure DevOps Server 2019 RTM (API `5.0`) does not support `_apis/pipelines` and returns `AzureDevOpsValidationError`. For classic builds on Server 2019, use `pipeline_timeline`, `get_pipeline_log`, or `get_build_test_results`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `runId` | integer | Conditional | Numeric run (build) ID. Provide exactly one of `runId` or `buildNumber`. |
| `buildNumber` | string | Conditional | Build number as shown in the Azure DevOps UI, such as `20240115.3`. Provide exactly one of `runId` or `buildNumber`. |
| `pipelineId` | integer | No | Optional pipeline ID that scopes `buildNumber` lookups and verifies the run belongs to that pipeline. Mutually exclusive with `pipelineName`. |
| `pipelineName` | string | No | Optional pipeline name (optionally `Folder/Name`) as an alternative to `pipelineId`. |
| `includeArtifactFiles` | boolean | No | If `true`, expand artifact contents to list file and folder paths (downloads `PipelineArtifact` ZIP archives up to 25 MiB). Defaults to `false`, returning artifact metadata summaries only. |

**Response**

Returns the pipeline run object enriched with an `artifacts` array containing `name`, `type` (`PipelineArtifact` or `Container`), and download metadata. When `includeArtifactFiles` is `true`, each artifact also includes listed file and folder `items` and `itemsTruncated`.

**Error Cases**

- `AzureDevOpsResourceNotFoundError` when the project, run, `pipelineName`, or `buildNumber` does not exist, or when `runId` does not belong to the specified pipeline.
- `AzureDevOpsValidationError` on Azure DevOps Server 2019 RTM (API `5.0`), or when you pass both or neither of `runId` and `buildNumber`. The tool also throws this error when `buildNumber` or `pipelineName` is ambiguous.
- `AzureDevOpsAuthenticationError` when authentication fails.

**Example**

```json
{
  "projectId": "MyProject",
  "pipelineName": "CI Build",
  "buildNumber": "20240115.3"
}
```

### `download_pipeline_artifact`

Download a single text file from a pipeline run artifact (container or pipeline artifact) and return its textual content.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server. Server 2019 RTM supports classic Container build artifacts only. YAML `PipelineArtifact` downloads require Server 2020 or later or Azure DevOps Services.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `artifactPath` | string | Yes | Artifact name and relative file path formatted as `<artifactName>/<path/to/file>`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `runId` | integer | Conditional | Numeric run (build) ID. Provide exactly one of `runId` or `buildNumber`. |
| `buildNumber` | string | Conditional | Build number such as `20240115.3`. Provide exactly one of `runId` or `buildNumber`. |
| `pipelineId` | integer | No | Optional pipeline ID to scope `buildNumber` lookups and verify pipeline ownership. Mutually exclusive with `pipelineName`. |
| `pipelineName` | string | No | Optional pipeline name (optionally `Folder/Name`) as an alternative to `pipelineId`. |

**Response**

Returns `{ artifact, path, content }` with the artifact name, full requested path, and UTF-8 text content.

**Error Cases**

- `AzureDevOpsResourceNotFoundError` when the run, artifact, or file path does not exist.
- `AzureDevOpsValidationError` when run identifiers are missing or ambiguous.
- `AzureDevOpsAuthenticationError` when artifact storage access fails.

**Example**

```json
{
  "projectId": "MyProject",
  "runId": 13590799,
  "artifactPath": "build-reports/summary.json"
}
```

### `pipeline_timeline`

Retrieve the stage, job, and task timeline for a pipeline run, with optional `state` and `result` filters to reduce response size.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `runId` | integer | Conditional | Numeric run (build) ID. Provide exactly one of `runId` or `buildNumber`. |
| `buildNumber` | string | Conditional | Build number such as `20240115.3`. Provide exactly one of `runId` or `buildNumber`. |
| `timelineId` | string | No | Specific timeline Globally Unique Identifier (GUID). Defaults to the primary run timeline. |
| `pipelineId` | integer | No | Optional pipeline ID that scopes `buildNumber` lookups. Mutually exclusive with `pipelineName`. |
| `pipelineName` | string | No | Optional pipeline name (optionally `Folder/Name`) as an alternative to `pipelineId`. |
| `state` | string or string[] | No | Filter timeline records by state: `pending`, `inProgress`, or `completed`. |
| `result` | string or string[] | No | Filter timeline records by result: `succeeded`, `succeededWithIssues`, `failed`, `canceled`, `skipped`, or `abandoned`. |

**Response**

Returns `{ id, records }`. Each record contains `id`, `name`, `type` (`Stage`, `Job`, or `Task`), `parentId`, `state`, `result`, `startTime`, `finishTime`, and optional `log` (`id`, `url`).

**Error Cases**

- `AzureDevOpsResourceNotFoundError` when the project, run, or timeline does not exist.
- `AzureDevOpsValidationError` when run identifiers or filter values are invalid.
- `AzureDevOpsAuthenticationError` when authentication fails.

**Example**

```json
{
  "projectId": "MyProject",
  "pipelineName": "CI Build",
  "buildNumber": "20240115.3",
  "result": ["failed", "succeededWithIssues"]
}
```

### `get_pipeline_log`

Retrieve log content for a specific timeline `logId` as plain text or structured JSON lines, with optional line range slicing.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `logId` | integer | Yes | Numeric log ID obtained from a `pipeline_timeline` record. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `runId` | integer | Conditional | Numeric run (build) ID. Provide exactly one of `runId` or `buildNumber`. |
| `buildNumber` | string | Conditional | Build number such as `20240115.3`. Provide exactly one of `runId` or `buildNumber`. |
| `format` | string | No | Output format: `plain` (default) or `json`. |
| `startLine` | integer | No | Starting line number for slicing large logs. |
| `endLine` | integer | No | Ending line number (exclusive when paired with `startLine`). |
| `pipelineId` | integer | No | Optional pipeline ID that scopes `buildNumber` lookups. Mutually exclusive with `pipelineName`. |
| `pipelineName` | string | No | Optional pipeline name (optionally `Folder/Name`) as an alternative to `pipelineId`. |

**Response**

Returns a newline-delimited string when `format` is `plain` (or omitted), or a structured JSON array of log line entries when `format` is `json`.

**Error Cases**

- `AzureDevOpsResourceNotFoundError` when the run, project, or log ID does not exist.
- `AzureDevOpsValidationError` when run identifiers or `format` values are invalid.
- `AzureDevOpsAuthenticationError` when authentication fails.

**Example**

```json
{
  "projectId": "MyProject",
  "runId": 13590799,
  "logId": 12,
  "format": "plain",
  "startLine": 0,
  "endLine": 200
}
```

### `trigger_pipeline`

Queue a new run for a pipeline identified by `pipelineId` or `pipelineName`, with optional branch override, runtime variables, template parameters, and skipped stages.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+ (REST API `6.0-preview.1` or newer). Azure DevOps Server 2019 RTM (API `5.0`) does not support `_apis/pipelines` and returns `AzureDevOpsValidationError`. For classic builds on Server 2019, use `pipeline_timeline`, `get_pipeline_log`, or `get_build_test_results`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `pipelineId` | integer | Conditional | Numeric pipeline ID. Provide exactly one of `pipelineId` or `pipelineName`. |
| `pipelineName` | string | Conditional | Pipeline name (optionally `Folder/Name`). Provide exactly one of `pipelineId` or `pipelineName`. |
| `branch` | string | No | Branch name such as `main` or `feature/my-branch`. Uses the pipeline default branch when omitted. |
| `variables` | object | No | Map of runtime variables keyed by name, each shaped as `{ "value": string, "isSecret"?: boolean }`. |
| `templateParameters` | object | No | Key-value parameters for YAML template pipelines. |
| `stagesToSkip` | string[] | No | List of stage names to skip in the triggered run. |

**Response**

Returns the newly queued pipeline run object containing `id`, `name`, `createdDate`, `state`, `result`, `url`, `_links`, and `variables`.

**Error Cases**

- `AzureDevOpsValidationError` on Azure DevOps Server 2019 RTM (API `5.0`), or when you pass both or neither of `pipelineId` and `pipelineName`. The tool also throws this error when `pipelineName` is ambiguous.
- `AzureDevOpsResourceNotFoundError` when the project or pipeline does not exist.
- Permission error when credentials lack build execute access (`vso.build_execute`).

**Example**

```json
{
  "projectId": "MyProject",
  "pipelineName": "CI Build",
  "branch": "feature/my-branch",
  "variables": {
    "deployEnvironment": {
      "value": "staging",
      "isSecret": false
    }
  },
  "stagesToSkip": ["PerfTests"]
}
```

### `get_build_test_results`

Retrieve aggregated test run summaries and individual test case results for a pipeline run. Defaults to failure-focused outcomes (`Failed`, `Aborted`, `Timeout`, `Error`) with error messages and stack traces.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2019+ (uses the cross-platform Test API `5.0`+)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `runId` | integer | Conditional | Numeric run (build) ID. Provide exactly one of `runId` or `buildNumber`. |
| `buildNumber` | string | Conditional | Build number such as `20240115.3`. Provide exactly one of `runId` or `buildNumber`. |
| `pipelineId` | integer | No | Optional pipeline ID that scopes `buildNumber` lookups. Mutually exclusive with `pipelineName`. |
| `pipelineName` | string | No | Optional pipeline name (optionally `Folder/Name`) as an alternative to `pipelineId`. |
| `outcomes` | string or array | No | Filter by test outcome names (`Unspecified`, `None`, `Passed`, `Failed`, `Inconclusive`, `Timeout`, `Aborted`, `Blocked`, `NotExecuted`, `Warning`, `Error`, `NotApplicable`, `Paused`, `InProgress`, `NotImpacted`), numeric codes `0` to `14`, or `"all"`. Defaults to `["Failed", "Aborted", "Timeout", "Error"]`. |
| `detailsToInclude` | string | No | Extra detail per test result: `None` (default), `Iterations`, `WorkItems`, `SubResults`, or `Point`. Non-`None` values cap per-run API `$top` at `200`. |
| `maxResults` | integer | No | Maximum total test results returned across all test runs (`1` to `1000`, default `100`). |
| `skip` | integer | No | Non-negative number of test results to skip per test run for pagination (default `0`). |
| `topRuns` | integer | No | Maximum number of test runs inspected for the build (`1` to `200`, default `50`). |

**Response**

Returns `{ buildId, projectId, summary, runs, results, truncated }`:

- `summary`: Totals across inspected runs (`totalRuns`, `totalTests`, `passedTests`, `failedTests`, `incompleteTests`, `notApplicableTests`).
- `runs`: Per-run summaries (`id`, `name`, `state`, `isAutomated`, test counts, timestamps, `url`).
- `results`: Filtered test case items (`runId`, `id`, `runName`, `testCaseTitle`, `automatedTestName`, `automatedTestStorage`, `outcome`, `errorMessage`, `stackTrace`, `durationInMs`, optional `failingSince` and `associatedBugs`).
- `truncated`: `true` when additional test runs or results exist beyond `topRuns`, `maxResults`, or per-run API ceilings.

**Error Cases**

- `AzureDevOpsValidationError` when `outcomes`, `detailsToInclude`, `maxResults`, `skip`, or run identifiers are invalid.
- `AzureDevOpsResourceNotFoundError` when the build or project does not exist.
- `AzureDevOpsAuthenticationError` or `AzureDevOpsPermissionError` when credentials lack test read access (`vso.test`).

**Example**

```json
{
  "projectId": "MyProject",
  "runId": 13590799,
  "outcomes": ["Failed", "Timeout"],
  "detailsToInclude": "WorkItems",
  "maxResults": 50
}
```

### `retry_pipeline_stage`

Retry, cancel, or run a specific stage in an existing pipeline run.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+ (REST API `6.0-preview.1` or newer). Azure DevOps Server 2019 (API `5.0`) does not expose the stage update endpoint and returns an `AzureDevOpsValidationError`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `stageRefName` | string | Yes | Stage reference name (identifier) from the pipeline YAML or `pipeline_timeline`, such as `Test`, `Build`, or `Deploy`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `runId` | integer | Conditional | Numeric run (build) ID. Provide exactly one of `runId` or `buildNumber`. |
| `buildNumber` | string | Conditional | Build number such as `20240115.3`. Provide exactly one of `runId` or `buildNumber`. |
| `pipelineId` | integer | No | Optional pipeline ID that scopes `buildNumber` lookups. Mutually exclusive with `pipelineName`. |
| `pipelineName` | string | No | Optional pipeline name (optionally `Folder/Name`) as an alternative to `pipelineId`. |
| `state` | string | No | Action to perform on the stage: `retry` (default), `cancel`, or `run` (for manual or deferred stages). |
| `forceRetryAllJobs` | boolean | No | When retrying, set `true` to re-run all jobs including succeeded ones. Defaults to `false` (retries only failed or canceled jobs). |
| `retryDependencies` | boolean | No | Controls whether dependent downstream stages also retry. Omitted from the API request unless explicitly set. |

**Response**

Returns `{ buildId, stageRefName, state, forceRetryAllJobs, status: "accepted", retryDependencies? }`.

```json
{
  "buildId": 13590799,
  "stageRefName": "Deploy",
  "state": "retry",
  "forceRetryAllJobs": false,
  "status": "accepted"
}
```

**Error Cases**

- `AzureDevOpsValidationError` on Azure DevOps Server 2019 (API `5.0`) or when `stageRefName` is empty. The tool also throws this error when `state` is invalid or the stage cannot transition.
- `AzureDevOpsResourceNotFoundError` when the project, build, or `stageRefName` does not exist.
- `AzureDevOpsAuthenticationError` or `AzureDevOpsPermissionError` when credentials lack build execute permissions (`vso.build_execute`).

**Example**

```json
{
  "projectId": "MyProject",
  "pipelineName": "CI Build",
  "buildNumber": "20240115.3",
  "stageRefName": "Test",
  "state": "retry",
  "forceRetryAllJobs": false
}
```

### `get_build_changes`

List commits or source changes associated with a build.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2019–2022

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `buildId` | integer | Yes | Positive numeric ID of the build or pipeline run. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `top` | integer | No | Maximum number of changes to return (`1` to `200`, default `50`). |
| `continuationToken` | string | No | Continuation token from a previous page of build changes. |
| `includeSourceChange` | boolean | No | Include the source commit even when no changes occurred since the previous build. |

**Response**

Returns structured JSON `{ projectId, buildId, count, continuationToken?, changes }` where each item includes `id`, `type`, `message`, `messageTruncated`, `author`, `timestamp`, `location`, and `displayUri`.

**Error Cases**

- `AzureDevOpsValidationError` when `buildId` is not a positive integer or `top` is outside `1` to `200`.
- `AzureDevOpsAuthenticationError` (`401`) or `AzureDevOpsPermissionError` (`403`) when credentials lack `vso.build`.

**Example**

```json
{
  "projectId": "MyProject",
  "buildId": 13590799,
  "top": 25,
  "includeSourceChange": true
}
```

### `list_pipeline_revisions`

List revision history for a pipeline or build definition.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2019–2022

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `pipelineId` | integer | Yes | Positive numeric ID of the pipeline or build definition. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `top` | integer | No | Maximum number of revisions to return (`1` to `200`, default `50`). |
| `order` | enum | No | Sort order by revision number: `desc` (newest first, default) or `asc` (oldest first). |

**Response**

Returns structured JSON `{ projectId, pipelineId, order, totalCount, count, revisions }` where each entry includes `revision`, `name`, `changedDate`, `changedBy`, `changeType`, `comment`, and `definitionUrl`.

**Error Cases**

- `AzureDevOpsValidationError` when `pipelineId` is not a positive integer or `top` is outside `1` to `200`.
- `AzureDevOpsAuthenticationError` (`401`) or `AzureDevOpsPermissionError` (`403`) when credentials lack `vso.build`.

**Example**

```json
{
  "projectId": "MyProject",
  "pipelineId": 42,
  "top": 20,
  "order": "desc"
}
```

### `create_pipeline`

Create a new YAML pipeline using negotiated `POST /_apis/pipelines`.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+ (returns `AzureDevOpsValidationError` on Server 2019 RTM `5.0`)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | Yes | Name of the new YAML pipeline (no control or forbidden path characters). |
| `yamlPath` | string | Yes | Path to the YAML file in the repository (rejects `..` traversal and control characters). |
| `repositoryId` | string | Yes | Repository GUID or name. For `azureReposGit`, non-UUID names resolve automatically through the Git API. For external providers, pass `owner/repo`. |
| `repositoryType` | enum | No | Repository provider: `azureReposGit` (default), `gitHub`, `gitHubEnterprise`, or `bitbucket`. |
| `serviceConnectionId` | string | Conditional | Service connection UUID. Required when `repositoryType` is `gitHub`, `gitHubEnterprise`, or `bitbucket`. |
| `folder` | string | No | Optional folder path normalized with a leading backslash (defaults to `\`). |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |

**Response**

Returns structured JSON `{ projectId, id, name, folder, revision?, url?, webUrl?, yamlPath, repositoryType, repositoryId, repositoryName? }`.

**Error Cases**

- `AzureDevOpsValidationError` on Azure DevOps Server 2019 RTM (`5.0`), or when `name`, `folder`, `yamlPath`, or `serviceConnectionId` fails validation.
- `AzureDevOpsResourceNotFoundError` when an `azureReposGit` repository name cannot be found in the project.
- `AzureDevOpsAuthenticationError` (`401`) or `AzureDevOpsPermissionError` (`403`) when credentials lack `vso.build_execute` (or `vso.code` for repository name resolution).

**Example**

```json
{
  "projectId": "MyProject",
  "name": "Service CI",
  "folder": "apps/service",
  "yamlPath": "/azure-pipelines.yml",
  "repositoryType": "azureReposGit",
  "repositoryId": "my-service"
}
```

### `rename_pipeline`

Rename a pipeline or build definition and optionally move it to a new folder.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2019–2022

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `pipelineId` | integer | Yes | Positive numeric ID of the pipeline or build definition. |
| `newName` | string | Yes | New name for the pipeline (no control or forbidden path characters). |
| `newFolder` | string | No | Optional new folder path normalized with a leading backslash. Preserves the current folder when omitted. |
| `comment` | string | No | Optional revision comment recorded in the definition history. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |

**Response**

Returns structured JSON `{ projectId, pipelineId, previousName, name, previousFolder, folder, revision?, comment?, url?, webUrl? }`.

**Error Cases**

- `AzureDevOpsValidationError` when `pipelineId` is invalid or `newName` / `newFolder` contains forbidden characters.
- `AzureDevOpsResourceNotFoundError` when the pipeline definition does not exist (`404`).
- `AzureDevOpsAuthenticationError` (`401`) or `AzureDevOpsPermissionError` (`403`) when credentials lack `vso.build_execute`.

**Example**

```json
{
  "projectId": "MyProject",
  "pipelineId": 42,
  "newName": "Service CI v2",
  "newFolder": "platform/ci",
  "comment": "Move pipeline into platform folder"
}
```
