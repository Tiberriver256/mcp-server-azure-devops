# Work Items Toolset Reference

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The `work-items` Model Context Protocol (MCP) toolset exposes 19 tools for managing work items, types, saved queries, links, pull request links, comments, revisions, and attachments. Each tool section lists annotations, compatibility, parameters, responses, error cases, and JSON examples.

## Overview

Use the `work-items` toolset to query, inspect, create, update, link, comment on, audit, and attach files to Azure DevOps work items, singly or in batches. Seventeen tools support Azure DevOps Services and Azure DevOps Server 2019 Release to Manufacturing (RTM) and later. The `get_work_item_comments` tool requires Azure DevOps Services, Azure DevOps Server 2019 Update 1, or Server 2020 and later. The `update_work_item_comment` tool requires Azure DevOps Services or Server 2020 and later.

The `list_work_items_for_artifact` and `link_work_item_to_pr` tools resolve repository names to project and repository Globally Unique Identifiers (GUIDs) through the Git API. Because of this, credentials need **Code (Read)** in addition to the Work Items scopes.

All 19 tools declare an MCP 2025-06-18 object-rooted `outputSchema` in `tools/list` and return `structuredContent` alongside backwards-compatible `content[0].text` JSON. For list tools (`list_work_items` and `get_work_item_revisions`), `structuredContent` wraps items in an object while `content[0].text` keeps the legacy array or revision JSON format.

When a project is known and `AZURE_DEVOPS_DYNAMIC_WORK_ITEM_SCHEMAS` is `true`, `tools/list` synthesizes process-aware `fields` schemas for work item tools. This applies to `get_work_item`, `list_work_items`, `get_work_items_batch`, `create_work_item`, `update_work_item`, and `update_work_items_batch`. The schema lists form-visible fields with titles, safe JSON types, and allowed-value examples. It excludes hidden or internal fields (`WEF_*`, `System.Watermark`, `Visible="false"`) and keeps `additionalProperties: true`. The server also pre-warms `get_work_item` form-layout caches and falls back to the static schema on timeout or error. When `notifications/roots/list_changed` changes the active project, the server invalidates its cache and sends `notifications/tools/list_changed`.

Under Streamable HTTP transport, the server blocks `create_work_item_attachment` and `get_work_item_attachment` through `HTTP_LOCKED_OUT_TOOLS` because both tools access the local filesystem. The server also marks `get_work_item_attachment` as a write tool (`readOnlyHint: false`), so `--read-only` excludes it because it writes downloaded files to local disk.

