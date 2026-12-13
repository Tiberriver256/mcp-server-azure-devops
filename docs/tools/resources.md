# Azure DevOps Resource URIs

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The Model Context Protocol (MCP) server advertises ten `ado://` resource URI templates (`ADO_RESOURCE_TEMPLATES`) plus resource subscription methods. Use resource URIs to read Git repository files, inspect work item type form layouts, or subscribe to live Azure DevOps event feeds.

## Resource URI Templates

The server advertises all **ten** templates through MCP `resources/templates/list` when the `events` toolset is enabled. When the `events` toolset is disabled (including under `entra-obo`), the server advertises the five repository content templates and the work item type template.

### Repository Content Templates

| Name | URI Template | Description |
| --- | --- | --- |
| Repository Content | `ado://{organization}/{project}/{repo}/contents{/path*}` | Content from the default branch of a repository |
| Branch Content | `ado://{organization}/{project}/{repo}/branches/{branch}/contents{/path*}` | Content from a specific branch of a repository |
| Commit Content | `ado://{organization}/{project}/{repo}/commits/{commit}/contents{/path*}` | Content from a specific commit in a repository |
| Tag Content | `ado://{organization}/{project}/{repo}/tags/{tag}/contents{/path*}` | Content from a specific tag in a repository |
| Pull Request Content | `ado://{organization}/{project}/{repo}/pullrequests/{prId}/contents{/path*}` | Content from a specific pull request in a repository |

### Work Item Type Template

| Name | URI Template | MIME Type | Description |
| --- | --- | --- | --- |
| Work Item Type | `ado://{organization}/{project}/work-item-types/{type}` | `application/json` | Work item type form layout and field metadata (visible, required, and hidden fields) |

When `AZURE_DEVOPS_DYNAMIC_WORK_ITEM_SCHEMAS` is `true`, `tools/list` uses these project form layouts to enrich work item `outputSchema` definitions and pre-warm session caches.

### Event Feed Templates

All four event feed resources return `application/json` payloads from the server `EventEngine` ring buffer.

| Name | URI Template | MIME Type | Description |
| --- | --- | --- | --- |
| Pull Request Event Feed | `ado://{organization}/{project}/events/pull-requests/{prId}` | `application/json` | Live triage event feed for an Azure DevOps pull request (status, checks, comments, votes) |
| Pipeline Run Event Feed | `ado://{organization}/{project}/events/pipelines/{runId}` | `application/json` | Live state transition feed for an Azure DevOps pipeline or build run |
| Work Item Event Feed | `ado://{organization}/{project}/events/work-items/{workItemId}` | `application/json` | Live revision, state, and comment transition feed for an Azure DevOps work item |
| Project Event Feed | `ado://{organization}/{project}/events/feed` | `application/json` | Project-level Azure DevOps event feed populated by webhooks and active watchers |

### URI Components

- `{organization}`: Azure DevOps Services organization name or Azure DevOps Server collection name.
- `{project}`: Project name or ID.
- `{repo}`: Git repository name or ID.
- `{path*}`: Optional path to a file or directory inside the repository.
- `{branch}`: Branch name, including multi-segment names that contain slashes such as `feature/new-ui`.
- `{commit}`: Commit SHA-1 hash.
- `{tag}`: Tag name, including multi-segment names that contain slashes.
- `{prId}`: Positive integer pull request ID.
- `{runId}`: Positive integer pipeline or build run ID.
- `{workItemId}`: Positive integer work item ID.
- `{type}`: Work item type name such as `Bug`, `Task`, or percent-encoded `User%20Story`.

## Repository Resource Examples

Read a file from the default branch:

```text
ado://myorg/MyProject/MyRepo/contents/src/index.ts
```

List items inside a directory (returns a JSON array with MIME type `application/json`):

```text
ado://myorg/MyProject/MyRepo/contents/src
```

Read a file from a branch whose name contains a slash:

```text
ado://myorg/MyProject/MyRepo/branches/feature/new-ui/contents/src/index.ts
```

Read a file at a specific commit, tag, or pull request:

```text
ado://myorg/MyProject/MyRepo/commits/a1b2c3d4e5f6a7b8c9d0/contents/src/index.ts
ado://myorg/MyProject/MyRepo/tags/v1.0.0/contents/README.md
ado://myorg/MyProject/MyRepo/pullrequests/42/contents/src/index.ts
```

Read form layout and field metadata for a work item type (returns JSON with MIME type `application/json`):

```text
ado://myorg/MyProject/work-item-types/User%20Story
```

## Event Subscriptions and SEP-3415 Alignment

