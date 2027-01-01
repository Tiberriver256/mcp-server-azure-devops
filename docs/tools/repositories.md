# Repositories Toolset Reference

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The `repositories` Model Context Protocol (MCP) toolset exposes 11 tools for reading Git files, trees, branches, commits, and pushing commits. Each tool section lists annotations, compatibility, parameters, responses, error cases, and JSON examples.

## Overview

Use the `repositories` toolset to inspect Git repositories, browse directory trees, read file content, list branches and commits, create branches, and commit file changes. All 11 tools work on Azure DevOps Services and Azure DevOps Server.

File content is also available through MCP resource URIs documented in [Resources Reference](./resources.md).

- [`get_repository`](#get_repository)
- [`get_repository_details`](#get_repository_details)
- [`list_repositories`](#list_repositories)
- [`get_file_content`](#get_file_content)
- [`get_all_repositories_tree`](#get_all_repositories_tree)
- [`get_repository_tree`](#get_repository_tree)
- [`create_branch`](#create_branch)
- [`create_commit`](#create_commit)
- [`list_commits`](#list_commits)
- [`list_branches`](#list_branches)
- [`list_my_branches`](#list_my_branches)

## Tools

### `get_repository`

Get core metadata for a single Git repository by ID or name. Use `get_repository_details` when you also need branch statistics or Git refs.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns a `GitRepository` object containing `id`, `name`, `url`, `project`, `defaultBranch`, `size`, `remoteUrl`, `sshUrl`, and `webUrl`.

**Error Cases**

- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Resource not found error when the project or repository does not exist.
- Authentication or permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo"
}
```

### `get_repository_details`

Get detailed metadata for a Git repository with optional branch statistics and repository refs.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `includeStatistics` | boolean | No | Include branch ahead and behind statistics. Defaults to `false`. |
| `includeRefs` | boolean | No | Include repository Git refs. Defaults to `false`. |
| `refFilter` | string | No | Prefix filter for refs, such as `heads/` or `tags/`. |
| `branchName` | string | No | Plain branch name without `refs/heads/` (such as `main`) for statistics when `includeStatistics` is `true`. |

**Response**

Returns a `RepositoryDetails` object containing `repository` (`GitRepository`), optional `statistics` (`{ branches: GitBranchStats[] }`), and optional `refs` (`{ value: GitRef[], count: number }`).

**Error Cases**

- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Resource not found error when the project, repository, or requested branch does not exist.
- Authentication or permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "includeStatistics": true,
  "includeRefs": true,
  "refFilter": "heads/",
  "branchName": "main"
}
```

### `list_repositories`

List all Git repositories in a project.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Optional when `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `includeLinks` | boolean | No | Include hypermedia reference links in each returned repository object. |

**Response**

Returns a JSON array of `GitRepository` objects containing `id`, `name`, `url`, `project`, `defaultBranch`, `size`, `remoteUrl`, `sshUrl`, and `webUrl`.

```json
[
  {
    "id": "repo-guid-1",
    "name": "FirstRepository",
    "defaultBranch": "refs/heads/main",
    "size": 25478,
    "remoteUrl": "https://dev.azure.com/my-org/MyProject/_git/FirstRepository",
    "webUrl": "https://dev.azure.com/my-org/MyProject/_git/FirstRepository"
  }
]
```

**Error Cases**

- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Resource not found error when the project does not exist.
- Authentication or permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "includeLinks": true
}
```

### `get_file_content`

Get the content of a file or directory listing from a Git repository. Targets the default branch unless you specify a branch, tag, or commit.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `projectId` | string | Conditional | Project ID or name. Optional when `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `path` | string | No | Path to the file or folder inside the repository. Defaults to `/`. |
| `version` | string | Conditional | Branch name, tag name, or commit SHA to read from. Provide `versionType` with this parameter. If you omit either parameter, the server ignores it and reads the default branch. |
| `versionType` | string | Conditional | Version selector type: `branch`, `commit`, or `tag`. Provide `version` with this parameter. If you omit either parameter, the server ignores it and reads the default branch. |

**Response**

Returns a `FileContentResponse` object containing:

- `content`: Text content of the file, or a JSON string of directory entries when `isDirectory` is `true`.
- `isDirectory`: Boolean that indicates whether `path` resolved to a folder.

```json
{
  "content": "export const version = '1.0.0';\n",
  "isDirectory": false
}
```

**Error Cases**

- Validation error when `projectId` is omitted and `AZURE_DEVOPS_DEFAULT_PROJECT` is unset.
- Resource not found error when the repository, path, or version does not exist.
- Authentication or permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "path": "/src/index.ts",
  "versionType": "branch",
  "version": "main"
}
```

### `get_all_repositories_tree`

Display a formatted ASCII tree of files and folders across multiple repositories in a project using each repository's default branch.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `repositoryPattern` | string | No | Glob pattern to filter repositories by name. Supports `*`, `?`, `{a,b}`, and `!` negation. |
| `depth` | integer | No | Maximum traversal depth per repository. Use `0` for unlimited depth or `1` to `10` for bounded depth. Defaults to `0`. |
| `pattern` | string | No | Glob pattern to filter files by name. Directories remain visible. |

**Response**

Returns formatted ASCII text showing each matched repository tree followed by directory and file counts.

```text
Repo-API-1/
  |-- src/
  |   |-- config.yaml
  `-- deploy.yaml
1 directories, 2 files
```

**Error Cases**

- Validation error when `depth` is outside `0` to `10` or `projectId` cannot be resolved.
- Resource not found error when the project does not exist.
- Empty repositories or repositories without a default branch appear inline with an empty status notice.

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryPattern": "API*",
  "depth": 2,
  "pattern": "*.yaml"
}
```

### `get_repository_tree`

List files and folders from any starting path in a single repository with configurable depth.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `path` | string | No | Starting directory path inside the repository. Defaults to `/`. |
| `depth` | integer | No | Maximum traversal depth (`0` for unlimited, `1` to `10` for bounded depth). Defaults to `0`. |

**Response**

Returns `{ name, tree, stats }`, where `tree` contains `{ name, path, isFolder, level }` entries and `stats` contains directory and file counts.

**Error Cases**

- Validation error when `depth` is invalid or `projectId` cannot be resolved.
- Resource not found error when the repository or starting path does not exist.
- Permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "path": "/src",
  "depth": 3
}
```

### `create_branch`

Create a new Git branch from the latest commit of an existing branch.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `sourceBranch` | string | Yes | Existing branch name without the `refs/heads/` prefix, such as `main`. |
| `newBranch` | string | Yes | Name of the new branch without the `refs/heads/` prefix, such as `feature/my-change`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns confirmation text (`Branch created successfully`).

**Error Cases**

- Resource not found error when `sourceBranch` or the repository does not exist.
- Conflict error when `newBranch` already exists.
- Permission error when credentials lack code write access (`vso.code_write`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "sourceBranch": "main",
  "newBranch": "feature/my-change"
}
```

### `create_commit`

Commit one or more file additions, modifications, or deletions to an existing branch. Pass plain branch names without `refs/heads/`.

Azure DevOps accepts one change entry per file path in each commit request, so combine all edits for one file into a single change object. Renames are not supported.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `branchName` | string | Yes | Target branch name without `refs/heads/`, such as `main`. |
| `commitMessage` | string | Yes | Commit message text. |
| `changes` | object[] | Yes | Non-empty array of file change objects. Each entry uses either literal search and replace (`path`, `search`, `replace`) or a unified git diff (`patch` with numbered `@@ -old,len +new,len @@` hunks and `/dev/null` headers for adds or deletes). |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns confirmation text (`Commit created successfully`).

**Error Cases**

- Validation error when a `search` string is missing on the branch head or a unified diff hunk fails. Also returned when duplicate paths appear in `changes`.
- Policy or permission error when branch policies block direct pushes or credentials lack `vso.code_write`.
- Resource not found error when the repository or branch does not exist.

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "branchName": "feature/my-change",
  "commitMessage": "fix: update default timeout",
  "changes": [
    {
      "path": "src/index.ts",
      "search": "const timeout = 5000;",
      "replace": "const timeout = 10000;"
    },
    {
      "path": "src/new.ts",
      "patch": "diff --git a/src/new.ts b/src/new.ts\n--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1,1 @@\n+export const enabled = true;\n"
    }
  ]
}
```

### `list_commits`

List recent commits on a branch with optional changed file paths and unified diffs.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `branchName` | string | Yes | Plain branch name without `refs/heads/`, such as `main`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `top` | integer | No | Maximum number of commits to return (`1` to `100`, default `10`). |
| `skip` | integer | No | Number of commits to skip from the newest commit (`>= 0`). |
| `includeDiffs` | boolean | No | Fetch per-file unified diffs for each commit (default `true`). Set to `false` to return commit metadata only without downloading file changes or blobs. |

**Response**

Returns `{ commits }`, where `commits` is an array of commit objects containing `commitId`, `comment`, `author`, `committer`, `url`, and `parents`. When `includeDiffs` is `true` (default), each commit also includes a `files` array of `{ path, patch }` entries. Binary files and blobs larger than 2 MiB skip patch text generation. When `includeDiffs` is `false`, `files` is omitted and no per-commit change or blob requests are sent.

**Error Cases**

- Validation error when `projectId` cannot be resolved or pagination values are invalid.
- Resource not found error when the repository or branch does not exist.
- Permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "branchName": "main",
  "top": 5,
  "skip": 0,
  "includeDiffs": false
}
```

### `list_branches`

List Git branches in a repository with optional prefix or substring filters, creator filtering, commit statuses, continuation-token pagination, and ahead/behind branch statistics.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server. On Azure DevOps Server 2019 Release to Manufacturing (RTM), the tool omits `$top` and `continuationToken` because Git Refs API 5.0 lacks them.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `filter` | string | No | Branch name prefix filter such as `feature/` or `heads/feature/`. Automatically scoped to `heads/`. Mutually exclusive with `includeMyBranches: true`. |
| `filterContains` | string | No | Substring filter matched against branch names. |
| `includeMyBranches` | boolean | No | When `true`, returns only branches created by the authenticated caller. Mutually exclusive with `filter`. |
| `includeStatuses` | boolean | No | When `true`, includes Git commit statuses on each branch. |
| `latestStatusesOnly` | boolean | No | When `true`, returns only the latest status per context. Requires `includeStatuses: true`. |
| `includeStats` | boolean | No | When `true`, enriches each branch with `aheadCount`, `behindCount`, `isBaseVersion`, and tip `commit` from `stats/branches`. |
| `top` | integer | No | Maximum number of branches to return per page (`1` to `1000`). Supported on Azure DevOps Services and Server 2020+. |
| `continuationToken` | string | No | Continuation token returned by a previous `list_branches` response. Supported on Azure DevOps Services and Server 2020+. |

**Response**

Returns `{ branches: BranchInfo[], count: number, continuationToken?: string }`. Each `BranchInfo` entry includes `name` (without `refs/heads/`), `refName`, `objectId`, `creator`, `isLocked`, and optional `isLockedBy` or `statuses`. When `includeStats` is `true`, entries also include `aheadCount`, `behindCount`, `isBaseVersion`, and `commit`.

```json
{
  "branches": [
    {
      "name": "main",
      "refName": "refs/heads/main",
      "objectId": "a1b2c3d4e5f6",
      "isLocked": false,
      "aheadCount": 0,
      "behindCount": 0,
      "isBaseVersion": true
    }
  ],
  "count": 1
}
```

**Error Cases**

- Validation error when `filter` and `includeMyBranches: true` are combined, when `latestStatusesOnly: true` is set without `includeStatuses: true`, or when `top` is outside `1` to `1000`.
- Resource not found error when the repository or project does not exist.
- Authentication or permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "filter": "feature/",
  "includeStats": true,
  "top": 50
}
```

### `list_my_branches`

List Git branches created by the authenticated caller in one repository or across bounded project repositories. The tool calls `list_branches` with `includeMyBranches: true` and applies any `filter` prefix client-side so you can filter your own branches safely.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `repositoryId` | string | No | Git repository ID or name. Omit to scan up to `maxRepositories` active repositories in the project. |
| `filter` | string | No | Branch name prefix filter such as `feature/` or `heads/feature/`, applied client-side alongside `includeMyBranches: true`. |
| `filterContains` | string | No | Substring filter matched against branch names. |
| `includeStatuses` | boolean | No | Include Git commit statuses on each branch when `true`. |
| `includeStats` | boolean | No | Enrich branches with `aheadCount`, `behindCount`, `isBaseVersion`, and tip `commit` when `true`. |
| `top` | integer | No | Maximum number of branches to return (`1` to `200`). Defaults to `50`. |
| `maxRepositories` | integer | No | Maximum number of project repositories to scan when `repositoryId` is omitted (`1` to `50`). Defaults to `20`. |

**Response**

Returns `{ projectId, repositoryId?, count, totalCount, hasMore, scannedRepositories, truncatedRepositories, branches }` in both `structuredContent` and JSON text. Entries include `repositoryId` and `repositoryName`, sorted deterministically by repository name and branch name.

**Error Cases**

- `AzureDevOpsValidationError` when `projectId` is unset or when `top` or `maxRepositories` is out of range.
- `AzureDevOpsResourceNotFoundError` when the project or repository does not exist.
- `AzureDevOpsAuthenticationError` or `AzureDevOpsPermissionError` when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "filter": "feature/",
  "includeStats": true,
  "maxRepositories": 20,
  "top": 50
}
```
