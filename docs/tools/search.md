# Search Toolset Reference

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The `search` Model Context Protocol (MCP) toolset exposes 4 read-only tools for searching code, commits, wiki pages, and work items. Each tool section lists annotations, compatibility, parameters, responses, error cases, and JSON examples.

## Overview

The `search` toolset queries the Azure DevOps Search REST API for source code, Git commits, wiki pages, and work items. All 4 tools are read-only and negotiate the supported Search API version automatically.

- **Azure DevOps Services**: Sends Search requests to `https://almsearch.dev.azure.com/{organization}`.
- **Azure DevOps Server**: Sends Search requests to the same collection URL configured in `AZURE_DEVOPS_ORG_URL`, such as `https://server:8080/tfs/DefaultCollection`. Set `AZURE_DEVOPS_ORG_URL` to the collection URL rather than a project URL because project URLs are ambiguous when custom virtual directories exist.

- [`search_code`](#search_code)
- [`search_commits`](#search_commits)
- [`search_wiki`](#search_wiki)
- [`search_work_items`](#search_work_items)

## Tools

### `search_code`

Search source code across repositories in an Azure DevOps project and optionally enrich matching results with full file content.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server (requires the Search service extension to be installed and indexed on Server)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `searchText` | string | Yes | Query text to search for in source code. Supports wildcards, exact phrases, and boolean operators. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `projectId` | string | Conditional | Project ID or name to scope the search. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `filters` | object | No | Optional filter object to narrow code search results. |
| `filters.Repository` | string[] | No | Filter results to specific repository names. |
| `filters.Path` | string[] | No | Filter results to specific folder or file paths. |
| `filters.Branch` | string[] | No | Filter results to specific branch names. |
| `filters.CodeElement` | string[] | No | Filter by code element types such as `function`, `class`, `method`, `property`, `variable`, or `comment`. |
| `top` | integer | No | Maximum number of results to return (`1` to `1000`, default `100`). Capped at `10` when `includeContent` is `true` (default). |
| `skip` | integer | No | Number of results to skip for pagination (`>= 0`, default `0`). |
| `includeSnippet` | boolean | No | Include matched code snippets in results. Defaults to `true`. |
| `includeContent` | boolean | No | Fetch full file content (up to 1 MiB per file) for matched files. Defaults to `true` (caps `top` at `10`). Set to `false` to skip file content enrichment and allow up to `1000` results. |

**Response**

Returns a `CodeSearchResponse` object containing:

- `count`: Total matching file count.
- `results`: Array of matches with `fileName`, `path`, `matches`, `collection`, `project`, `repository`, `versions`, and optional `content` when `includeContent` is `true`.
- `facets`: Aggregated facet counts by repository, branch, and path.

**Error Cases**

- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Validation error when `top` is outside `1` to `1000` or `skip` is negative.
- HTTP 404 or service error when Code Search is not installed or indexed on Azure DevOps Server.
- Authentication or permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "searchText": "function searchCode",
  "projectId": "MyProject",
  "filters": {
    "Repository": ["MyRepo"],
    "Path": ["/src"],
    "Branch": ["main"],
    "CodeElement": ["function", "class"]
  },
  "top": 10,
  "includeContent": false
}
```

### `search_commits`

Search Git commit messages across projects and repositories with optional project, repository, branch, author, and date filters.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services (organization-wide or project-scoped via `7.2-preview.1`) and Azure DevOps Server (project-scoped only when the Search extension is installed)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `searchText` | string | Yes | Text to search for in commit messages. Must not be empty. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `projectId` | string | Conditional | Project ID or name to scope the search. Optional on Azure DevOps Services (omitting searches across the organization). Required on Azure DevOps Server unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `filters` | object | No | Optional filter object to narrow commit search results. |
| `filters.projectName` | string[] | No | Filter results by project names. |
| `filters.repositoryName` | string[] | No | Filter results by repository names. |
| `filters.branchName` | string[] | No | Filter results by branch names without the `refs/heads/` prefix (for example, `main`). Leading `refs/heads/` prefixes are normalized automatically. |
| `filters.authorName` | string[] | No | Filter results by commit author display names. |
| `filters.commitStartDate` | string | No | Filter commits on or after this date (`YYYY-MM-DD` or ISO-8601 timestamp). |
| `filters.commitEndDate` | string | No | Filter commits on or before this date (`YYYY-MM-DD` or ISO-8601 timestamp). |
| `orderBy` | string | No | Sort commits by commit date: `ASC` (oldest first) or `DESC` (newest first). |
| `top` | integer | No | Maximum number of results to return (`1` to `1000`, default `25`). |
| `skip` | integer | No | Number of results to skip for pagination (`>= 0`, default `0`). |
| `includeFacets` | boolean | No | Include facet aggregations in the response. Defaults to `false`. |

**Response**

Returns a `CommitSearchResponse` object containing:

- `count`: Total matching commit count.
- `results`: Array of commit matches with `commitId`, `comment`, `author`, `committer`, `repository`, `project`, `push`, and `links`.
- `facets`: Optional aggregated facet counts when `includeFacets` is `true`.

**Error Cases**

- Validation error when `searchText` is blank, `commitStartDate` or `commitEndDate` is not a valid ISO-8601 date, or `commitStartDate` is later than `commitEndDate`.
- Validation error on Azure DevOps Server when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Validation error when `top` is outside `1` to `1000`, `skip` is negative, or `orderBy` is not `ASC` or `DESC`.
- Authentication or permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "searchText": "token refresh",
  "projectId": "MyProject",
  "filters": {
    "repositoryName": ["MyRepo"],
    "branchName": ["main"],
    "commitStartDate": "2026-01-01"
  },
  "orderBy": "DESC",
  "top": 25
}
```

### `search_wiki`

Search wiki page titles and markdown content across a project or organization.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services (organization-wide or project-scoped) and Azure DevOps Server (project-scoped only)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `searchText` | string | Yes | Query text to search for in wiki pages. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `projectId` | string | Conditional | Project ID or name to scope the search. Optional on Azure DevOps Services (omitting searches across the organization). Required on Azure DevOps Server unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `filters` | object | No | Optional filter object to narrow wiki search results. |
| `filters.Project` | string[] | No | Filter results to specific project names. |
| `top` | integer | No | Maximum number of results to return (`1` to `1000`, default `100`). |
| `skip` | integer | No | Number of results to skip for pagination (`>= 0`, default `0`). |
| `includeFacets` | boolean | No | Include facet aggregations in the response. Defaults to `true`. |

**Response**

Returns a `WikiSearchResponse` object containing `count`, `results` (each with `fileName`, `path`, `collection`, `project`, `wiki`, and `hits`), and optional `facets`.

**Error Cases**

- Validation error on Azure DevOps Server when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Validation error when `top` is outside `1` to `1000` or `skip` is negative.
- Authentication or permission error when credentials lack wiki read access (`vso.wiki`).

**Example**

```json
{
  "searchText": "deployment runbook",
  "projectId": "MyProject",
  "filters": {
    "Project": ["MyProject"]
  },
  "top": 25
}
```

### `search_work_items`

Search work items across one project or an entire organization with optional field filters and sorting.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services (organization-wide or project-scoped) and Azure DevOps Server (project-scoped only)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `searchText` | string | Yes | Query text to search for in work item titles, descriptions, and discussions. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `projectId` | string | Conditional | Project ID or name to scope the search. Optional on Azure DevOps Services (omitting searches across the organization). Required on Azure DevOps Server unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `filters` | object | No | Optional filter object to narrow work item search results. |
| `filters.System.TeamProject` | string[] | No | Filter results by project names. |
| `filters.System.WorkItemType` | string[] | No | Filter results by work item types such as `Bug`, `Task`, or `User Story`. |
| `filters.System.State` | string[] | No | Filter results by work item states such as `New`, `Active`, or `Closed`. |
| `filters.System.AssignedTo` | string[] | No | Filter results by assigned user display names or emails. |
| `filters.System.AreaPath` | string[] | No | Filter results by area paths. |
| `top` | integer | No | Maximum number of results to return (`1` to `1000`, default `100`). |
| `skip` | integer | No | Number of results to skip for pagination (`>= 0`, default `0`). |
| `includeFacets` | boolean | No | Include facet aggregations in the response. Defaults to `true`. |
| `orderBy` | array | No | Sort directives. Each object requires `field` (string) and `sortOrder` (`ASC` or `DESC`). |

**Response**

Returns a `WorkItemSearchResponse` object containing `count`, `results` (each with `project`, `fields`, `hits`, and `url`), and optional `facets`.

**Error Cases**

- Validation error on Azure DevOps Server when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Validation error when `top` is outside `1` to `1000`, `skip` is negative, or `orderBy` has an invalid `sortOrder`.
- Authentication or permission error when credentials lack work item read access (`vso.work`).

**Example**

```json
{
  "searchText": "timeout",
  "projectId": "MyProject",
  "filters": {
    "System.WorkItemType": ["Bug"],
    "System.State": ["Active"]
  },
  "orderBy": [
    {
      "field": "system.changeddate",
      "sortOrder": "DESC"
    }
  ],
  "top": 20
}
```
