# Events Tools and SEP-3415 Protocol

This reference documents the two read-only tools in the `events` toolset and Model Context Protocol (MCP) SEP-3415 `io.modelcontextprotocol/events` handlers. It serves users, operators, and runtime MCP client agents. All event tools, event streams, and event resource feeds share one bounded in-memory `EventEngine` ring buffer.

## Compatibility, Security, and Webhook Ingestion

Events work with both **Azure DevOps Services** and **Azure DevOps Server** (2019, 2020, and 2022). Two data sources feed the ring buffer: per-session resource polling watchers (`resources/subscribe`) and inbound Azure DevOps Service Hook webhooks (`POST /webhooks/ado`).

Key operational and security invariants:

- **Disabled under `entra-obo`**: When Microsoft Entra ID On-Behalf-Of (OBO) (`AZURE_DEVOPS_AUTH_METHOD=entra-obo`) is active, the server disables `list_event_types` and `poll_events` (`ENTRA_OBO_DISABLED_TOOLS`). It also disables SEP-3415 event methods, event resource templates, and `/webhooks/ado` ingestion because the shared buffer is not user-scoped.
- **Per-request Personal Access Token (PAT) isolation**: Under Streamable HTTP with `--allow-per-request-pat`, sessions using a per-request PAT get an isolated `EventEngine` instance. Those sessions never observe shared webhook events.
- **Webhook ingestion**: In Streamable HTTP mode (non-OBO), configure `--webhook-secret` to enable `POST /webhooks/ado`. See [HTTP and Docker Deployment](../deployment/http-and-docker.md) for webhook authentication headers, body size caps, and proxy setup.
- **Bounded retention and sanitization**: The ring buffer retains `1,000` events by default with a 1-hour maximum age (`3,600,000` ms). Configure capacity from `1` to `10,000` via `--event-buffer-size` or `AZURE_DEVOPS_EVENT_BUFFER_SIZE`. Untrusted `title` and `commentPreview` fields truncate at `200` characters before storage.

## Canonical Event Types

| Canonical Event Name | Delivery Modes | Allowed Filter `arguments` Keys | Mapped Azure DevOps Webhook `eventType` Values |
| --- | --- | --- | --- |
| `ado.pull_request.updated` | `poll`, `push` | `projectId`, `repositoryId`, `pullRequestId`, `status` | `git.pullrequest.*`, `ms.vss-code.git-pullrequest-comment-event` |
| `ado.pull_request.checks_changed` | `poll`, `push` | `projectId`, `repositoryId`, `pullRequestId` | Emitted by pull request polling watchers |
| `ado.pipeline.run_state_changed` | `poll`, `push` | `projectId`, `pipelineId`, `runId`, `branch` | `build.complete`, `ms.vss-pipelines.run-state-changed-event`, `ms.vss-pipelines.stage-state-changed-event` |
| `ado.work_item.updated` | `poll`, `push` | `projectId`, `workItemId`, `workItemType`, `areaPath`, `state` | `workitem.created`, `workitem.updated`, `workitem.commented`, `workitem.deleted`, `workitem.restored` |
| `ado.git.pushed` | `poll`, `push` | `projectId`, `repositoryId`, `branch` | `git.push` |

## Tools

### `list_event_types`

List all five canonical Azure DevOps SEP-3415 event types with their supported delivery modes, filter schemas, and minimal payload schemas.

- **Access**: Read-only, local-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server. Disabled under `entra-obo`.

**Parameters**

This tool accepts no parameters. Pass an empty JSON object (`{}`).

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| None | object | No | Empty JSON object (`{}`) with no properties. |

**Response**

Returns `{ resultType: "complete", events }` with JSON Schema definitions for each event:

```json
{
  "resultType": "complete",
  "events": [
    {
      "name": "ado.pull_request.updated",
      "description": "Emitted when an Azure DevOps pull request is created, updated, commented on, voted on, or merged.",
      "delivery": ["poll", "push"],
      "inputSchema": {
        "type": "object",
        "properties": {
          "projectId": { "type": "string", "minLength": 1 },
          "repositoryId": { "type": "string", "minLength": 1 },
          "pullRequestId": { "type": "integer", "exclusiveMinimum": 0 },
          "status": { "type": "string", "minLength": 1 }
        },
        "additionalProperties": false
      },
      "payloadSchema": {
        "type": "object",
        "required": ["pullRequestId", "action"]
      }
    }
  ]
}
```

**Error Cases**

- `AzureDevOpsValidationError` (`isError: true` tool result): Calling this tool when excluded or disabled under `entra-obo` returns `Validation Error: Tool 'list_event_types' is disabled by server configuration`.

**Example**

```json
{}
```

### `poll_events`

Poll buffered Azure DevOps events using SEP-3415 cursor semantics (`v1:<8-hex-epoch>:<seq>`). Omit `cursor` or pass `cursor: null` on the first call to bootstrap at the current head, then supply the returned `cursor` on subsequent calls.

- **Access**: Read-only, local-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
- **Compatibility**: Azure DevOps Services and Azure DevOps Server. Disabled under `entra-obo`.

