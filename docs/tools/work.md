# Work and Sprint Tools

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The `work` Model Context Protocol (MCP) toolset (aliases: `sprints`, `iterations`) exposes thirteen tools: nine read-only and four write. Use them to inspect and manage iteration trees, team sprints, backlogs, work item order, and team capacity.

All tools in this toolset support both **Azure DevOps Services** and **Azure DevOps Server** (2019, 2020, and 2022).

The nine tools added for planning use closed-world annotations (`openWorldHint: false`) because they only talk to your Azure DevOps organization or collection. Each one declares an object-rooted `outputSchema` and returns the same payload in `structuredContent`. The four write tools are blocked by `--read-only`.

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

### `list_backlogs`

List the backlog levels configured for a team, such as Epics, Features, Stories, and Tasks. Use the returned `id` as `backlogId` in `get_backlog_work_items`.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |

**Response**

Returns levels ordered from the highest `rank` (portfolio levels) down to the task backlog. `type` is `portfolio`, `requirement`, or `task`.

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "count": 2,
  "backlogs": [
    {
      "id": "Microsoft.EpicCategory",
      "name": "Epics",
      "rank": 4,
      "type": "portfolio",
      "color": "ff7b00",
      "workItemTypes": ["Epic"],
      "defaultWorkItemType": "Epic",
      "isHidden": false
    },
    {
      "id": "Microsoft.RequirementCategory",
      "name": "Stories",
      "rank": 2,
      "type": "requirement",
      "color": "009ccc",
      "workItemTypes": ["User Story", "Bug"],
      "defaultWorkItemType": "User Story",
      "isHidden": false
    }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError`: Invalid parameters or missing project context (HTTP 400).
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission for this operation (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or target resource does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform"
}
```

### `get_backlog_work_items`

Get one page of ordered work item references for a team backlog level. Set `includeWorkItemDetails` to `true` to hydrate the returned page in one batch.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `backlogId` | string | Yes | Backlog level ID from `list_backlogs`, such as `Microsoft.RequirementCategory`. |
| `includeWorkItemDetails` | boolean | No | When `true`, fetches work item records for the returned page only. Defaults to `false`. |
| `fields` | string[] | No | Work item field reference names to retrieve when `includeWorkItemDetails` is `true`. |
| `top` | integer | No | Maximum work items in this page (`1` to `200`). Defaults to `50`. |
| `skip` | integer | No | Number of work items to skip in backlog order. Defaults to `0`. |

**Response**

Azure DevOps returns the whole backlog. The server removes duplicate IDs, keeps backlog order, and applies `top` and `skip`. When `hasMore` is `true`, pass `nextSkip` as the next `skip`. The `workItems` array appears only when `includeWorkItemDetails` is `true`.

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "backlogId": "Microsoft.RequirementCategory",
  "total": 120,
  "count": 2,
  "top": 2,
  "skip": 0,
  "hasMore": true,
  "nextSkip": 2,
  "workItemIds": [101, 102],
  "references": [
    { "id": 101, "parentId": 90, "url": "https://dev.azure.com/myorg/_apis/wit/workItems/101" },
    { "id": 102 }
  ],
  "workItems": [
    { "id": 101, "fields": { "System.Title": "Add sprint planning tools" } }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `backlogId` is empty, `top` is outside `1` to `200`, `skip` is negative, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission for this operation (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or target resource does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "backlogId": "Microsoft.RequirementCategory",
  "top": 25,
  "skip": 0,
  "includeWorkItemDetails": true,
  "fields": ["System.Title", "System.State"]
}
```

### `get_my_capacity`

Get the authenticated caller capacity for a team iteration. The server resolves the caller from `/_apis/connectionData`, so no identity lookup permission is needed.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `iterationId` | string | No | Iteration UUID from `list_team_iterations`. Defaults to the current iteration of the team. Integer IDs fail immediately before any network call. |

**Response**

`iterationSource` is `current` when the server picked the iteration. In that case `iteration` describes it. `totalCapacityPerDay` is the sum of activity hours, rounded to two decimals.

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211",
  "iterationSource": "current",
  "iteration": {
    "id": "b620f412-90ab-4f5e-812c-44a8e9102211",
    "name": "Sprint 1",
    "path": "MyProject\\Sprint 1",
    "startDate": "2026-11-02T00:00:00.000Z",
    "finishDate": "2026-11-13T00:00:00.000Z",
    "timeFrame": "current"
  },
  "userId": "55555555-5555-4555-8555-555555555555",
  "capacity": {
    "teamMemberId": "55555555-5555-4555-8555-555555555555",
    "displayName": "Ada Lovelace",
    "activities": [{ "name": "Development", "capacityPerDay": 6 }],
    "daysOff": [
      { "start": "2026-11-26T00:00:00.000Z", "end": "2026-11-27T00:00:00.000Z" }
    ],
    "totalCapacityPerDay": 6
  }
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `iterationId` is not a valid UUID, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission for this operation (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or target resource does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

If you omit `iterationId` and the team has no current iteration, the tool returns `AzureDevOpsResourceNotFoundError` and asks you to pass `iterationId` or call `assign_iteration`.

**Example**

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform"
}
```

### `get_team_capacity`

Get capacity for every team member in an iteration, total hours per activity, and the team days off total.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `iterationId` | string | Yes | Iteration UUID from `list_team_iterations`. Integer IDs fail immediately before any network call. |

**Response**

Members are ordered by display name. `capacityByActivity` adds the hours of all members for each activity name. Activities without a name share one entry without a `name`.

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211",
  "memberCount": 2,
  "totalCapacityPerDay": 11,
  "totalDaysOff": 2,
  "capacityByActivity": [
    { "name": "Design", "capacityPerDay": 5 },
    { "name": "Development", "capacityPerDay": 6 }
  ],
  "teamMembers": [
    {
      "teamMemberId": "55555555-5555-4555-8555-555555555555",
      "displayName": "Ada Lovelace",
      "uniqueName": "ada@contoso.com",
      "activities": [{ "name": "Development", "capacityPerDay": 6 }],
      "daysOff": [],
      "totalCapacityPerDay": 6
    }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `iterationId` is not a valid UUID, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission for this operation (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or target resource does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211"
}
```

### `get_iteration_capacities`

Get capacity totals across all teams in a project for one iteration.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `iterationId` | string | Yes | Iteration UUID from `list_iterations` or `list_team_iterations`. Integer IDs fail immediately before any network call. |

**Response**

Teams are ordered by `teamId`. Missing totals are computed from the team entries.

```json
{
  "projectId": "MyProject",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211",
  "teamCount": 2,
  "totalIterationCapacityPerDay": 20,
  "totalIterationDaysOff": 3,
  "teams": [
    { "teamId": "0a1b2c3d-0000-4000-8000-000000000001", "teamCapacityPerDay": 12, "teamTotalDaysOff": 1 },
    { "teamId": "0a1b2c3d-0000-4000-8000-000000000002", "teamCapacityPerDay": 8, "teamTotalDaysOff": 2 }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `iterationId` is not a valid UUID, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission for this operation (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or target resource does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211"
}
```

### `reorder_backlog_work_items`

Move work items within a team backlog. Pass `iterationId` to reorder the sprint backlog of that iteration instead.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `ids` | integer[] | Yes | Unique positive work item IDs to move (`1` to `200` entries). |
| `previousId` | integer | No | Work item that must come directly before the moved items. `0` means the start of the list. |
| `nextId` | integer | No | Work item that must come directly after the moved items. `0` means the end of the list. |
| `iterationPath` | string | No | Full iteration path for a sprint backlog reorder, such as `MyProject\Sprint 1`. |
| `iterationId` | string | No | Iteration UUID. When set, the sprint backlog is reordered through the iteration endpoint. Integer IDs fail immediately before any network call. |

Provide at least one of `previousId`, `nextId`, or `iterationPath`. An anchor must not also appear in `ids`. Repeating a call moves the items again, so the tool is not idempotent.

**Response**

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "scope": "backlog",
  "count": 2,
  "results": [
    { "id": 101, "order": 1000 },
    { "id": 102, "order": 2000 }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `ids` is empty, too long, or has duplicates.
- `AzureDevOpsValidationError`: No anchor or `iterationPath` is set, or an anchor is also in `ids`.
- `AzureDevOpsValidationError`: `iterationId` is not a UUID, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission for this operation (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or target resource does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "ids": [101, 102],
  "previousId": 90
}
```

### `update_team_capacity`

Replace activities and days off for one team member in a team iteration. The member defaults to the authenticated caller.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `iterationId` | string | Yes | Iteration UUID from `list_team_iterations`. Integer IDs fail immediately before any network call. |
| `teamMemberId` | string | No | Team member UUID, email, or display name. A UUID needs no lookup. Other values need **Identity (Read)**. Defaults to the caller. |
| `activities` | object[] | No | Replacement activity list. Each entry has an optional `name` and a `capacityPerDay` from `0` to `24`. At most `50` entries. |
| `daysOff` | object[] | No | Replacement list of `{ start, end }` ISO 8601 dates, with `start` on or before `end`. Pass `[]` to clear days off. At most `200` entries. |

Provide `activities`, `daysOff`, or both. A list you send replaces the stored list in full. A list you omit stays unchanged. Dates without a time are read as UTC midnight. Date-times need `Z` or an offset such as `+02:00`. Repeating the same call leaves the same result.

**Response**

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211",
  "teamMemberId": "55555555-5555-4555-8555-555555555555",
  "capacity": {
    "teamMemberId": "55555555-5555-4555-8555-555555555555",
    "displayName": "Ada Lovelace",
    "activities": [{ "name": "Development", "capacityPerDay": 5.5 }],
    "daysOff": [
      { "start": "2026-12-24T00:00:00.000Z", "end": "2026-12-25T00:00:00.000Z" }
    ],
    "totalCapacityPerDay": 5.5
  }
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `iterationId` is not a UUID, or neither list is set.
- `AzureDevOpsValidationError`: `capacityPerDay` is outside `0` to `24`, a date is invalid, or a range ends before it starts.
- `AzureDevOpsValidationError`: The identity is ambiguous, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission for this operation (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or target resource does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211",
  "activities": [{ "name": "Development", "capacityPerDay": 5.5 }],
  "daysOff": [{ "start": "2026-12-24", "end": "2026-12-25" }]
}
```

### `create_iteration`

Create a project iteration node. Use the returned `identifier` UUID with `assign_iteration`.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `name` | string | Yes | Iteration name with at most `255` characters. It must not be `.`, `..`, or a reserved device name such as `CON`. See the list of forbidden characters below. |
| `parentPath` | string | No | Parent iteration path beneath the project iteration root, such as `Release 1`. A path from `list_iterations` that starts with `\Project\Iteration` is also accepted. Defaults to the root. |
| `startDate` | string | No | ISO 8601 start date, such as `2026-12-14`. |
| `finishDate` | string | No | ISO 8601 finish date on or after `startDate`. |

The name must not contain `\`, `/`, `:`, `*`, `?`, `"`, `<`, `>`, `#`, `$`, `&`, `+`, a pipe character, or control characters. Azure DevOps rejects a name that already exists under the same parent, so a repeated call fails instead of creating a duplicate.

**Response**

```json
{
  "projectId": "MyProject",
  "iteration": {
    "id": 42,
    "identifier": "b620f412-90ab-4f5e-812c-44a8e9102211",
    "name": "Sprint 7",
    "path": "\\MyProject\\Iteration\\Release 1\\Sprint 7",
    "parentPath": "Release 1",
    "startDate": "2026-12-14T00:00:00.000Z",
    "finishDate": "2026-12-25T00:00:00.000Z"
  }
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `name` is empty or contains a forbidden character.
- `AzureDevOpsValidationError`: A date is invalid, or `startDate` is after `finishDate`.
- `AzureDevOpsValidationError`: The name already exists, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission for this operation (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or target resource does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "name": "Sprint 7",
  "parentPath": "Release 1",
  "startDate": "2026-12-14",
  "finishDate": "2026-12-25"
}
```

### `assign_iteration`

Assign an existing project iteration to a team so it appears in the team sprint list.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `teamId` | string | No | Team ID or name. Defaults to the project default team. |
| `organizationId` | string | No | Organization (Services) or collection (Server) override. Defaults to the configured organization or collection. |
| `iterationId` | string | Yes | UUID of an existing project iteration (`identifier` from `list_iterations` or `create_iteration`). Integer IDs fail immediately before any network call. |

**Response**

Assigning the same iteration again keeps the team settings unchanged.

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211",
  "iteration": {
    "id": "b620f412-90ab-4f5e-812c-44a8e9102211",
    "name": "Sprint 7",
    "path": "MyProject\\Sprint 7",
    "timeFrame": "future"
  }
}
```

**Error Cases**

- `AzureDevOpsValidationError`: `iterationId` is not a valid UUID, or Azure DevOps returns HTTP 400.
- `AzureDevOpsAuthenticationError`: Authentication failed (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission for this operation (HTTP 403).
- `AzureDevOpsResourceNotFoundError`: Project, team, or target resource does not exist (HTTP 404).
- `AzureDevOpsError`: Unexpected API or transport failure.

**Example**

```json
{
  "projectId": "MyProject",
  "teamId": "Core Platform",
  "iterationId": "b620f412-90ab-4f5e-812c-44a8e9102211"
}
```
