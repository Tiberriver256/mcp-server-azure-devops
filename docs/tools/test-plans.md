# Test Plans Toolset Reference

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The `test-plans` Model Context Protocol (MCP) toolset exposes 10 tools for managing Azure Test Plans, suites, and test cases. Each tool section lists annotations, compatibility, parameters, responses, error cases, and JSON examples.

## Overview

Use the `test-plans` toolset to manage Azure DevOps Test Plans, Test Suites, suite memberships, and Test Case work items. The nine plan and suite tools require Azure DevOps Services or Azure DevOps Server 2020 or newer. Standalone `create_test_case` works on Azure DevOps Server 2019 or newer via the Work Item Tracking (WIT) API. Attaching a test case with `planId` and `suiteId` requires Server 2020 or newer.

Reading test plans and suites requires Test Management Read (`vso.test`). Creating or modifying plans, suites, or memberships requires `vso.test_write` and a **Basic + Test Plans** or Visual Studio Enterprise license. Creating Test Case work items requires Work Items Read and Write (`vso.work_write`).

- [`list_test_plans`](#list_test_plans)
- [`get_test_plan`](#get_test_plan)
- [`create_test_plan`](#create_test_plan)
- [`list_test_suites`](#list_test_suites)
- [`get_test_suite`](#get_test_suite)
- [`create_test_suite`](#create_test_suite)
- [`list_suite_test_cases`](#list_suite_test_cases)
- [`add_test_cases_to_suite`](#add_test_cases_to_suite)
- [`remove_test_cases_from_suite`](#remove_test_cases_from_suite)
- [`create_test_case`](#create_test_case)

## Tools

### `list_test_plans`

List test plans in a project with optional owner filtering, active filtering, and continuation-token pagination.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `owner` | string | No | Filter by test plan owner display name, email, or identity ID. |
| `filterActivePlans` | boolean | No | When `true`, returns only active test plans. |
| `includePlanDetails` | boolean | No | When `true`, includes full plan details such as area path, iteration, dates, and root suite. |
| `continuationToken` | string | No | Continuation token returned by a previous page response. |

**Response**

Returns `{ testPlans: TestPlan[], continuationToken?: string }`.

**Error Cases**

- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Permission error when the caller lacks `vso.test`.
- Server version error on Azure DevOps Server 2019 where the Test Plan 6.0 API is unavailable.

**Example**

```json
{
  "projectId": "MyProject",
  "filterActivePlans": true,
  "includePlanDetails": true
}
```

### `get_test_plan`

Get details of a specific test plan by numeric ID, including its `rootSuite` ID.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `planId` | integer | Yes | Positive numeric ID of the test plan. |

**Response**

Returns the `TestPlan` object including `id`, `name`, `state`, `iteration`, `areaPath`, and `rootSuite`.

**Error Cases**

- Validation error when `projectId` cannot be resolved or `planId` is not a positive integer.
- Resource not found error when the test plan does not exist in the project.
- Permission error when the caller lacks `vso.test`.

**Example**

```json
{
  "projectId": "MyProject",
  "planId": 10
}
```

### `create_test_plan`

Create a new test plan in a project with optional iteration, area path, schedule dates, owner, and build link.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `name` | string | Yes | Name of the new test plan. |
| `iteration` | string | No | Iteration path for the test plan, such as `MyProject\Sprint 1`. Defaults to `projectId` when omitted. |
| `areaPath` | string | No | Area path for the test plan. |
| `description` | string | No | Description of the test plan. |
| `startDate` | string | No | Start date in ISO 8601 format, such as `2026-06-01`. |
| `endDate` | string | No | End date in ISO 8601 format, such as `2026-06-30`. Must be on or after `startDate`. |
| `state` | string | No | State of the test plan, such as `Active` or `Inactive`. |
| `ownerId` | string | No | User Globally Unique Identifier (GUID) of the test plan owner. |
| `buildId` | integer | No | Optional positive numeric build ID associated with the test plan. |

**Response**

Returns the created `TestPlan` object including its assigned `id` and `rootSuite`.

**Error Cases**

- Validation error when `name` is empty, `startDate` or `endDate` is invalid ISO 8601, or `endDate` precedes `startDate`.
- Permission or license error when the caller lacks `vso.test_write` or a **Basic + Test Plans** license.

**Example**

```json
{
  "projectId": "MyProject",
  "name": "Release 1.0 Regression",
  "iteration": "MyProject\\Sprint 1",
  "startDate": "2026-06-01",
  "endDate": "2026-06-30"
}
```

### `list_test_suites`

List test suites in a test plan as a flat list or nested tree hierarchy with continuation-token pagination.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `planId` | integer | Yes | Positive numeric ID of the test plan. |
| `expand` | string | No | Optional details to expand: `none`, `children`, or `defaultTesters`. |
| `asTreeView` | boolean | No | When `true`, returns suites nested as a hierarchy instead of a flat list. |
| `continuationToken` | string | No | Continuation token returned by a previous page response. |

**Response**

Returns `{ testSuites: TestSuite[], continuationToken?: string }`.

**Error Cases**

- Validation error when `projectId` cannot be resolved or `planId` is invalid.
- Resource not found error when the test plan does not exist.
- Permission error when the caller lacks `vso.test`.

**Example**

```json
{
  "projectId": "MyProject",
  "planId": 10,
  "expand": "children",
  "asTreeView": true
}
```

### `get_test_suite`

Get details of a specific test suite by plan ID and suite ID.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `planId` | integer | Yes | Positive numeric ID of the test plan. |
| `suiteId` | integer | Yes | Positive numeric ID of the test suite. |
| `expand` | string | No | Optional details to expand: `none`, `children`, or `defaultTesters`. |

**Response**

Returns the `TestSuite` object including `id`, `name`, `suiteType`, `parentSuite`, and optional expanded fields.

**Error Cases**

- Validation error when `projectId` cannot be resolved or IDs are invalid.
- Resource not found error when the plan or suite does not exist.
- Permission error when the caller lacks `vso.test`.

**Example**

```json
{
  "projectId": "MyProject",
  "planId": 10,
  "suiteId": 11,
  "expand": "defaultTesters"
}
```

### `create_test_suite`

Create a static, requirement-based, or query-based test suite under a test plan. When you omit `parentSuiteId`, the server resolves and uses the plan's `rootSuite` ID automatically.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `planId` | integer | Yes | Positive numeric ID of the parent test plan. |
| `name` | string | Yes | Name of the new test suite. |
| `suiteType` | string | No | Suite type: `staticTestSuite` (default), `requirementTestSuite`, or `dynamicTestSuite`. |
| `parentSuiteId` | integer | No | Parent static suite ID. Defaults to the test plan `rootSuite` ID when omitted. |
| `requirementId` | integer | Conditional | Requirement, User Story, or Product Backlog Item work item ID. Required when `suiteType` is `requirementTestSuite`. |
| `queryString` | string | Conditional | Work Item Query Language (WIQL) query returning Test Case work items. Required when `suiteType` is `dynamicTestSuite`. |
| `inheritDefaultConfigurations` | boolean | No | When `true`, the suite inherits default configurations from its parent suite. |

**Response**

Returns the created `TestSuite` object.

**Error Cases**

- Validation error when `requirementId` is missing for `requirementTestSuite` or `queryString` is missing for `dynamicTestSuite`.
- Resource not found error when the parent test plan or `rootSuite` does not exist.
- Permission or license error when the caller lacks `vso.test_write` or a **Basic + Test Plans** license.

**Example**

```json
{
  "projectId": "MyProject",
  "planId": 10,
  "name": "Authentication Smoke Suite",
  "suiteType": "staticTestSuite"
}
```

### `list_suite_test_cases`

List test cases linked to a specific test suite with optional filters, work item fields, and continuation-token pagination.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `planId` | integer | Yes | Positive numeric ID of the test plan. |
| `suiteId` | integer | Yes | Positive numeric ID of the test suite. |
| `testIds` | integer[] | No | Filter by specific Test Case work item IDs. |
| `configurationIds` | integer[] | No | Filter by test configuration IDs. |
| `witFields` | string[] | No | Work item field reference names to include, such as `System.Title` and `Microsoft.VSTS.TCM.Steps`. |
| `expand` | boolean | No | Include full work item field details. Defaults to `true` in Azure DevOps. |
| `isRecursive` | boolean | No | Include test cases from child suites recursively on Azure DevOps Services (REST API `7.1+`). Omitted unless explicitly `true` for Azure DevOps Server 2020 and 2022 (`6.0` and `7.0`) compatibility. |
| `continuationToken` | string | No | Continuation token returned by a previous page response. |

**Response**

Returns `{ testCases: TestCase[], continuationToken?: string }`.

**Error Cases**

- Validation error when `projectId` cannot be resolved or IDs are invalid.
- Resource not found error when the plan or suite does not exist.
- Permission error when the caller lacks `vso.test`.

**Example**

```json
{
  "projectId": "MyProject",
  "planId": 10,
  "suiteId": 11,
  "witFields": ["System.Title", "System.State"]
}
```

### `add_test_cases_to_suite`

Attach one or more existing Test Case work items to a static or requirement-based test suite.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `planId` | integer | Yes | Positive numeric ID of the test plan. |
| `suiteId` | integer | Yes | Positive numeric ID of the static or requirement-based test suite. |
| `testCaseIds` | integer[] | Yes | Non-empty list of Test Case work item IDs to attach. |
| `configurationIds` | integer[] | No | Optional test configuration IDs to assign to the added test cases. |

**Response**

Returns an array of `TestCase` suite assignment objects.

**Error Cases**

- Validation error when `testCaseIds` is empty or `projectId` cannot be resolved.
- Bad request error when `suiteId` refers to a query-based (`dynamicTestSuite`) suite.
- Permission or license error when the caller lacks `vso.test_write` or a **Basic + Test Plans** license.

**Example**

```json
{
  "projectId": "MyProject",
  "planId": 10,
  "suiteId": 11,
  "testCaseIds": [101, 102]
}
```

### `remove_test_cases_from_suite`

Detach one or more test cases from a static test suite without deleting the underlying Test Case work items.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `planId` | integer | Yes | Positive numeric ID of the test plan. |
| `suiteId` | integer | Yes | Positive numeric ID of the static test suite. |
| `testCaseIds` | integer[] | Yes | Non-empty list of Test Case work item IDs to detach from the suite. |

**Response**

Returns `{ removedTestCaseIds, planId, suiteId }`.

**Error Cases**

- Validation error when `testCaseIds` is empty or `projectId` cannot be resolved.
- Bad request error when `suiteId` is not a static test suite.
- Permission or license error when the caller lacks `vso.test_write` or a **Basic + Test Plans** license.

**Example**

```json
{
  "projectId": "MyProject",
  "planId": 10,
  "suiteId": 11,
  "testCaseIds": [101]
}
```

### `create_test_case`

Create a `Test Case` work item with structured test steps encoded as `Microsoft.VSTS.TCM.Steps` XML, optional requirement linking via `Microsoft.VSTS.Common.TestedBy-Reverse`, and optional immediate suite attachment.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2019+ for standalone creation (WIT API), or Server 2020+ when attaching with `planId` and `suiteId`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `title` | string | Yes | Title of the new Test Case work item. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `description` | string | No | HTML description of the test case. |
| `steps` | object[] | No | Ordered steps (`{ action: string, expectedResult?: string }[]`) encoded into `Microsoft.VSTS.TCM.Steps` XML with sequential step IDs starting at `2`. |
| `priority` | integer | No | Priority value from `1` to `4`. |
| `areaPath` | string | No | Area path for the work item. |
| `iterationPath` | string | No | Iteration path for the work item. |
| `assignedTo` | string | No | Assignee email or display name. |
| `tags` | string[] | No | Tags to apply to the test case. |
| `requirementId` | integer | No | Requirement, User Story, or Product Backlog Item work item ID to link via `Microsoft.VSTS.Common.TestedBy-Reverse`. |
| `planId` | integer | Conditional | Test plan ID for immediate suite attachment. Provide `suiteId` with this parameter. |
| `suiteId` | integer | Conditional | Test suite ID for immediate suite attachment. Provide `planId` with this parameter. |
| `configurationIds` | integer[] | No | Optional test configuration IDs when attaching to `planId` and `suiteId`. Requires both `planId` and `suiteId`. |

**Response**

Returns `{ workItem, suiteAssignment? }`, where `workItem` is the created Test Case work item and `suiteAssignment` appears when you provide `planId` and `suiteId`.

**Error Cases**

- Validation error when `planId` and `suiteId` are not paired, or when you pass `configurationIds` without both. Also fails when `priority` is outside `1` to `4` or `projectId` cannot be resolved.
- Permission error when the caller lacks `vso.work_write` (or `vso.test_write` when attaching to a suite).

**Example**

```json
{
  "projectId": "MyProject",
  "title": "Verify login succeeds with valid PAT",
  "priority": 1,
  "steps": [
    {
      "action": "Configure a valid personal access token in the environment"
    },
    {
      "action": "Call list_projects",
      "expectedResult": "The tool returns a non-empty project list"
    }
  ],
  "requirementId": 42,
  "planId": 10,
  "suiteId": 11
}
```