**Parameters**

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | Yes | Canonical SEP-3415 event type: `"ado.pull_request.updated"`, `"ado.pull_request.checks_changed"`, `"ado.pipeline.run_state_changed"`, `"ado.work_item.updated"`, or `"ado.git.pushed"`. |
| `arguments` | Record<string, unknown> | No | Event-specific strict filter object. Defaults to `{}`. The server accepts only keys defined for `name`. |
| `cursor` | string \| null | No | Opaque cursor (`v1:<8-hex-epoch>:<seq>`) from a prior call, or `null` to bootstrap at the stream head. Defaults to `null`. Evicted cursors or mismatched boot epochs return `truncated: true` with a fresh cursor. |
| `maxEvents` | integer | No | Maximum number of matching events to return (`1` to `200`). Defaults to `50`. |

**Response**

Returns `{ resultType, events, cursor, truncated, hasMore, nextPollMs }`. The default `nextPollMs` is `15000` ms and increases automatically during Azure DevOps rate-limit backoff:

```json
{
  "resultType": "complete",
  "events": [
    {
      "eventId": "evt-001",
      "name": "ado.pull_request.updated",
      "timestamp": "2026-11-10T14:22:00.000Z",
      "data": {
        "organization": "myorg",
        "project": "MyProject",
        "repository": "MyRepo",
        "pullRequestId": 42,
        "action": "updated",
        "status": "active",
        "title": "Fix retry backoff"
      }
    }
  ],
  "cursor": "v1:4f9a1c2e:18",
  "truncated": false,
  "hasMore": false,
  "nextPollMs": 15000
}
```

**Error Cases**

- `AzureDevOpsValidationError` (`isError: true` tool result): Calling this tool when excluded or disabled under `entra-obo` returns `Validation Error: Tool 'poll_events' is disabled by server configuration`.
- `ZodError` (`isError: true` tool result): Passing an unknown `name` or out-of-range `maxEvents` fails schema validation and returns formatted `Error: [...]` text.
- `EventsProtocolError` (`isError: true` tool result): Unknown filter keys, invalid value types in `arguments`, or malformed `cursor` strings return `Error: ...` text. They do not throw a JSON-RPC protocol error.

**Example**

```json
{
  "name": "ado.pull_request.updated",
  "arguments": {
    "projectId": "MyProject",
    "pullRequestId": 42
  },
  "cursor": null,
  "maxEvents": 50
}
```

## SEP-3415 Protocol Methods

When at least one tool from the `events` toolset is active, the MCP server advertises the `io.modelcontextprotocol/events` capability (`{ "listChanged": false }`). It exposes five JSON-RPC methods in `src/server.ts`:

| JSON-RPC Method | Status | Request Params | Response or Error Behavior |
| --- | --- | --- | --- |
| `events/list` | Supported | Optional empty object | Returns `{ resultType: "complete", events }` with all five canonical event descriptors. |
| `events/poll` | Supported | `{ name, arguments?, cursor?, maxEvents? }` | Returns `{ resultType, events, cursor, truncated, hasMore, nextPollMs }` using the same cursor semantics as `poll_events`. |
| `events/stream` | Supported | `{ name, arguments?, cursor?, heartbeatMs? }` | Opens a long-lived push stream. Clamps `heartbeatMs` to `5000`..`60000` ms (default `30000`). Sends `notifications/events/active`, replays retained events after `cursor` with zero drops, forwards live `notifications/events/event`, and emits periodic `notifications/events/heartbeat`. Resolves `{ resultType: "complete", reason: "closed" }` on abort or shutdown. |
| `events/subscribe` | Unsupported (`-32026`) | Any | Returns JSON-RPC error `-32026` (`Unsupported`) because outbound webhook delivery is disabled. |
| `events/unsubscribe` | Unsupported (`-32026`) | Any | Returns JSON-RPC error `-32026` (`Unsupported`) because outbound webhook delivery is disabled. |

Protocol error codes and stream quota limits:

- Unlike `list_event_types` and `poll_events` (which invoke `tools/call` and return `isError: true` tool results), the five `events/*` JSON-RPC methods throw JSON-RPC `McpError` protocol errors.
- `events/poll` and `events/stream` throw JSON-RPC `-32023` (`NotFound`) for an unknown event `name`. They throw `-32602` (`InvalidParams`) for unknown filter keys, invalid filter types, out-of-range `maxEvents`, or a malformed `cursor`.
- `events/stream` enforces at most `20` concurrent streams per session and `100` concurrent streams server-wide. Exceeding either cap throws JSON-RPC `-32025` (`ResourceExhausted`).
- When the `events` toolset is disabled (including under `entra-obo`), calling any of the five `events/*` methods throws MCP `InvalidRequest` (`-32600`) with message `Events functionality is disabled because the 'events' toolset is not enabled`.
- For MCP resource subscriptions (`resources/subscribe`, `resources/unsubscribe`) and `ado://` event feed URIs backed by the same `EventEngine`, see [Resource URIs](./resources.md).
