# Wikis Toolset Reference

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The `wikis` Model Context Protocol (MCP) toolset exposes 6 tools for listing, creating, reading, and updating project and code wikis. Each tool section lists annotations, compatibility, parameters, responses, error cases, and JSON examples.

## Overview

Use the `wikis` toolset to discover project and code wikis, list wiki pages, read markdown content, create wikis, and create or update wiki pages. Five tools support both Azure DevOps Services and Azure DevOps Server 2019 or newer. `list_wiki_pages` requires Azure DevOps Services or Azure DevOps Server 2020 or newer.

- [`get_wikis`](#get_wikis)
- [`get_wiki_page`](#get_wiki_page)
- [`create_wiki`](#create_wiki)
- [`update_wiki_page`](#update_wiki_page)
- [`list_wiki_pages`](#list_wiki_pages)
- [`create_wiki_page`](#create_wiki_page)

## Tools

### `get_wikis`

List all wikis in a project or organization.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT` when set, or queries at organization scope when omitted. |

**Response**

Returns a JSON array of `WikiV2` objects containing `id`, `name`, `type`, `projectId`, `repositoryId`, `mappedPath`, `url`, and `remoteUrl`.

```json
[
  {
    "id": "wiki1-id",
    "name": "MyWiki",
    "type": "projectWiki",
    "url": "https://dev.azure.com/MyOrganization/MyProject/_wiki/wikis/MyWiki",
    "remoteUrl": "https://dev.azure.com/MyOrganization/MyProject/_git/MyWiki"
  }
]
```

**Error Cases**

- Authentication error when credentials are missing, invalid, or expired.
- Permission error when the caller lacks wiki read access (`vso.wiki`).
- Resource not found error when `projectId` does not exist.

**Example**

```json
{
  "projectId": "MyProject"
}
```

### `get_wiki_page`

Get the markdown content of a specific wiki page as plain text.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `wikiId` | string | Yes | ID or name of the wiki that contains the page. |
| `pagePath` | string | Yes | Path of the page within the wiki, such as `/Home` or `/Folder/Page`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns the raw markdown text of the requested wiki page retrieved with `Accept: text/plain`. Structured output includes `wikiId`, `pagePath`, `content`, and an optional `version` extracted from the HTTP `ETag` response header when present.

```markdown
# Welcome to the Wiki

This is the home page of the wiki.
```

**Error Cases**

- `AzureDevOpsResourceNotFoundError` when the wiki or page path does not exist.
- `AzureDevOpsPermissionError` when the caller lacks wiki read permissions (`vso.wiki`).
- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.

**Example**

```json
{
  "projectId": "MyProject",
  "wikiId": "MyWiki",
  "pagePath": "/Home"
}
```

### `create_wiki`

Create a new project wiki or code wiki in an Azure DevOps project.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | Yes | Name of the new wiki. |
| `type` | string | No | Wiki type: `projectWiki` or `codeWiki`. Defaults to `projectWiki`. |
| `repositoryId` | string | Conditional | Git repository Globally Unique Identifier (GUID) to publish. Required when `type` is `codeWiki`. |
| `mappedPath` | string | No | Folder path inside the repository to publish as a code wiki. Defaults to `/`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns the created `WikiV2` object containing `id`, `name`, `type`, `projectId`, `repositoryId`, `mappedPath`, `url`, and `remoteUrl`.

**Error Cases**

- Validation error when `type` is `codeWiki` and `repositoryId` is omitted, or when `projectId` cannot be resolved.
- Conflict error when a project wiki already exists in the project or when the wiki name already exists.
- Permission error when the caller lacks wiki write permissions (`vso.wiki_write`).

**Example**

```json
{
  "projectId": "MyProject",
  "name": "Engineering-Wiki",
  "type": "projectWiki"
}
```

### `update_wiki_page`

Update the markdown content of a wiki page using ETag optimistic concurrency (`If-Match`), or create the page when `pagePath` does not exist.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `wikiId` | string | Yes | ID or name of the wiki. |
| `pagePath` | string | Yes | Path of the page to update or create, such as `/Home` or `/Docs/Guide`. |
| `content` | string | Yes | New markdown content for the wiki page. |
| `comment` | string | No | Optional commit comment for the update. |
| `eTag` | string | No | Optional ETag or version from a previous `get_wiki_page` or write response for optimistic concurrency. Skips the pre-flight metadata lookup when supplied. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns the wiki page object containing `path`, `content`, `version` (extracted from the HTTP `ETag` header), `message`, `gitItemPath`, and `url`. When updating an existing page, `message` is `Page updated successfully`. When `pagePath` does not exist yet, this tool creates the page and returns `Page created successfully`.

**Error Cases**

- `AzureDevOpsResourceNotFoundError` when the wiki does not exist. A missing `pagePath` creates the page instead of throwing.
- `AzureDevOpsValidationError` (HTTP `412`) when a caller-supplied `eTag` is stale or when the page changes between the metadata ETag read and the update request.
- Permission error when the caller lacks wiki write access (`vso.wiki_write`).

**Example**

```json
{
  "projectId": "MyProject",
  "wikiId": "MyWiki",
  "pagePath": "/Home",
  "content": "# Updated Home\n\nWelcome to the project wiki.",
  "comment": "Refresh landing page"
}
```

### `list_wiki_pages`

List pages in an Azure DevOps wiki with summary metadata and cursor pagination.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server 2020+ (REST API `6.0-preview.1` or newer). Azure DevOps Server 2019 Release to Manufacturing (RTM) (API `5.0`) does not support `wiki/pagesbatch` and returns `AzureDevOpsValidationError`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `wikiId` | string | Yes | ID or name of the wiki to list pages from. |
| `top` | integer | No | Maximum number of wiki pages to return per request (`1`-`100`). Defaults to `100`. |
| `continuationToken` | string | No | Continuation token returned from a previous `list_wiki_pages` response to fetch the next page. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns a JSON object containing `items`, `count`, `hasMore`, and an optional `continuationToken`. Each call issues one `POST /_apis/wiki/wikis/{wikiId}/pagesbatch` request and sorts the returned slice by `order` and `path`. Each entry in `items` contains `id`, `path`, `url`, and `order`. When `hasMore` is `true`, pass `continuationToken` to the next call. On the final page, `hasMore` is `false` and `continuationToken` is omitted.

```json
{
  "items": [
    {
      "id": 1,
      "path": "/Home",
      "url": "https://dev.azure.com/MyOrganization/MyProject/_wiki/wikis/MyWiki/1/Home",
      "order": 0
    },
    {
      "id": 2,
      "path": "/Documentation/Getting-Started",
      "url": "https://dev.azure.com/MyOrganization/MyProject/_wiki/wikis/MyWiki/2/Documentation/Getting-Started",
      "order": 1
    }
  ],
  "count": 2,
  "hasMore": true,
  "continuationToken": "next-page-token"
}
```

**Error Cases**

- `AzureDevOpsValidationError` on Azure DevOps Server 2019 RTM (API `5.0`) because `_apis/wiki/.../pagesbatch` is unavailable, or when `projectId` is omitted without `AZURE_DEVOPS_DEFAULT_PROJECT`.
- `AzureDevOpsResourceNotFoundError` when the specified wiki does not exist.
- `AzureDevOpsPermissionError` when the caller lacks wiki read access (`vso.wiki`).

**Example**

```json
{
  "projectId": "MyProject",
  "wikiId": "MyWiki",
  "top": 50
}
```

### `create_wiki_page`

Create a new page at the target path in a wiki. When a page already exists at that path, this tool updates the existing page.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `wikiId` | string | Yes | ID or name of the wiki. |
| `content` | string | Yes | Markdown content for the new or updated page. |
| `pagePath` | string | No | Path for the page inside the wiki, such as `/Runbooks/Deploy`. Defaults to `/`. |
| `comment` | string | No | Optional commit comment for the page change. |
| `eTag` | string | No | Optional ETag or version from a previous `get_wiki_page` or write response for optimistic concurrency when updating an existing page. Skips the pre-flight metadata lookup when supplied. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns the created or updated wiki page object containing `path`, `content`, `version` (extracted from the HTTP `ETag` header), `message` (`Page created successfully` or `Page updated successfully`), `gitItemPath`, and `url`.

**Error Cases**

- `AzureDevOpsResourceNotFoundError` when the wiki does not exist.
- `AzureDevOpsValidationError` (HTTP `412`) when a caller-supplied `eTag` does not match the current page version.
- Permission error when the caller lacks wiki write access (`vso.wiki_write`).
- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.

**Example**

```json
{
  "projectId": "MyProject",
  "wikiId": "MyWiki",
  "pagePath": "/Runbooks/Deploy",
  "content": "# Deployment Runbook\n\n1. Verify CI status.",
  "comment": "Add deployment runbook"
}
```
