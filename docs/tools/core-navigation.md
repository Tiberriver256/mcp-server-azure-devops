# Core Navigation Tools for Azure DevOps

This reference and workflow guide covers the core discovery tools in `mcp-server-azure-devops` for Model Context Protocol (MCP) users and runtime MCP client agents. Use these tools to navigate top-down from organizations to projects, repositories, and pull requests.

## Navigation Hierarchy

Azure DevOps organizes resources in a top-down hierarchy:

```text
Organizations (Azure DevOps Services) or Collections (Azure DevOps Server)
└── Projects
    ├── Repositories
    │   ├── Branches, Commits, and Files
    │   └── Pull Requests
    └── Work Items
```

## Available Tools

| Tool Name | Description | Required Parameters | Optional Parameters |
| --- | --- | --- | --- |
| [`list_organizations`](./organizations.md#list_organizations) | List all Azure DevOps Services organizations accessible to the active credentials (Services only). | None | None |
| [`list_projects`](./projects.md#list_projects) | List all projects in an organization or collection. | None | `organizationId`, `stateFilter`, `top`, `skip`, `continuationToken` |
| [`list_repositories`](./repositories.md#list_repositories) | List repositories in a project. | `projectId` (conditional) | `organizationId`, `includeLinks` |
| [`list_pull_requests`](./pull-requests.md#list_pull_requests) | List pull requests in a repository. | `repositoryId`, `projectId` (conditional) | `organizationId`, `status`, `creatorId`, `reviewerId`, `sourceRefName`, `targetRefName`, `top`, `skip` |
| [`get_pull_request`](./pull-requests.md#get_pull_request) | Get a pull request by ID without requiring a repository ID. | `projectId`, `pullRequestId` | `organizationId` |

When you omit `projectId` in `list_repositories` or `list_pull_requests`, the server falls back to `AZURE_DEVOPS_DEFAULT_PROJECT`. If `AZURE_DEVOPS_DEFAULT_PROJECT` is unset, the call fails with `AzureDevOpsValidationError`.

## Common Use Cases

### Discovering Resource Structure

Follow these steps to discover resources from top to bottom:

1. Call `list_organizations` on Azure DevOps Services to discover available organizations.
2. Call `list_projects` to list projects inside the target organization or collection.
3. Call `list_repositories` with the chosen `projectId` to list Git repositories.
4. Call `list_pull_requests` with `repositoryId` and `projectId` to inspect active pull requests.
5. When you know a pull request ID but not its repository, call `get_pull_request`.

Step 1 (`list_organizations` arguments):

```json
{}
```

Step 2 (`list_projects` arguments):

```json
{
  "organizationId": "myorg"
}
```

Step 3 (`list_repositories` arguments):

```json
{
  "organizationId": "myorg",
  "projectId": "MyProject"
}
```

Step 4 (`list_pull_requests` arguments):

```json
{
  "organizationId": "myorg",
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "status": "active",
  "top": 10
}
```

Step 5 (`get_pull_request` arguments):

```json
{
  "organizationId": "myorg",
  "projectId": "MyProject",
  "pullRequestId": 42
}
```

### Filtering Projects by State

Pass `stateFilter` to `list_projects` to return only projects in a specific lifecycle state (`0`: all, `1`: well-formed, `2`: creating, `3`: deleting, `4`: new):

```json
{
  "stateFilter": 1
}
```

### Paginating Large Project Lists

Pass `top` and `skip` to `list_projects` to retrieve fixed-size pages.

First page (`list_projects` arguments):

```json
{
  "top": 10,
  "skip": 0
}
```

Second page (`list_projects` arguments):

```json
{
  "top": 10,
  "skip": 10
}
```

## Detailed Documentation

Review the full parameter tables, response shapes, and error handling for each tool in its dedicated reference guide:

- [`list_organizations`](./organizations.md#list_organizations)
- [`list_projects`](./projects.md#list_projects)
- [`list_repositories`](./repositories.md#list_repositories)
- [`list_pull_requests`](./pull-requests.md#list_pull_requests)
- [`get_pull_request`](./pull-requests.md#get_pull_request)
- [`create_pull_request`](./pull-requests.md#create_pull_request)

## Error Handling

Core navigation tools throw typed `AzureDevOpsError` subclasses for invalid input (`AzureDevOpsValidationError`), invalid credentials (`AzureDevOpsAuthenticationError`), missing permissions (`AzureDevOpsPermissionError`), and missing resources (`AzureDevOpsResourceNotFoundError`). Calling `list_organizations` against an on-premises Azure DevOps Server URL always returns `AzureDevOpsValidationError`.
