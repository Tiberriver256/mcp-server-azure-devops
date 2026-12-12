# Pull Requests Toolset Reference

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The `pull-requests` Model Context Protocol (MCP) toolset exposes 15 tools for managing pull requests, commit lookups, reviews, votes, checks, comments, and merges. Each tool section lists annotations, compatibility, parameters, responses, error cases, and JSON examples.

## Overview

Use the `pull-requests` toolset to create, inspect, list, comment on, review, vote on, update, and merge Git pull requests. All 15 tools support Azure DevOps Services and Azure DevOps Server.

`get_pull_request` requires no `repositoryId` parameter. Six other tools (`add_pull_request_comment`, `update_pull_request_comment`, `update_pull_request_thread_status`, `merge_pull_request`, `vote_pull_request`, and `manage_pull_request_reviewers`) accept an optional `repositoryId` and derive it automatically from `pullRequestId` when omitted. That lookup helps on Azure DevOps Server where pull request IDs are project-scoped.

- [`create_pull_request`](#create_pull_request)
- [`get_pull_request`](#get_pull_request)
- [`list_pull_requests`](#list_pull_requests)
- [`list_my_pull_requests`](#list_my_pull_requests)
- [`get_pull_request_comments`](#get_pull_request_comments)
- [`add_pull_request_comment`](#add_pull_request_comment)
- [`update_pull_request`](#update_pull_request)
- [`get_pull_request_changes`](#get_pull_request_changes)
- [`get_pull_request_checks`](#get_pull_request_checks)
- [`update_pull_request_thread_status`](#update_pull_request_thread_status)
- [`merge_pull_request`](#merge_pull_request)
- [`vote_pull_request`](#vote_pull_request)
- [`manage_pull_request_reviewers`](#manage_pull_request_reviewers)
- [`list_prs_by_commits`](#list_prs_by_commits)
- [`update_pull_request_comment`](#update_pull_request_comment)

## Tools

### `create_pull_request`

Create a new pull request between two Git branches with optional reviewers, linked work items, tags, and draft status.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `title` | string | Yes | Title of the pull request. |
| `sourceRefName` | string | Yes | Source branch ref name, such as `refs/heads/feature-branch`. |
| `targetRefName` | string | Yes | Target branch ref name, such as `refs/heads/main`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `description` | string | No | Markdown description for the pull request. |
| `reviewers` | string[] | No | List of reviewer email addresses or identity Globally Unique Identifiers (GUIDs). |
| `isDraft` | boolean | No | When `true`, creates the pull request in draft state. |
| `workItemRefs` | number[] | No | Work item IDs to link to the pull request. |
| `tags` | string[] | No | Tags (labels) to apply to the pull request. |
| `additionalProperties` | object | No | Additional raw properties to pass to the Azure DevOps pull request payload. |

**Response**

Returns the created `GitPullRequest` object including `pullRequestId`, `status`, `title`, `description`, `sourceRefName`, `targetRefName`, `mergeStatus`, `isDraft`, `reviewers`, and `url`.

**Error Cases**

- Validation error when required fields are missing or when source and target branches are identical or already have an active pull request.
- Resource not found error when the project, repository, or branches do not exist.
- Permission error when credentials lack code write access (`vso.code_write`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "title": "Add token refresh retry",
  "description": "Adds exponential backoff when refreshing access tokens.",
  "sourceRefName": "refs/heads/feature/token-retry",
  "targetRefName": "refs/heads/main",
  "reviewers": ["jane.smith@example.com"],
  "workItemRefs": [1234],
  "tags": ["backend"]
}
```

### `get_pull_request`

Get a single pull request by numeric ID without specifying a repository ID.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Yes | ID or name of the project that owns the pull request. |
| `pullRequestId` | number | Yes | Numeric ID of the pull request to retrieve. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns the `GitPullRequest` object with repository metadata, branches, status, reviewers, merge status, and URL.

**Error Cases**

- Resource not found error when `pullRequestId` or `projectId` does not exist.
- Authentication or permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "pullRequestId": 42
}
```

### `list_pull_requests`

List pull requests in a Git repository with optional status, user, branch, and pagination filters.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `projectId` | string | Conditional | Project ID or name. Optional when `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `status` | string | No | Status filter: `active`, `completed`, `abandoned`, or `all`. |
| `creatorId` | string | No | Filter by creator identity Universally Unique Identifier (UUID). |
| `reviewerId` | string | No | Filter by reviewer identity UUID. |
| `sourceRefName` | string | No | Filter by source branch ref name, such as `refs/heads/feature-branch`. |
| `targetRefName` | string | No | Filter by target branch ref name, such as `refs/heads/main`. |
| `top` | number | No | Maximum number of pull requests to return per page. Defaults to `10`. |
| `skip` | number | No | Number of pull requests to skip for pagination. |

**Response**

Returns `{ count, value, hasMoreResults, warning? }`. `value` is an array of `GitPullRequest` objects, `hasMoreResults` indicates whether more pages exist, and `warning` provides pagination guidance when `hasMoreResults` is `true`.

**Error Cases**

- Validation error when `creatorId` or `reviewerId` is not a UUID, when `status` is invalid, or when `projectId` cannot be resolved.
- Resource not found error when the project or repository does not exist.
- Permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "status": "active",
  "targetRefName": "refs/heads/main",
  "top": 10,
  "skip": 0
}
```

### `list_my_pull_requests`

List pull requests authored by or assigned for review to the authenticated caller across one repository or an entire project. The tool resolves your identity via `/_apis/connectionData`, deduplicates overlapping pull requests, and tags each item with `myRole` (`author`, `reviewer`, or `both`) and `myVote`.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `repositoryId` | string | No | Git repository ID or name. Omit to query across all repositories in the project. |
| `role` | string | No | Participation filter: `all` (default), `author`, or `reviewer`. |
| `status` | string | No | Pull request status filter: `active` (default), `completed`, `abandoned`, or `all`. |
| `top` | integer | No | Maximum number of pull requests to return (`1` to `100`). Defaults to `25`. |
| `skip` | integer | No | Number of pull requests to skip for pagination. Defaults to `0`. |

**Response**

Returns `{ userId, userDisplayName?, projectId, repositoryId?, role, status, count, hasMore, pullRequests }` in both `structuredContent` and JSON text. Results sort deterministically by `creationDate` descending and tie-break by `pullRequestId` descending.

**Error Cases**

- `AzureDevOpsValidationError` when `projectId` is unset or when `top` or `skip` is out of range.
- `AzureDevOpsResourceNotFoundError` when the authenticated caller identity, project, or repository cannot be resolved.
- `AzureDevOpsError` when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "role": "all",
  "status": "active",
  "top": 25
}
```

### `get_pull_request_comments`

Get comment threads and individual comments for a pull request, or fetch one specific thread by `threadId`.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `pullRequestId` | number | Yes | Numeric ID of the pull request. |
| `projectId` | string | Conditional | Project ID or name. Optional when `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `threadId` | number | No | Specific comment thread ID. Omit to return all threads. |
| `includeDeleted` | boolean | No | Include deleted comments when `true`. |
| `top` | number | No | Maximum number of comment threads or comments to return. |

**Response**

Returns an array of `GitPullRequestCommentThread` objects containing `id`, `status`, `threadContext` (`filePath`, `leftFileStart`/`End`, `rightFileStart`/`End`), `comments`, and `isDeleted`.

**Error Cases**

- Resource not found error when the project, repository, pull request, or `threadId` does not exist.
- Validation error when `projectId` cannot be resolved.
- Permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "pullRequestId": 42,
  "includeDeleted": false,
  "top": 50
}
```

### `add_pull_request_comment`

Post a markdown comment on a pull request. You can reply to an existing thread, open a general thread, or anchor a review thread to a file and line range.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `pullRequestId` | number | Yes | Numeric ID of the pull request. |
| `content` | string | Yes | Comment text in Markdown format. |
| `projectId` | string | Conditional | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `repositoryId` | string | No | ID or name of the repository. Derived from `pullRequestId` when omitted. |
| `threadId` | number | No | Existing thread ID to reply to. Omit to create a new thread. |
| `parentCommentId` | number | No | Parent comment ID when replying to a specific comment inside a thread. |
| `filePath` | string | No | File path (such as `/src/app.ts`) for a new file-scoped review thread. |
| `lineNumber` | integer | No | Starting 1-based line number for a file-scoped thread. Applies only when `filePath` is provided, and is ignored when `filePath` is omitted. |
| `endLineNumber` | integer | No | Ending 1-based line number (`>= lineNumber`) for a multi-line thread. Requires `filePath` and `lineNumber`. Defaults to `lineNumber`. |
| `status` | string | Conditional | Initial thread status: `active`, `fixed`, `wontFix`, `closed`, `pending`, `byDesign`, or `unknown`. Required when creating a new thread (`threadId` omitted). |

**Response**

Returns `{ comment }` when replying to an existing thread, or `{ comment, thread }` when creating a new thread.

**Error Cases**

- Validation error when the caller creates a new thread without `status`, sets `endLineNumber` without `filePath` and `lineNumber`, or sets `endLineNumber` less than `lineNumber`.
- Resource not found error when `pullRequestId` or `threadId` does not exist.
- Permission error when credentials lack code write access (`vso.code_write`).

**Example**

```json
{
  "projectId": "MyProject",
  "pullRequestId": 42,
  "content": "Guard against empty tokens before splitting the header.",
  "filePath": "/src/auth.ts",
  "lineNumber": 42,
  "endLineNumber": 45,
  "status": "active"
}
```

### `update_pull_request`

Update properties on an existing pull request, link or unlink work items, add or remove reviewers, and add or remove tags.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `pullRequestId` | number | Yes | Numeric ID of the pull request to update. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `title` | string | No | Updated pull request title. |
| `description` | string | No | Updated pull request description. |
| `status` | string | No | Updated status: `active`, `abandoned`, or `completed`. |
| `isDraft` | boolean | No | Set `true` to mark as draft or `false` to publish. |
| `addWorkItemIds` | number[] | No | Work item IDs to link to the pull request. |
| `removeWorkItemIds` | number[] | No | Work item IDs to unlink from the pull request. |
| `addReviewers` | string[] | No | Reviewer email addresses or GUIDs to add. |
| `removeReviewers` | string[] | No | Reviewer email addresses or GUIDs to remove. |
| `addTags` | string[] | No | Tags to add (deduplicated case-insensitively). |
| `removeTags` | string[] | No | Tags to remove (missing tags are ignored). |
| `additionalProperties` | object | No | Additional raw properties to apply to the pull request update payload. |

**Response**

Returns the updated `GitPullRequest` object including updated `labels` when tags change.

**Error Cases**

- Resource not found error when the repository or pull request does not exist.
- Validation error when Azure DevOps rejects status transitions or field values.
- Permission error when credentials lack code write access (`vso.code_write`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "pullRequestId": 42,
  "isDraft": false,
  "addTags": ["ready-for-review"],
  "removeTags": ["wip"]
}
```

### `get_pull_request_changes`

Get the list of files changed in a pull request along with unified diff patches and policy evaluation records.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `pullRequestId` | number | Yes | Numeric ID of the pull request. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns `{ changes, evaluations, files, sourceRefName?, targetRefName? }`:

- `changes`: Raw Azure DevOps change entries for the latest pull request iteration.
- `evaluations`: Policy evaluation records applied to the pull request.
- `files`: Array of `{ path, patch }` unified diff objects. Binary files and blobs larger than 2 MiB skip patch text generation.
- `sourceRefName`: Optional source branch ref name of the pull request (such as `refs/heads/feature/fix`).
- `targetRefName`: Optional target branch ref name of the pull request (such as `refs/heads/main`).

**Error Cases**

- Resource not found error when the project, repository, or pull request does not exist.
- Permission error when credentials lack code read access (`vso.code`).

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "pullRequestId": 42
}
```

### `get_pull_request_checks`

Summarize the latest status checks and branch policy evaluations for a pull request. The response surfaces `pipelineId` and `runId` values so you can inspect blocking validations with pipeline tools.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `pullRequestId` | number | Yes | Numeric ID of the pull request. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns `{ statuses, policyEvaluations }`:

- `statuses`: Status check entries with `state`, `description`, `context`, and a parsed `pipeline` object (`pipelineId`, `definitionId`, `runId` or `buildId`, `targetUrl`) when linked to a pipeline.
- `policyEvaluations`: Policy evaluation records with `evaluationId`, `status`, `displayName`, `isBlocking`, and optional `pipeline` identifiers.

```json
{
  "statuses": [
    {
      "id": 17,
      "state": "failed",
      "description": "CI build",
      "context": { "name": "CI", "genre": "continuous-integration" },
      "pipeline": { "pipelineId": 55, "runId": 123 }
    }
  ],
  "policyEvaluations": [
    {
      "evaluationId": "eval-1",
      "status": "rejected",
      "displayName": "CI Build",
      "isBlocking": true,
      "pipeline": { "definitionId": 987, "buildId": 456 }
    }
  ]
}
```

**Error Cases**

- Resource not found error when the project, repository, or pull request does not exist.
- Permission error when credentials lack code or policy read access.

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "pullRequestId": 42
}
```

### `update_pull_request_thread_status`

Update the resolution status of an existing pull request comment thread.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `pullRequestId` | number | Yes | Numeric ID of the pull request. |
| `threadId` | number | Yes | Numeric ID of the comment thread to update. |
| `status` | string | Yes | Target thread status: `active`, `fixed`, `wontFix`, `closed`, `pending`, `byDesign`, or `unknown`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `repositoryId` | string | No | ID or name of the repository. Derived from `pullRequestId` when omitted. |

**Response**

Returns `{ thread }`, where `thread` is the updated `GitPullRequestCommentThread` object with string-enum `status` and `commentType` fields.

**Error Cases**

- Resource not found error when the pull request or thread does not exist.
- Validation error when `status` is not a valid enum value.
- Permission error when credentials lack code write access (`vso.code_write`).

**Example**

```json
{
  "projectId": "MyProject",
  "pullRequestId": 42,
  "threadId": 123,
  "status": "fixed"
}
```

### `merge_pull_request`

Complete (merge) an active pull request immediately, enable auto-complete, or cancel auto-complete.

- **Immediate completion (`autoComplete` omitted)**: Validates that the pull request is active, not a draft, and free of merge conflicts. Then sets `status: Completed` with `lastMergeSourceCommit` and any supplied completion options.
- **Enable auto-complete (`autoComplete: true`)**: Resolves the authenticated caller ID via `/_apis/connectionData` and sets `autoCompleteSetBy` along with any supplied completion options.
- **Cancel auto-complete (`autoComplete: false`)**: Clears auto-complete by sending the zero Globally Unique Identifier (GUID), `00000000-0000-0000-0000-000000000000`, for `autoCompleteSetBy`.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server (uses `AZURE_DEVOPS_ORG_URL` for the target organization or collection)

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `pullRequestId` | integer | Yes | Positive integer ID of the pull request to merge or update auto-complete on. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`, or derives from `pullRequestId` when unset. |
| `repositoryId` | string | No | ID or name of the repository. Derived from `pullRequestId` when omitted. |
| `mergeStrategy` | string | No | Merge strategy: `noFastForward`, `squash`, `rebase`, or `rebaseMerge`. Respects repository policy when omitted. |
| `deleteSourceBranch` | boolean | No | Delete the source branch after completion. |
| `transitionWorkItems` | boolean | No | Transition linked work items to their next workflow state upon completion. |
| `mergeCommitMessage` | string | No | Custom commit message for the merge or squash commit. |
| `bypassPolicy` | boolean | No | Bypass branch policies on completion. Requires Bypass Policies permission and cannot be combined with `autoComplete: false`. |
| `bypassReason` | string | No | Non-empty reason logged when `bypassPolicy` is `true`. Requires `bypassPolicy: true`. |
| `autoComplete` | boolean | No | Set `true` to enable auto-complete, `false` to cancel auto-complete, or omit to merge immediately. |
| `autoCompleteIgnoreConfigIds` | number[] | No | Optional policy configuration IDs for auto-complete to ignore. Requires `autoComplete: true`. |
| `lastMergeSourceCommitId` | string | No | Expected source HEAD commit SHA for optimistic concurrency during immediate completion. Fetched automatically when omitted. |

**Response**

Returns the updated `GitPullRequest` object including `status`, `mergeStatus`, `lastMergeCommit`, `autoCompleteSetBy`, and `completionOptions`.

**Error Cases**

- `AzureDevOpsValidationError` when the pull request is inactive, a draft during immediate merge, or has merge conflicts (`400`/`409`). Also returned for a stale `lastMergeSourceCommitId`, invalid option combinations, or failing branch policies.
- `AzureDevOpsResourceNotFoundError` when the pull request or repository does not exist (`404`).
- `AzureDevOpsAuthenticationError` (`401`) or `AzureDevOpsPermissionError` (`403`) when credentials lack Contribute or Bypass Policies permissions.

**Example**

```json
{
  "projectId": "MyProject",
  "pullRequestId": 42,
  "mergeStrategy": "squash",
  "deleteSourceBranch": true,
  "transitionWorkItems": true,
  "mergeCommitMessage": "feat: add token refresh retry (#42)"
}
```

### `vote_pull_request`

Cast or reset a reviewer vote on an active pull request. Automatically derives `repositoryId` from `pullRequestId` when omitted, defaults `reviewerId` to the authenticated caller, and preserves existing `isRequired` status unless you override it explicitly.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `pullRequestId` | integer | Yes | Positive integer ID of the pull request to vote on. |
| `vote` | number or string | Yes | Vote value: `10` or `approved`, `5` or `approvedWithSuggestions`, `0` or `noVote` (reset), `-5` or `waitingForAuthor`, or `-10` or `rejected`. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`, or derives from `pullRequestId` when unset. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `repositoryId` | string | No | ID or name of the repository. Derived from `pullRequestId` when omitted. |
| `reviewerId` | string | No | Reviewer GUID, email, `uniqueName`, or display name. Defaults to the authenticated caller. |
| `isRequired` | boolean | No | Override whether the reviewer is required. Preserves the existing required state when omitted. |
| `isReapprove` | boolean | No | Mark the vote as a re-approval when `true`. |
| `hasDeclined` | boolean | No | Mark whether the reviewer declined the review. |

**Response**

Returns the updated `IdentityRefWithVote` object augmented with `pullRequestId`, `repositoryId`, and `voteLabel` (`approved`, `approvedWithSuggestions`, `noVote`, `waitingForAuthor`, or `rejected`).

```json
{
  "id": "reviewer-guid",
  "displayName": "Jane Smith",
  "vote": 10,
  "isRequired": true,
  "pullRequestId": 42,
  "repositoryId": "repo-guid",
  "voteLabel": "approved"
}
```

**Error Cases**

- `AzureDevOpsValidationError` when `vote` is invalid, when the pull request is not active, or when `reviewerId` cannot be resolved uniquely (`400`/`409`).
- `AzureDevOpsResourceNotFoundError` when the pull request or repository does not exist (`404`).
- `AzureDevOpsAuthenticationError` (`401`) or `AzureDevOpsPermissionError` (`403`) when credentials lack `vso.code_write`.

**Example**

```json
{
  "projectId": "MyProject",
  "pullRequestId": 42,
  "vote": "approved"
}
```

### `manage_pull_request_reviewers`

List, add, update (`isRequired` true or false), or remove reviewers on a pull request. The tool resolves reviewer emails, `uniqueName` values, and display names to identity GUIDs across Services and Server, and reports per-reviewer results.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `pullRequestId` | integer | Yes | Positive integer ID of the pull request. |
| `action` | string | Yes | Reviewer operation: `list`, `add`, `update`, or `remove`. |
| `projectId` | string | No | Project ID or name. Defaults to `AZURE_DEVOPS_DEFAULT_PROJECT`, or derives from `pullRequestId` when unset. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |
| `repositoryId` | string | No | ID or name of the repository. Derived from `pullRequestId` when omitted. |
| `reviewers` | array | Conditional | List of reviewer identifiers (GUID, email, `uniqueName`, display name, or `{ id?: string, reviewer?: string, isRequired?: boolean }`). Required with or instead of `reviewerId` for `add`, `update`, and `remove`. |
| `reviewerId` | string | Conditional | Single reviewer GUID, email, `uniqueName`, or display name for `add`, `update`, or `remove`. |
| `isRequired` | boolean | No | Default `isRequired` flag for `add` or `update` when not set on individual `reviewers` items. |

**Response**

- For `action: "list"`: Returns `{ action: "list", pullRequestId, repositoryId, count, reviewers }`.
- For `add`, `update`, or `remove`: Returns `{ action, pullRequestId, repositoryId, results, succeeded, failed, hasErrors }` with explicit per-reviewer status entries (`{ input, id?, status, reviewer?, error? }`). Throws an error when every requested reviewer mutation fails.

**Error Cases**

- `AzureDevOpsValidationError` when `add`, `update`, or `remove` has no reviewers supplied, or when an identity lookup is ambiguous or unknown.
- `AzureDevOpsResourceNotFoundError` when the pull request or a reviewer targeted by `remove` does not exist (`404`).
- `AzureDevOpsAuthenticationError` (`401`) or `AzureDevOpsPermissionError` (`403`) when credentials lack `vso.code_write`.

**Example**

```json
{
  "projectId": "MyProject",
  "pullRequestId": 42,
  "action": "add",
  "reviewers": [
    {
      "reviewer": "jane.smith@example.com",
      "isRequired": true
    },
    {
      "reviewer": "alex.lee@example.com",
      "isRequired": false
    }
  ]
}
```

### `list_prs_by_commits`

Find pull requests associated with one or more commit SHAs in a repository.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `repositoryId` | string | Yes | ID or name of the Git repository. |
| `commits` | string[] | Yes | List of 1 to 100 commit SHAs (4 to 40 hexadecimal characters each). |
| `queryType` | enum | No | Query mode: `lastMergeCommit` (default) or `commit`. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns structured JSON `{ projectId, repositoryId, queryType, commitCount, pullRequestCount, resultsByCommit, pullRequests }`. `resultsByCommit` maps each normalized lowercase commit SHA to its sorted pull requests, and `pullRequests` contains the deduplicated union sorted by `pullRequestId`.

**Error Cases**

- `AzureDevOpsValidationError` when `commits` is empty, exceeds 100 items, or contains a non-hexadecimal SHA.
- `AzureDevOpsResourceNotFoundError` when the repository or query response is not found.
- `AzureDevOpsAuthenticationError` (`401`) or `AzureDevOpsPermissionError` (`403`) when credentials lack `vso.code`.

**Example**

```json
{
  "projectId": "MyProject",
  "repositoryId": "MyRepo",
  "commits": ["a1b2c3d4", "deadbeef1234"],
  "queryType": "lastMergeCommit"
}
```

### `update_pull_request_comment`

Edit the markdown content of an existing pull request thread comment.

- **Access**: Write (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `pullRequestId` | integer | Yes | Positive numeric ID of the pull request. |
| `threadId` | integer | Yes | Positive numeric ID of the comment thread. |
| `commentId` | integer | Yes | Positive numeric ID of the comment to edit. |
| `content` | string | Yes | Non-empty updated markdown content for the comment. |
| `repositoryId` | string | No | ID or name of the repository. Derived from `pullRequestId` when omitted. |
| `projectId` | string | Conditional | Project ID or name. Required unless `AZURE_DEVOPS_DEFAULT_PROJECT` is configured. |
| `organizationId` | string | No | Organization (Azure DevOps Services) or collection (Azure DevOps Server) override. Defaults to the configured organization or collection. |

**Response**

Returns structured JSON `{ projectId, repositoryId, pullRequestId, threadId, commentId, content, commentType?, author?, publishedDate?, lastUpdatedDate?, lastContentUpdatedDate?, isDeleted }`.

**Error Cases**

- `AzureDevOpsValidationError` when any numeric ID is not a positive integer, `content` is blank, or `repositoryId` cannot be derived.
- `AzureDevOpsResourceNotFoundError` when the pull request, thread, or comment does not exist (`404`).
- `AzureDevOpsAuthenticationError` (`401`) or `AzureDevOpsPermissionError` (`403`) when credentials lack `vso.code_write`.

**Example**

```json
{
  "projectId": "MyProject",
  "pullRequestId": 42,
  "threadId": 10,
  "commentId": 2,
  "content": "Updated review comment after latest push."
}
```
