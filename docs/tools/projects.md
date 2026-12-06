# Projects Toolset Reference

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The `projects` Model Context Protocol (MCP) toolset exposes 4 read-only tools for discovering Azure DevOps projects, process details, and teams. Each tool section lists annotations, compatibility, parameters, responses, error cases, and JSON examples.

## Overview

Use the `projects` toolset to discover projects, inspect process templates and work item metadata, and list teams across an organization or collection. All 4 tools are read-only and work on both Azure DevOps Services and Azure DevOps Server.

- [`list_projects`](#list_projects)
- [`get_project`](#get_project)
- [`get_project_details`](#get_project_details)
- [`list_teams`](#list_teams)

## Tools

### `list_projects`

List all projects accessible to the authenticated user in the configured organization or collection.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `stateFilter` | string | No | Team project state filter. Allowed values: `all`, `wellFormed`, `createPending`, `deleting`, `new`, `unchanged`, or `deleted`. |
| `top` | number | No | Maximum number of projects to return in one request. |
| `skip` | number | No | Number of projects to skip for pagination. |
| `continuationToken` | number | No | Continuation token returned by a previous page request. |

**Response**

Returns a JSON array of `TeamProject` objects. Each entry includes `id`, `name`, `description`, `url`, `state`, `revision`, `visibility`, and `lastUpdateTime`.

```json
[
  {
    "id": "project-guid-1",
    "name": "Project One",
    "description": "Primary application project",
    "url": "https://dev.azure.com/my-org/_apis/projects/project-guid-1",
    "state": "wellFormed",
    "revision": 123,
    "visibility": "private",
    "lastUpdateTime": "2025-01-15T12:00:00.000Z"
  }
]
```

**Error Cases**

- Authentication failure when credentials are missing, invalid, or expired.
- Permission failure when the caller lacks project read access (`vso.project`).
- Network or server error when the target organization or collection URL is unreachable.

**Example**

```json
{
  "stateFilter": "wellFormed",
  "top": 50,
  "skip": 0
}
```

### `get_project`

Get core metadata for a single project by name or ID. Use `get_project_details` instead when you need process templates, work item types, fields, or teams.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns a `TeamProject` object containing `id`, `name`, `description`, `url`, `state`, `revision`, `visibility`, `capabilities`, and `lastUpdateTime`.

**Error Cases**

- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Resource not found error when the project does not exist or is not visible to the caller.
- Authentication or permission error when credentials are invalid or lack project read access.

**Example**

```json
{
  "projectId": "Project One"
}
```

### `get_project_details`

Get comprehensive project details with optional expansion of process template metadata, work item types, field definitions, and teams.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `includeProcess` | boolean | No | Include process template metadata. Defaults to `false`. |
| `includeWorkItemTypes` | boolean | No | Include work item types and hierarchy info. Requires `includeProcess: true`. Defaults to `false`. |
| `includeFields` | boolean | No | Include field definitions per work item type. Requires `includeWorkItemTypes: true`. Defaults to `false`. |
| `includeTeams` | boolean | No | Include teams associated with the project. Defaults to `false`. |
| `expandTeamIdentity` | boolean | No | Expand team identity metadata when `includeTeams` is `true`. Defaults to `false`. |

**Response**

Returns an extended `TeamProject` object. Optional top-level fields include `process` (with `workItemTypes` and `hierarchyInfo`) and `teams` when the corresponding include flags are enabled.

**Error Cases**

- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Resource not found error when the project ID or name does not match an accessible project.
- Permission error when the caller lacks access to process metadata or team details.

**Example**

```json
{
  "projectId": "Project One",
  "includeProcess": true,
  "includeWorkItemTypes": true,
  "includeFields": true,
  "includeTeams": true
}
```

### `list_teams`

List teams in one project or across every project in the organization or collection.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server. On Azure DevOps Server 2019 (REST API 5.0), `expandIdentity` is automatically omitted because the server rejects `$expandIdentity`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT` unless `allProjects` is `true`. Lists teams across all projects when omitted and no default project is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `allProjects` | boolean | No | When `true`, lists teams across all projects in the organization or collection and ignores both `projectId` and `AZURE_DEVOPS_DEFAULT_PROJECT`. |
| `mine` | boolean | No | When `true`, returns only teams that include the authenticated user as a member. |
| `top` | integer | No | Maximum number of teams to return (`1` to `1000`). Defaults to `100`. |
| `skip` | integer | No | Number of teams to skip for pagination (`>= 0`). |
| `expandIdentity` | boolean | No | When `true`, expands identity metadata in returned team objects. Supported on Azure DevOps Services and Azure DevOps Server 2020+. |

**Response**

Returns a JSON array of `WebApiTeam` objects. Each entry includes `id`, `name`, `url`, `description`, `identityUrl`, `projectName`, and `projectId`, plus `identity` when `expandIdentity` is enabled and supported.

```json
[
  {
    "id": "team-guid-1",
    "name": "Platform Team",
    "description": "Core platform engineering team",
    "projectId": "project-guid-1",
    "projectName": "Project One",
    "url": "https://dev.azure.com/my-org/_apis/projects/project-guid-1/teams/team-guid-1"
  }
]
```

**Error Cases**

- Validation error when `top` is outside `1` to `1000` or `skip` is negative.
- Resource not found error when a specified `projectId` does not exist.
- Authentication or permission error when credentials are invalid or lack project read permissions.

**Example**

```json
{
  "projectId": "Project One",
  "mine": true,
  "top": 50
}
```
