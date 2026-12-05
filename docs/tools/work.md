# Work and Sprint Tools

This reference documents the four read-only tools in the `work` toolset (aliases: `sprints`, `iterations`) for Model Context Protocol (MCP) users and runtime MCP client agents. Use these tools to inspect project iteration trees, team sprint schedules, team board settings, and work items assigned to a sprint.

All tools in this toolset support both **Azure DevOps Services** and **Azure DevOps Server** (2019, 2020, and 2022).

## Tools

### `list_iterations`

List project iteration (sprint) classification nodes and preserve both the integer `id` and the Universally Unique Identifier (UUID) `identifier` needed by `get_iteration_work_items`.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `path` | string | No | Relative iteration path beneath the project root, such as `Release 1`. Defaults to the project iteration root. |
| `depth` | integer | No | Depth of child iteration nodes to return (`0` to `10`). Defaults to `5` because Azure DevOps omits children when `$depth` is `0`. |

**Response**

Returns an `IterationNode` tree object:

```json
{
  "id": 12,
  "identifier": "a589a806-bf11-4d4f-a031-c19813331553",
  "name": "MyProject",
  "structureType": "iteration",
  "path": "\\MyProject\\Iteration",
  "hasChildren": true,
  "children": [
    {
      "id": 13,
      "identifier": "b620f412-90ab-4f5e-812c-44a8e9102211",
      "name": "Sprint 1",
      "structureType": "iteration",
      "path": "\\MyProject\\Iteration\\Sprint 1",
      "hasChildren": false,
      "attributes": {
        "startDate": "2026-11-02T00:00:00.000Z",
        "finishDate": "2026-11-13T00:00:00.000Z"
      },
      "url": "https://dev.azure.com/myorg/MyProject/_apis/wit/classificationNodes/Iterations/Sprint%201"
    }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `depth` is outside `0` to `10`, `projectId` is missing with no default project, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Credentials are missing, invalid, or expired (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission to read classification nodes (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project or relative `path` does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "path": "Release 1",
  "depth": 3
}
```

### `list_team_iterations`

List configured sprint iterations for a team and optionally filter by `past`, `current`, or `future` timeframe.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `timeframe` | string | No | Filter team iterations by `"past"`, `"current"`, or `"future"`. Defaults to all iterations. The server sends `$timeframe=current` to Azure DevOps for `current` and filters `past` and `future` client-side because Azure DevOps rejects them on the wire with HTTP 400. |

**Response**

Returns an array of `TeamIteration` objects with normalized `timeFrame` strings and ISO-8601 dates:

```json
[
  {
    "id": "b620f412-90ab-4f5e-812c-44a8e9102211",
    "name": "Sprint 1",
    "path": "MyProject\\Sprint 1",
    "attributes": {
      "startDate": "2026-11-02T00:00:00.000Z",
      "finishDate": "2026-11-13T00:00:00.000Z",
      "timeFrame": "current"
    },
    "url": "https://dev.azure.com/myorg/MyProject/MyTeam/_apis/work/teamsettings/iterations/b620f412-90ab-4f5e-812c-44a8e9102211"
  }
]
```

**Error Cases**

- `AzureDevOpsValidationError`: Invalid request parameters or missing project context (HTTP 400).
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission to read team iterations (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project or team does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "timeframe": "current"
}
```

### `get_team_settings`

Get sprint and board settings for a team and optionally fetch the team default and allowed area paths.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `includeAreaPaths` | boolean | No | When `true`, also queries team field values and populates the `areaPaths` object. Defaults to `false`. |

**Response**

Returns a `TeamSettingsResult` object with normalized `bugsBehavior` (`off`, `asRequirements`, or `asTasks`) and lowercase `workingDays`:

```json
{
  "backlogIteration": {
    "id": "a589a806-bf11-4d4f-a031-c19813331553",
    "name": "MyProject",
    "path": ""
  },
  "defaultIteration": {
    "id": "b620f412-90ab-4f5e-812c-44a8e9102211",
    "name": "Sprint 1",
    "path": "\\Sprint 1"
  },
  "defaultIterationMacro": "@currentIteration",
  "backlogVisibilities": {
    "Microsoft.EpicCategory": true,
    "Microsoft.FeatureCategory": true,
    "Microsoft.RequirementCategory": true
  },
  "bugsBehavior": "asRequirements",
  "workingDays": ["monday", "tuesday", "wednesday", "thursday", "friday"],
  "areaPaths": {
    "field": {
      "referenceName": "System.AreaPath"
    },
    "defaultValue": "MyProject\\Core Platform",
    "values": [
      {
        "value": "MyProject\\Core Platform",
        "includeChildren": true
      }
    ]
  }
}
```

**Error Cases**

- `AzureDevOpsValidationError`: Invalid parameters or missing project context (HTTP 400).
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission to read team settings (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project or team settings not found (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "includeAreaPaths": true
}
```

### `get_iteration_work_items`

Get work item relations assigned to a team iteration by UUID. Set `includeWorkItemDetails` to `true` to hydrate full work item records in batches of up to 200 items.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `iterationId` | string | Yes | Iteration UUID (`identifier` from `list_iterations` or `id` from `list_team_iterations`). Integer IDs fail immediately before any network call. |
| `includeWorkItemDetails` | boolean | No | When `true`, fetches hydrated work item records in batches of up to `200` IDs. Defaults to `false`. |
| `fields` | string[] | No | Optional work item field reference names to retrieve when `includeWorkItemDetails` is `true`. Defaults to all default fields. |

**Response**

Returns an `IterationWorkItemsResult` object. The `workItems` array appears only when `includeWorkItemDetails` is `true`:

```json
{
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211",
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "count": 2,
  "workItemIds": [101, 102],
  "workItemRelations": [
    {
      "rel": null,
      "source": null,
      "target": {
        "id": 101,
        "url": "https://dev.azure.com/myorg/_apis/wit/workItems/101"
      }
    }
  ],
  "workItems": [
    {
      "id": 101,
      "fields": {
        "System.Title": "Add sprint planning tools",
        "System.State": "Active"
      }
    }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `iterationId` is not a valid UUID, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission to read iteration work items (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or iteration UUID does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211",
  "includeWorkItemDetails": true,
  "fields": [
    "System.Title",
    "System.State",
    "System.AssignedTo"
  ]
}
```