When the `events` toolset is enabled, the server advertises `resources: { subscribe: true, listChanged: false }` alongside the SEP-3415 `io.modelcontextprotocol/events` extension. Event resource feeds and SEP-3415 event streams read from the same `EventEngine` ring buffer and emit identical canonical event payloads.

### Reading an Event Feed (`resources/read`)

Call `resources/read` with any of the four event feed URIs to retrieve retained events:

```json
{
  "uri": "ado://myorg/MyProject/events/pull-requests/42"
}
```

The server returns structured JSON (`application/json`) containing the latest head `cursor`, a `truncated` flag, and up to 200 newest retained `events`:

```json
{
  "cursor": "v1:4f9a1c2e:18",
  "truncated": false,
  "events": [
    {
      "eventId": "evt-001",
      "name": "ado.pull_request.updated",
      "timestamp": "2026-11-10T14:22:00.000Z",
      "data": {
        "organization": "myorg",
        "project": "MyProject",
        "pullRequestId": 42,
        "action": "updated",
        "status": "active"
      }
    }
  ]
}
```

### Subscribing and Unsubscribing (`resources/subscribe`, `resources/unsubscribe`)

Subscribe to an event feed URI to receive `notifications/resources/updated` notifications whenever matching events arrive:

```json
{
  "uri": "ado://myorg/MyProject/events/pipelines/501"
}
```

Behavior and safety limits:

- **Per-session watchers**: Subscribing to a pull request, pipeline, or work item URI starts a bounded polling watcher tied to that session. Polling defaults to `30,000` ms (`10,000` ms minimum), and sessions never share credentials.
- **Project feed subscriptions**: Subscribing to `ado://{organization}/{project}/events/feed` does not start a polling watcher because it aggregates events published by inbound webhooks and existing watchers.
- **Idempotency and quotas**: Repeating `resources/subscribe` for the same URI in the same session updates the callback without duplicating watchers. Each session may hold at most `20` subscriptions, and the server caps active polling watchers at `100` globally (exceeding either cap returns JSON-RPC `-32025` `ResourceExhausted`).
- **Unsubscribing**: Call `resources/unsubscribe` with `{ "uri": "<same-uri>" }` to free the subscription slot and stop that session's watcher immediately. Closing the MCP session cleans up all subscriptions and watchers automatically.
- **SEP-3415 alignment**: Polling watchers and `POST /webhooks/ado` publish every event to `resources/subscribe` listeners and SEP-3415 `events/poll` or `events/stream` consumers. See [Events Tools and SEP-3415 Protocol](./events.md) for cursor polling and streaming details.

## Resolution and Response Formats

When a client calls `resources/read` on a repository URI:

1. `parseAdoResourceUri` extracts `{organization}`, `{project}`, `{repo}`, `{path}`, and the ref selector.
2. The handler obtains the cached `AzureDevOpsSession` connection for `{organization}`.
3. For `pullrequests/{prId}`, the handler resolves `lastMergeSourceCommit` or falls back to `sourceRefName`.
4. The handler calls `getFileContent` and assigns a MIME type from the file extension.

Common file extensions map to `application/typescript`, `application/javascript`, `application/json`, `text/markdown`, `text/yaml`, image types, or `text/plain` by default. Directories always return a JSON array with MIME type `application/json`.

## Tool `resource_link` Content Blocks

Successful calls to five resource-backed tools append canonical `ado://` `type: "resource_link"` blocks after the primary text block (`content[0]`):

- `get_file_content` appends the matching repository, branch, commit, or tag `contents` URI.
- `get_wiki_page` appends the wiki repository `contents` URI with MIME type `text/markdown`.
- `get_pull_request` appends the pull request `contents` URI when repository metadata is present, plus the pull request event feed URI when the `events` toolset is enabled.
- `get_work_item` appends the work item event feed URI when the `events` toolset is enabled.
- `get_pipeline_run` appends the pipeline run event feed URI when the `events` toolset is enabled.

The server keeps `content[0].text` and Spotlighting delimiters unchanged. If a required identifier is missing or invalid, the server omits the `resource_link` block instead of emitting a broken URI.

## Workflow Prompts (`prompts/list`, `prompts/get`)

The server advertises `capabilities.prompts = { listChanged: false }` and exposes five workflow prompts through `prompts/list` and `prompts/get`.