- [`list_work_items`](#list_work_items)
- [`list_my_work_items`](#list_my_work_items)
- [`get_work_item`](#get_work_item)
- [`get_work_item_type`](#get_work_item_type)
- [`create_work_item`](#create_work_item)
- [`update_work_item`](#update_work_item)
- [`manage_work_item_link`](#manage_work_item_link)
- [`get_work_item_comments`](#get_work_item_comments)
- [`add_work_item_comment`](#add_work_item_comment)
- [`get_work_item_revisions`](#get_work_item_revisions)
- [`create_work_item_attachment`](#create_work_item_attachment)
- [`get_work_item_attachment`](#get_work_item_attachment)
- [`delete_work_item_attachment`](#delete_work_item_attachment)
- [`get_work_items_batch`](#get_work_items_batch)
- [`list_work_items_for_artifact`](#list_work_items_for_artifact)
- [`get_saved_query`](#get_saved_query)
- [`update_work_items_batch`](#update_work_items_batch)
- [`update_work_item_comment`](#update_work_item_comment)
- [`link_work_item_to_pr`](#link_work_item_to_pr)

## Tools

### `list_work_items`

List work items in a project using a default query, a saved query ID, or custom Work Item Query Language (WIQL). Detail fetches chunk automatically into batches of 200 IDs to stay within Azure DevOps limits.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `teamId` | string | No | Team ID or name to scope the query. |
| `queryId` | string | No | Globally Unique Identifier (GUID) of a saved work item query. |
| `wiql` | string | No | Custom WIQL query string. |
| `top` | number | No | Maximum number of work items to return. Defaults to `200`. |
| `skip` | number | No | Number of work items to skip for pagination. |
| `fields` | string[] | No | Additional work item field reference names beyond the default fields (`System.Id`, `System.Title`, `System.State`, `System.AssignedTo`). |

**Response**

Returns a JSON array of `WorkItem` objects containing `id`, `rev`, `fields`, and `url`.

**Error Cases**

- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset, or when WIQL syntax is invalid.
- Resource not found error when `queryId` or `projectId` does not exist.
- Permission error when credentials lack work item read access (`vso.work`).

**Example**

```json
{
  "projectId": "MyProject",
  "wiql": "SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' ORDER BY [System.CreatedDate] DESC",
  "top": 10,
  "fields": ["Microsoft.VSTS.Scheduling.StoryPoints", "System.IterationPath"]
}
```

### `list_my_work_items`

List work items assigned to, created by, or recently accessed by the authenticated caller. The tool uses safe Work Item Query Language (WIQL) with `@Me` for `assigned` and `created` modes and calls `getRecentActivityData()` for `recent_activity` mode.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | No | Project ID or name to scope results. Uses `AZURE_DEVOPS_DEFAULT_PROJECT` when configured, or queries across projects when unset. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `mode` | string | No | Query mode: `assigned` (default), `created`, or `recent_activity`. |
| `states` | string[] | No | Work item states to include, such as `["Active", "New"]`. |
| `workItemTypes` | string[] | No | Work item types to include, such as `["Bug", "User Story"]`. |
| `excludeClosed` | boolean | No | Exclude `Closed`, `Done`, and `Removed` states when `states` is omitted. Defaults to `true` for `assigned` and `created` modes and `false` for `recent_activity`. |
| `activityTypes` | string[] | No | Activity types to include in `recent_activity` mode: `visited`, `edited`, `deleted`, or `restored`. |
| `top` | integer | No | Maximum number of work items to return (`1` to `200`). Defaults to `50`. |
| `skip` | integer | No | Number of work items to skip for pagination. Defaults to `0`. |

**Response**

Returns `{ mode, projectId?, count, totalCount?, hasMore, items }` in both `structuredContent` and JSON text. In `assigned` and `created` WIQL modes, `totalCount` is returned when the full result fits within the query window. It is omitted when `hasMore` is `true`. In `recent_activity` mode, `totalCount` is always returned. Items sort deterministically by `activityDate` or `changedDate` descending and tie-break by `id` ascending.

**Error Cases**

- `AzureDevOpsValidationError` when `top`, `skip`, or filter values contain invalid bounds or control characters.
- `AzureDevOpsValidationError` when `skip` is `20000` or greater in `assigned` or `created` mode (the Azure DevOps WIQL offset ceiling).
- `AzureDevOpsResourceNotFoundError` when the requested project does not exist.
- `AzureDevOpsAuthenticationError` or permission error when credentials lack work item read access (`vso.work`).

**Example**

```json
{
  "projectId": "MyProject",
  "mode": "assigned",
  "workItemTypes": ["Bug", "User Story"],
  "excludeClosed": true,
  "top": 25
}
```

### `get_work_item`

Get details for a single work item by numeric ID with form-aware field projection.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemId` | number | Yes | Numeric ID of the work item to retrieve. |
| `expand` | string | No | Response expansion level: `none`, `relations`, `fields`, `links`, or `all`. Defaults to `all` when omitted. |
| `fields` | string[] | No | Explicit list of field reference names to return, including hidden or internal fields. |
| `includeHiddenFields` | boolean | No | Include all hidden and internal fields (such as `WEF_*` and `System.Watermark`) instead of projecting to form-visible fields. Defaults to `false`. |

**Response**

Returns a `WorkItem` object with `id`, `rev`, `fields`, `relations` (when expanded), `url`, `hiddenFieldCount`, and `hiddenFieldNames`. By default, the server parses the work item type `xmlForm` (cached per session) to show visible form fields and core fields. Hidden fields are summarized in `hiddenFieldCount` and `hiddenFieldNames`. When `xmlForm` is unavailable, the server keeps all non-internal fields.

```json
{
  "id": 123,
  "rev": 4,
  "fields": {
    "System.Title": "Fix login timeout",
    "System.State": "Active",
    "System.AssignedTo": "user@example.com"
  },
  "url": "https://dev.azure.com/my-org/MyProject/_apis/wit/workItems/123",
  "hiddenFieldCount": 2,
  "hiddenFieldNames": ["WEF_12345_Kanban.Column", "System.Watermark"]
}
```

**Error Cases**

- Resource not found error when `workItemId` does not exist.
- Validation error when `expand` is not one of the allowed enum values.
- Permission error when credentials lack work item read access (`vso.work`).

**Example**

```json
{
  "workItemId": 123,
  "expand": "all",
  "includeHiddenFields": false
}
```

### `get_work_item_type`

Get form layout and field metadata for a work item type in a project.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server (requires `Work Items (Read)` only)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemType` | string | Yes | Name of the work item type, such as `Task`, `Bug`, or `User Story`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns structured work item type metadata containing `name`, `referenceName`, `description`, `visibleFields`, `requiredFields`, `hiddenFields`, and detailed `fields` entries (`referenceName`, `name`, `alwaysRequired`, `visibleOnForm`, `helpText`, `defaultValue`, and `allowedValues`).

```json
{
  "name": "User Story",
  "referenceName": "Microsoft.VSTS.WorkItemTypes.UserStory",
  "description": "Tracks user story work",
  "visibleFields": ["System.Title", "System.State", "System.Description"],
  "requiredFields": ["System.Title", "System.State"],
  "hiddenFields": ["System.Watermark"],
  "fields": [
    {
      "referenceName": "System.Title",
      "name": "Title",
      "alwaysRequired": true,
      "visibleOnForm": true
    }
  ]
}
```

**Error Cases**

- Validation error when `workItemType` is empty or when `projectId` cannot be resolved.
- Resource not found error when the project or work item type does not exist.
- Permission error when credentials lack work item read access (`vso.work`).

**Example**

```json
{
  "projectId": "MyProject",
  "workItemType": "User Story"
}
```

### `create_work_item`

Create a new work item in a project with optional parent link, tags, and custom fields.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server (`descriptionFormat: "markdown"` requires a server version that supports Markdown fields)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemType` | string | Yes | Work item type name such as `Task`, `Bug`, or `User Story`. |
| `title` | string | Yes | Title of the new work item. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `description` | string | No | Work item description. Uses HTML by default. Set `descriptionFormat` to `markdown` to store Markdown. Do not use CDATA tags. |
| `descriptionFormat` | string | No | Format for `description`: `html` (default) or `markdown`. Saving `System.Description` as Markdown is irreversible in Azure DevOps. |
| `assignedTo` | string | No | Email or display name of the assignee. |
| `areaPath` | string | No | Area path for the work item. |
| `iterationPath` | string | No | Iteration path for the work item. |
| `priority` | number | No | Priority value for the work item. |
| `parentId` | number | No | Parent work item ID to link via `System.LinkTypes.Hierarchy-Reverse`. |
| `tags` | string[] | No | List of tags to apply to the work item. |
| `additionalFields` | object | No | Additional Azure DevOps fields keyed by reference name, such as `{ "Microsoft.VSTS.Common.Severity": "1 - Critical" }`. Multi-line text fields use HTML format. |

**Response**

Returns the created `WorkItem` object with its assigned `id`, `rev`, `fields`, `relations`, and `url`.

**Error Cases**

- Validation error when required process template fields are missing, when the server cannot resolve `projectId`, or when the caller passes an invalid `workItemType`.
- Permission error when credentials lack work item write access (`vso.work_write`).

**Example**

```json
{
  "projectId": "MyProject",
  "workItemType": "User Story",
  "title": "Implement login functionality",
  "description": "Create a secure login system with email and password authentication.",
  "assignedTo": "developer@example.com",
  "priority": 1,
  "parentId": 42,
  "tags": ["security", "auth"],
  "additionalFields": {
    "Custom.Component": "Identity"
  }
}
```

### `update_work_item`

Update fields, workflow state, assignee, or tags on an existing work item.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server (`descriptionFormat: "markdown"` requires a server version that supports Markdown fields)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemId` | number | Yes | Numeric ID of the work item to update. |
| `title` | string | No | Updated title for the work item. |
| `description` | string | No | Updated description. Preserves the existing format when `descriptionFormat` is omitted or `html`. Set `descriptionFormat` to `markdown` to store or convert to Markdown. |
| `descriptionFormat` | string | No | Format for `description`: `html` or `markdown`. Converting `System.Description` to Markdown is irreversible. |
| `assignedTo` | string | No | Updated assignee email or display name. |
| `areaPath` | string | No | Updated area path. |
| `iterationPath` | string | No | Updated iteration path. |
| `priority` | number | No | Updated priority number. |
| `state` | string | No | Updated workflow state such as `Active`, `Resolved`, or `Closed`. |
| `tags` | string[] | No | Complete replacement list of tags. |
| `tagsToAdd` | string[] | No | Tags to append without removing existing tags. |
| `tagsToRemove` | string[] | No | Specific tags to remove from existing tags. |
| `additionalFields` | object | No | Additional field updates keyed by Azure DevOps field reference name. Multi-line text fields use HTML format. |

**Response**

Returns the updated `WorkItem` object.

**Error Cases**

- Resource not found error when `workItemId` does not exist.
- Validation error when a workflow state transition or field value violates process template rules.
- Permission error when credentials lack work item write access (`vso.work_write`).

**Example**

```json
{
  "workItemId": 123,
  "state": "Active",
  "tagsToAdd": ["in-review"]
}
```

### `manage_work_item_link`

Add, remove, or update a relationship link between two work items.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `sourceWorkItemId` | number | Yes | Numeric ID of the source work item. |
| `targetWorkItemId` | number | Yes | Numeric ID of the target work item. |
| `operation` | string | Yes | Link action: `add`, `remove`, or `update`. |
| `relationType` | string | Yes | Relation type reference name, such as `System.LinkTypes.Hierarchy-Forward` or `System.LinkTypes.Related`. |
| `newRelationType` | string | Conditional | Replacement relation type reference name. Required when `operation` is `update`. |
| `comment` | string | No | Optional comment saved on the link relation. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns the updated source `WorkItem` object with its current relations.

**Error Cases**

- Validation error when `operation` is `update` without `newRelationType`, or when the link already exists or does not exist for `remove`.
- Resource not found error when either work item ID does not exist.
- Permission error when credentials lack work item write access (`vso.work_write`).

**Example**

```json
{
  "sourceWorkItemId": 100,
  "targetWorkItemId": 101,
  "operation": "add",
  "relationType": "System.LinkTypes.Hierarchy-Forward",
  "comment": "Child task"
}
```

### `get_work_item_comments`

Get paginated comments and discussion history for a specific work item.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2019 Update 1 or later. This tool requires Comments Create, Read, Update, and Delete (CRUD) API `5.1+`, which Server 2019 RTM (`5.0`) does not support.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemId` | number | Yes | Numeric ID of the work item. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT` or is resolved from the work item. |
| `top` | number | No | Maximum number of comments to return per page. |
| `continuationToken` | string | No | Continuation token returned by a previous page response. |
| `includeDeleted` | boolean | No | Include deleted comments in the response. |
| `expand` | string | No | Comment detail expansion: `none`, `reactions`, `renderedText`, or `all`. Defaults to `all`. |
| `order` | string | No | Sort order by creation time: `asc` or `desc`. Defaults to `asc`. |

**Response**

Returns `{ totalCount, count, comments, continuationToken? }`.

**Error Cases**

- Resource not found error when `workItemId` does not exist.
- Permission error when credentials lack work item read access (`vso.work`).

**Example**

```json
{
  "workItemId": 123,
  "top": 20,
  "expand": "all",
  "order": "desc"
}
```

### `add_work_item_comment`

Post a comment to a specific work item with automatic API negotiation across cloud and on-premises servers.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server. Supports `?format=markdown|html` on Azure DevOps Services and servers reporting Comments resource version `>= 4` (`7.1-preview.4`+). Omits `format` on Server 2019 Update 1, 2020, and 2022 where only HTML comments are supported. Falls back to patching `/fields/System.History` on Azure DevOps Server 2019 Release to Manufacturing (RTM) (API 5.0) where the Comments API is absent.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemId` | integer | Yes | Positive integer ID of the work item to comment on. |
| `text` | string | Yes | Comment text to post. Must contain non-whitespace characters. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`, or resolves automatically from the work item's `System.TeamProject` field when omitted. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `format` | string | No | Comment format: `markdown` or `html`. Sent only when supported by the target server and omitted automatically on older servers. |

**Response**

Returns the created Azure DevOps `Comment` object (`id`, `workItemId`, `version`, `text`, `createdBy`, `createdDate`, `url`). When the Server 2019 RTM fallback path runs, returns `{ workItemId, text, version, url, fallback: true, fallbackMethod: "System.History" }`.

```json
{
  "id": 4567,
  "workItemId": 123,
  "version": 1,
  "text": "Verified fix in staging environment.",
  "url": "https://dev.azure.com/my-org/MyProject/_apis/wit/workItems/123/comments/4567"
}
```

**Error Cases**

- Validation error when `workItemId` is not a positive integer or `text` is empty or whitespace-only.
- Resource not found error when `workItemId` does not exist.
- Permission error when credentials lack work item write access (`vso.work_write`).

**Example**

```json
{
  "workItemId": 123,
  "text": "Verified the patch against staging build 20260412.1.",
  "format": "markdown"
}
```

### `get_work_item_revisions`

Retrieve paginated revision history for a work item, or fetch a single specific revision by `revisionNumber`.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemId` | integer | Yes | Positive integer ID of the work item. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `revisionNumber` | integer | No | Positive integer revision number to fetch. When set, returns only that single revision and ignores `top` and `skip`. |
| `top` | integer | No | Maximum number of revisions to return (`1` to `200`, default `50`). Ignored when `revisionNumber` is provided. |
| `skip` | integer | No | Non-negative number of revisions to skip for pagination. Ignored when `revisionNumber` is provided. |
| `expand` | string | No | Expansion level for revision payloads: `none`, `relations`, `fields`, `links`, or `all`. Defaults to `none`. |

**Response**

Returns a single `WorkItem` revision object when `revisionNumber` is specified, or an array of `WorkItem` revision objects when listing revisions.

```json
[
  {
    "id": 123,
    "rev": 1,
    "fields": {
      "System.Title": "Fix login timeout",
      "System.State": "New",
      "System.ChangedDate": "2026-04-01T10:00:00Z"
    }
  }
]
```

**Error Cases**

- Validation error when `workItemId` or `revisionNumber` is not a positive integer, when `top` is outside `1` to `200`, or when `skip` is negative.
- Resource not found error when `workItemId` or the requested `revisionNumber` does not exist.
- Permission error when credentials lack work item read access (`vso.work`).

**Example**

```json
{
  "workItemId": 123,
  "top": 10,
  "expand": "relations"
}
```

### `create_work_item_attachment`

Read a local file from disk, upload it to Azure DevOps, and link it to a work item via an `AttachedFile` relation.

> [!WARNING]
> **Streamable HTTP lockout**: This tool belongs to `HTTP_LOCKED_OUT_TOOLS`. The server disables it automatically under Streamable HTTP because it reads paths from the local filesystem. Use stdio transport for local attachment uploads.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`). Excluded by `--read-only` and locked out under Streamable HTTP (`HTTP_LOCKED_OUT_TOOLS`).
- **Compatibility**: Azure DevOps Services and Azure DevOps Server (stdio transport only)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemId` | number | Yes | Numeric ID of the work item to attach the file to. |
| `filePath` | string | Yes | Absolute path to the local file to upload. |
| `fileName` | string | No | Name stored for the attachment. Defaults to the basename of `filePath`. |
| `comment` | string | No | Optional comment stored on the attachment relation. |

**Response**

Returns the updated `WorkItem` object including its `relations` array with the new `AttachedFile` entry.

**Error Cases**

- Tool unavailable error when running under Streamable HTTP (`HTTP_LOCKED_OUT_TOOLS`) or `--read-only`.
- Filesystem error when `filePath` does not exist or cannot be read.
- Resource not found or permission error when `workItemId` does not exist or credentials lack `vso.work_write`.

**Example**

```json
{
  "workItemId": 123,
  "filePath": "/path/to/diagnostics.log",
  "fileName": "diagnostics.log",
  "comment": "Captured failure logs"
}
```

### `get_work_item_attachment`

Download an attachment from Azure DevOps by GUID using backpressure-aware streaming and save it to a local file path. Creates parent directories as needed and cleans up partial files on failure.

> [!WARNING]
> **Streamable HTTP lockout and `--read-only` exclusion**: This tool belongs to `HTTP_LOCKED_OUT_TOOLS`. The server disables it automatically under Streamable HTTP because it writes files to the local filesystem. It is also a write tool (`readOnlyHint: false`), so `--read-only` excludes it because writing bytes to disk mutates host state.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: true`). Excluded by `--read-only` and locked out under Streamable HTTP (`HTTP_LOCKED_OUT_TOOLS`).
- **Compatibility**: Azure DevOps Services and Azure DevOps Server (stdio transport only)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `attachmentId` | string | Yes | Attachment GUID extracted from the work item's `AttachedFile` relation URL. |
| `outputPath` | string | Yes | Absolute local filesystem path where the downloaded file is saved. |

**Response**

Returns `{ filePath, fileName, size }` describing the saved file and byte count.

**Error Cases**

- Tool unavailable error when running under Streamable HTTP (`HTTP_LOCKED_OUT_TOOLS`) or `--read-only`.
- Filesystem error when `outputPath` is not writable.
- Resource not found or permission error when `attachmentId` does not exist or credentials lack `vso.work`.

**Example**

```json
{
  "attachmentId": "11111111-2222-3333-4444-555555555555",
  "outputPath": "/path/to/downloads/diagnostics.log"
}
```

### `delete_work_item_attachment`

Remove an `AttachedFile` relation from a work item to unlink the attachment.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemId` | number | Yes | Numeric ID of the work item. |
| `attachmentId` | string | Yes | Attachment GUID to unlink from the work item's relations. |

**Response**

Returns the updated `WorkItem` object with the relation removed.

**Error Cases**

- Resource not found error when `workItemId` or the matching `attachmentId` relation does not exist.
- Permission error when credentials lack work item write access (`vso.work_write`).

**Example**

```json
{
  "workItemId": 123,
  "attachmentId": "11111111-2222-3333-4444-555555555555"
}
```


### `get_work_items_batch`

Get up to 200 work items by ID in one request. The result keeps the requested order and lists IDs that Azure DevOps did not return in `missingIds`. The tool removes duplicate IDs and keeps the first occurrence.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `ids` | number[] | Yes | Positive integer work item IDs to fetch (`1` to `200`). Duplicates are removed and results keep the requested order. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `fields` | string[] | No | Field reference names to return, such as `System.Title`. Cannot be combined with `expand` unless `expand` is `none`. |
| `asOf` | string | No | ISO 8601 date or date-time to read work item state at a point in time. The tool reads values without a UTC offset as UTC. |
| `expand` | string | No | Level of detail: `none`, `relations`, `fields`, `links`, or `all`. Cannot be combined with `fields`. |
| `errorPolicy` | string | No | Handling of missing or inaccessible work items: `omit` (default) skips them and lists them in `missingIds`, or `fail` rejects the whole request. |

**Response**

Returns `{ items, count, requestedCount, missingIds }` in `structuredContent` and in the JSON text. The `content[0].text` value contains only the `items` array. `requestedCount` is the number of distinct IDs that the tool requested.

**Error Cases**

- Validation error when `ids` has a non-positive value or more than `200` distinct IDs.
- Validation error when `asOf` is not a valid ISO 8601 value.
- Validation error when `fields` is combined with an `expand` value other than `none`.
- Resource not found error when `errorPolicy` is `fail` and at least one work item does not exist.
- Permission error when credentials lack work item read access (`vso.work`).

**Example**

```json
{
  "ids": [101, 102, 103],
  "fields": ["System.Title", "System.State"],
  "errorPolicy": "omit"
}
```

### `list_work_items_for_artifact`

Find work items that link to Git artifacts (pull requests, commits, or branches) or to raw `vstfs:///` artifact Uniform Resource Identifiers (URIs). The tool can also return work item details.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server. For `gitArtifacts`, the tool calls `getRepository` to resolve project and repository GUIDs, so credentials need **Code (Read)** in addition to **Work Items (Read)**. Requests that use only `artifactUris` do not call the Git API.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `artifactUris` | string[] | Conditional | Raw artifact URIs, such as `vstfs:///Git/PullRequestId/{projectGuid}%2F{repoGuid}%2F{pullRequestId}`. Provide `artifactUris`, `gitArtifacts`, or both. |
| `gitArtifacts` | object[] | Conditional | Structured Git artifacts. Each entry has a `kind` of `pullRequest` (with `repositoryId` and `pullRequestId`), `commit` (with `repositoryId` and a full `commitId` hash), or `branch` (with `repositoryId` and `branchName`). The tool resolves GUIDs and builds canonical `vstfs:///` URIs. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `includeWorkItemDetails` | boolean | No | Return work item details in `items` in addition to IDs. Defaults to `false`. |
| `fields` | string[] | No | Field reference names to return when `includeWorkItemDetails` is `true`. Defaults to `System.Id`, `System.Title`, `System.State`, and `System.AssignedTo`. |

**Response**

Returns `{ artifacts, workItemIds, count, items? }`. Each entry in `artifacts` has `{ artifactUri, workItemIds, count }`. `workItemIds` is the combined list of distinct work item IDs. The tool adds `items` only when `includeWorkItemDetails` is `true`.

**Error Cases**

- Validation error when the request has no `artifactUris` and no `gitArtifacts`, or has more than `100` distinct artifact URIs.
- Validation error for a non-`vstfs:///` URI, an invalid commit hash, an empty branch name, or an empty `repositoryId`.
- Resource not found error when a repository in `gitArtifacts` does not exist.
- Permission error when credentials lack **Work Items (Read)** (`vso.work`) or **Code (Read)** (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "gitArtifacts": [{ "kind": "pullRequest", "repositoryId": "MyRepo", "pullRequestId": 42 }],
  "includeWorkItemDetails": true,
  "fields": ["System.Title", "System.State"]
}
```

### `get_saved_query`

Get a saved work item query or query folder by ID or path. The tool lists the root query folders when you omit `query`. It can also run the saved query and return the matching work items.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server. The tool needs a project, which comes from `projectId` or `AZURE_DEVOPS_DEFAULT_PROJECT`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `query` | string | No | Saved query ID (GUID) or path, such as `Shared Queries/Active Bugs`. Omit this value to list the root query folders. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `expand` | string | No | Detail level: `none`, `wiql`, `clauses`, `all`, or `minimal`. Defaults to `wiql`. |
| `depth` | integer | No | Levels of child queries to include (`0` to `2`). Defaults to `1`. |
| `execute` | boolean | No | Run the saved query and return matching work items. Requires `query`. Defaults to `false`. |
| `top` | integer | No | Maximum number of work items to return when `execute` is `true` (`1` to `200`). Defaults to `50`. |

**Response**

Returns `{ mode, count, query?, queries?, execution? }`. `mode` is `query` when `query` is set, or `root-folders` when it is omitted. `query` holds the query or folder (`id`, `name`, `path`, `isFolder`, `wiql`, `columns`, `children`, and related fields). `queries` holds the root folders. `execution` is `{ source, top, count, items }` and appears only when `execute` is `true`. `source` is `wiql` or `queryId`.

**Error Cases**

- Validation error when `execute` is `true` without `query`, or when `query` points to a folder and `execute` is `true`.
- Validation error when `depth` or `top` is out of range.
- Resource not found error when the saved query, folder, or project does not exist.
- Permission error when credentials lack work item read access (`vso.work`).

**Example**

```json
{
  "projectId": "MyProject",
  "query": "Shared Queries/Active Bugs",
  "execute": true,
  "top": 25
}
```

### `update_work_items_batch`

Update up to 50 work items in one call. The tool uses bounded concurrency and returns a success, failure, or skipped result for each item. Each item supports the same fields and tag operations as `update_work_item`.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `items` | object[] | Yes | Updates to apply (`1` to `50`). Each entry needs a unique `workItemId` and at least one field to change. Each entry accepts `title`, `description`, `descriptionFormat` (`html` or `markdown`), `assignedTo`, `areaPath`, `iterationPath`, `priority`, `state`, `tags`, `tagsToAdd`, `tagsToRemove`, and `additionalFields` with the same meaning as in `update_work_item`. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `continueOnError` | boolean | No | Keep updating the remaining items after a failure. Defaults to `true`. When `false`, the tool skips items that have not started after the first failure. |
| `concurrency` | integer | No | Maximum number of parallel updates (`1` to `5`). Defaults to `5`. |

**Response**

Returns `{ total, succeededCount, failedCount, skippedCount, results }`. Each entry in `results` has `workItemId` and `status` (`succeeded`, `failed`, or `skipped`). A succeeded entry includes the updated `workItem`. A failed entry includes `error`. A skipped entry includes `reason`. A failure on one item does not fail the tool call.

**Error Cases**

- Validation error when `items` is empty or has more than `50` entries.
- Validation error when two entries use the same `workItemId`, or when an entry has no field to update.
- Validation error when `concurrency` is outside `1` to `5`.
- Per-item `failed` results when a work item does not exist or credentials lack work item write access (`vso.work_write`).

**Example**

```json
{
  "items": [
    { "workItemId": 101, "state": "Resolved" },
    { "workItemId": 102, "tagsToAdd": ["triaged"], "priority": 2 }
  ],
  "continueOnError": true,
  "concurrency": 3
}
```

### `update_work_item_comment`

Edit the text of an existing work item comment. The new text replaces the old text.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020 or later. The tool probes the `wit/comments` resource and needs api-version `6.0-preview.3` or later for comment edits. Azure DevOps Server 2019 RTM exposes only read-only comments, so the tool returns a validation error there. `format: "markdown"` needs api-version `7.1-preview.4` or later (Azure DevOps Services). Server 2020 and 2022 accept HTML only and return a validation error for `markdown`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemId` | integer | Yes | Positive integer ID of the work item that owns the comment. |
| `commentId` | integer | Yes | Positive integer ID of the comment to edit. |
| `text` | string | Yes | New comment text. Must contain non-whitespace characters. The tool trims the text. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`, or resolves from the work item when omitted. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `format` | string | No | Comment text format: `markdown` or `html`. Omit this value to keep the server default. |

**Response**

Returns the updated Azure DevOps `Comment` object (`id`, `workItemId`, `version`, `text`, `createdBy`, `createdDate`, `modifiedBy`, `modifiedDate`, `url`).

**Error Cases**

- Validation error when `workItemId` or `commentId` is not a positive integer, or when `text` is empty or whitespace-only.
- Validation error when the server is Azure DevOps Server 2019 or earlier.
- Validation error when `format` is `markdown` on a server that supports HTML only.
- Resource not found error when the work item or the comment does not exist.
- Permission error when credentials lack work item write access (`vso.work_write`).

**Example**

```json
{
  "workItemId": 123,
  "commentId": 4567,
  "text": "Verified the patch against staging build 20260412.2.",
  "format": "markdown"
}
```

### `link_work_item_to_pr`

Add or remove a link between a work item and a pull request. The tool reports an already-linked or not-linked state without an error, so you can repeat the same call safely.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server. When you pass only `repositoryId`, the tool calls `getRepository` to resolve GUIDs. Credentials then need **Code (Read)** and **Work Items (Read & Write)**. Pass both `projectGuid` and `repositoryGuid` to skip the lookup.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `workItemId` | integer | Yes | Positive integer ID of the work item to link or unlink. |
| `pullRequestId` | integer | Yes | Positive integer ID of the pull request. |
| `repositoryId` | string | Conditional | Repository ID (GUID) or name of the pull request repository. Required unless `projectGuid` and `repositoryGuid` are both provided. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `projectGuid` | string | No | Pre-resolved project GUID. Provide it together with `repositoryGuid` to skip the repository lookup. |
| `repositoryGuid` | string | No | Pre-resolved repository GUID. Provide it together with `projectGuid` to skip the repository lookup. |
| `action` | string | No | `add` (default) links the pull request. `remove` unlinks it. |

**Response**

Returns `{ workItemId, action, artifactUri, changed, outcome, workItem? }`. `outcome` is `linked`, `already-linked`, `unlinked`, or `not-linked`. `changed` is `false` when the link state already matched the request. `artifactUri` is the canonical `vstfs:///Git/PullRequestId/...` URI.

**Error Cases**

- Validation error when `repositoryId` is missing and the request lacks both `projectGuid` and `repositoryGuid`.
- Validation error when only one of the two GUIDs is present, or when a GUID is malformed.
- Resource not found error when the work item or repository does not exist.
- Permission error when credentials lack **Work Items (Read & Write)** (`vso.work_write`) or **Code (Read)** (`vso.code`).

**Example**

```json
{
  "workItemId": 123,
  "pullRequestId": 42,
  "repositoryId": "MyRepo",
  "projectId": "MyProject",
  "action": "add"
}
```