| Prompt Name | Title | Arguments | Workflow |
| --- | --- | --- | --- |
| `pr-review` | Pull Request Code Review | `projectId?`, `repositoryId` (required), `pullRequestId` (required) | Inspect pull request metadata, diffs, policy checks, and comment threads |
| `triage-ci-failure` | Triage CI Pipeline Failure | `projectId?`, `pipelineId?`, `runId` (required) | Diagnose a failed pipeline run across its timeline, task logs, and test results |
| `sprint-standup` | Sprint Standup Summary | `projectId?`, `teamId?` | Summarize current iteration work items, active progress, and blockers |
| `draft-bug-report` | Draft Bug Report | `projectId?`, `title` (required), `symptom?` | Draft a Bug work item grounded in visible and required fields from `get_work_item_type` |
| `release-readiness` | Release Readiness Check | `projectId?`, `repositoryId?`, `branch?` | Evaluate open pull requests, recent pipeline runs, and work items for a target branch |

Every prompt redacts credential patterns from interpolated arguments and rejects unknown prompt names or missing required arguments with MCP `InvalidParams` (`-32602`).

## Argument Completions (`completion/complete`)

The server advertises `capabilities.completions = {}` and handles `completion/complete` for prompt arguments and `ado://` resource template variables.

- **Prompt arguments (`ref/prompt`):** `projectId` (projects plus `defaultProject`), `repositoryId` (project repositories), `teamId` (project or organization teams), and `branch` (repository branches).
- **Resource template variables (`ref/resource`):** `{organization}`, `{project}`, `{repo}`, `{branch}`, and `{type}` for `ado://{organization}/{project}/work-item-types/{type}`.
- **Contextual scoping:** Passing `context.arguments` (for example `projectId` or `project` when completing `repositoryId` or `{repo}`) narrows live candidate lookups automatically.
- **Bounds and fallback:** Responses filter by case-insensitive prefix, deduplicate values, sort deterministically, and cap output at 100 values with exact `total` and `hasMore` counts. Candidates cache per session for 60 seconds and degrade to empty or configured fallback values when Azure DevOps is unreachable.

## Asynchronous Tasks (`tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel`)

The server advertises `capabilities.tasks = { list: {}, cancel: {}, requests: { tools: { call: {} } } }` and marks all 105 tools with `execution: { taskSupport: "optional" }`. Clients can invoke any tool synchronously or pass a `task` object on `tools/call` to run it asynchronously inside the current session.

- **Create (`tools/call` with `task`):** Returns a `CreateTaskResult` immediately (`status: "working"`) while executing the full tool pipeline (Spotlighting, `structuredContent`, `resource_link` blocks, and progress notifications) in the background.
- **Inspect and list (`tasks/get`, `tasks/list`):** Return task status metadata (`working`, `completed`, `failed`, `cancelled`) with deterministic cursor pagination on `tasks/list`.
- **Retrieve payload (`tasks/result`):** Awaits completion if the task is still `working`, then returns the stored `CallToolResult` with `_meta["io.modelcontextprotocol/related-task"]`.
- **Cancel (`tasks/cancel`):** Aborts the task `AbortController` and marks the task `cancelled`. Cancelling a terminal task fails with MCP `InvalidParams` (`-32602`).
- **Session isolation and bounds:** Tasks stay isolated to one session and abort when the session closes. TTL clamps to `[1,000 ms, 600,000 ms]` with a `60,000` ms default. Each session holds up to `100` tasks and evicts expired or oldest terminal entries first.

## Error Handling

- `AzureDevOpsResourceNotFoundError`: Invalid URI format, unsupported protocol, or missing project, repository, path, or ref.
- `AzureDevOpsAuthenticationError`: Authentication failed for the target organization.
- `EventsProtocolError` (`-32602` InvalidParams, `-32023` NotFound, `-32025` ResourceExhausted): Invalid event URI or exceeded subscription and watcher quotas.
- MCP `InvalidRequest`: Calling `resources/subscribe`, `resources/unsubscribe`, or `resources/read` on an event URI while the `events` toolset is disabled or `entra-obo` is active.

## Related Tools

- [`get_file_content`](./repositories.md#get_file_content): Read file or directory content with explicit tool parameters.
- [`get_repository`](./repositories.md#get_repository): Get metadata for a specific repository.
- [`get_repository_details`](./repositories.md#get_repository_details): Get repository statistics and refs.
- [`list_repositories`](./repositories.md#list_repositories): List repositories in a project.
- [`search_code`](./search.md#search_code): Search code across repositories.
- [`get_work_item_type`](./work-items.md#get_work_item_type): Retrieve work item type form layout and field metadata with explicit tool parameters.
- [`list_event_types`](./events.md#list_event_types) and [`poll_events`](./events.md#poll_events): Inspect event schemas and poll buffered events by cursor.
