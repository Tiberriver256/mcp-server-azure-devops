# Streamable HTTP and Docker Deployment Runbook

<!-- doc-meta: mode=how-to, audience=OPS -->

Build, harden, expose, monitor, and troubleshoot `@tiberriver256/mcp-server-azure-devops` as a Model Context Protocol (MCP) server over Streamable HTTP and Docker.

## Container Deployment with Docker

The repository `Dockerfile` uses a multi-stage `node:24-slim` build, drops privileges to `USER node`, exposes port `3000`, and registers a `HEALTHCHECK` against `http://127.0.0.1:3000/healthz` every 30 seconds.

Because the image sets `AZURE_DEVOPS_TRANSPORT=http`, `AZURE_DEVOPS_HTTP_HOST=0.0.0.0`, and `AZURE_DEVOPS_HTTP_PORT=3000`, the container refuses to start unless you supply `AZURE_DEVOPS_HTTP_AUTH_TOKEN`, configure `AZURE_DEVOPS_AUTH_METHOD=entra-obo`, or explicitly set `AZURE_DEVOPS_ALLOW_UNAUTHENTICATED=true`.

### Build and Run with Shared Bearer Auth

Store `AZURE_DEVOPS_PAT` and `AZURE_DEVOPS_HTTP_AUTH_TOKEN` in a restricted `--env-file` (mode `0600`) or your orchestrator's secret store. Avoid inline `docker run -e` secret flags in production because secrets appear in shell history and host `ps` output.

1. Build the production container image from the repository root:

```bash
docker build -t mcp-server-azure-devops .
```

2. Create a `0600` environment file (`ado-mcp.env`) containing your secrets:

```dotenv
AZURE_DEVOPS_PAT=<YOUR_PAT>
AZURE_DEVOPS_HTTP_AUTH_TOKEN=<SHARED_MCP_TOKEN>
```

3. Run the container with `--env-file`, your public hostname, and your exact reverse-proxy address:

Set `AZURE_DEVOPS_TRUSTED_PROXIES` to your exact reverse-proxy IP or narrowest ingress Classless Inter-Domain Routing (CIDR) range. Single-host Docker bridge proxies typically appear as the bridge gateway IP (for example `172.17.0.1/32`). Managed ingress controllers use their narrow ingress subnet.

```bash
chmod 600 ado-mcp.env
docker run -d \
  --name ado-mcp \
  -p 127.0.0.1:3000:3000 \
  --env-file ado-mcp.env \
  -e AZURE_DEVOPS_ORG_URL="https://dev.azure.com/<YOUR_ORG>" \
  -e AZURE_DEVOPS_AUTH_METHOD="pat" \
  -e AZURE_DEVOPS_ALLOWED_HOSTS="<PUBLIC_HOSTNAME>" \
  -e AZURE_DEVOPS_TRUSTED_PROXIES="<PROXY_IP_OR_CIDR>" \
  mcp-server-azure-devops
```

### Run Stateless HTTP with Microsoft Entra ID On-Behalf-Of (`entra-obo`)

Use stateless mode with Microsoft Entra ID On-Behalf-Of (OBO) (`entra-obo`) for multi-user deployments. Place the container behind Transport Layer Security (TLS) ingress, such as Azure Container Apps (typically `100.100.0.0/16`):

```bash
docker run -d \
  --name ado-mcp-obo \
  -p 127.0.0.1:3000:3000 \
  -e AZURE_DEVOPS_ORG_URL="https://dev.azure.com/<YOUR_ORG>" \
  -e AZURE_DEVOPS_AUTH_METHOD="entra-obo" \
  -e AZURE_DEVOPS_HTTP_MODE="stateless" \
  -e AZURE_DEVOPS_ALLOWED_HOSTS="<PUBLIC_HOSTNAME>" \
  -e AZURE_DEVOPS_TRUSTED_PROXIES="<PROXY_IP_OR_CIDR>" \
  -e AZURE_DEVOPS_OBO_TENANT_ID="<TENANT_GUID>" \
  -e AZURE_DEVOPS_OBO_CLIENT_ID="<SERVER_CLIENT_ID>" \
  -e AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID="<MANAGED_IDENTITY_CLIENT_ID>" \
  mcp-server-azure-devops
```

See the [Authentication Guide](../authentication.md#method-4-microsoft-entra-id-on-behalf-of-entra-obo) for Microsoft Entra ID app registration steps and [Environment Examples](../examples/entra-obo-http.env) for a `.env` template.

## Streamable HTTP Modes

| Mode | Flag Value | Supported Methods on `/mcp` | Concurrency and Lifecycle | Best Fit |
| --- | --- | --- | --- | --- |
| Stateful (default) | `--http-mode stateful` | `POST`, `GET`, `DELETE` | Up to `100` active sessions with `Mcp-Session-Id`, `30`-minute idle reaper, `10`-second graceful drain | Single-replica deployments using Server-Sent Events (SSE) streams or `resources/subscribe` |
| Stateless | `--http-mode stateless` | `POST` only (`GET` and `DELETE` return `405`) | Fresh isolated server per request, up to `100` concurrent in-flight requests | Multi-replica horizontal scaling and required for `entra-obo` |

Pass `--enable-json-response` (`AZURE_DEVOPS_HTTP_JSON_RESPONSE=true`) to return `application/json` responses instead of SSE when the client supports direct JSON replies.

## HTTP Endpoints Reference

All routes validate `Host` and `Origin` headers before reading request bodies. The MCP endpoint path defaults to `/mcp`, and you can change it with `--http-path`.

| Method and Path | Purpose | Authentication | Response Summary |
| --- | --- | --- | --- |
| `POST /mcp` | JSON-RPC MCP requests (`initialize`, `tools/list`, `tools/call`, `resources/*`, `events/*`) requiring `Content-Type: application/json` | Shared token, per-request Personal Access Token (PAT), or Microsoft Entra ID OBO | JSON-RPC response or SSE stream |
| `GET /mcp` | Open SSE notification stream for an active stateful session | Same as `POST /mcp` plus `Mcp-Session-Id` | SSE stream in stateful mode or HTTP `405` in stateless mode |
| `DELETE /mcp` | Close an active stateful session and free resources | Same as `POST /mcp` plus `Mcp-Session-Id` | Session closed in stateful mode or HTTP `405` in stateless mode |
| `GET /healthz` | Liveness probe | None (rate-limited separately) | HTTP `200` `{"status":"ok","version":"..."}` (or `{"status":"ok"}` in `entra-obo` mode) |
| `GET /readyz` | Readiness probe | None (rate-limited separately) | HTTP `200` `{"status":"ready","mode":"...","activeSessions":0}` (or `{"status":"ready"}` in `entra-obo` mode). Returns HTTP `503` with `status: "draining"` on shutdown. |
| `GET /.well-known/oauth-protected-resource` | RFC 9728 OAuth Protected Resource Metadata (also served at `/.well-known/oauth-protected-resource<httpPath>`) | None (uses health rate-limit bucket) | HTTP `200` with `resource`, `authorization_servers`, `scopes_supported`, and `bearer_methods_supported` in `entra-obo` mode, HTTP `405` on non-`GET`, or HTTP `404` when `entra-obo` is disabled |
| `POST /webhooks/ado` | Ingest Azure DevOps Service Hook webhooks | Webhook secret header | HTTP `200` when enabled or HTTP `404` when `--webhook-secret` is unset or in `entra-obo` mode |

> **Kubernetes and orchestrator probe warning:** `GET /healthz` and `GET /readyz` enforce the same `Host` allowlist check as `/mcp`. Kubernetes kubelet HTTP probes send `Host: <pod-ip>:3000` by default, which returns HTTP `403` and restarts pods. Configure probe `httpHeaders` with `Host: localhost` (or `127.0.0.1`) so health checks pass.

## Authentication Options for HTTP

- **Shared token (`--http-auth-token` / `AZURE_DEVOPS_HTTP_AUTH_TOKEN`):** Verified in constant time against `Authorization: Bearer <token>` or `X-API-Key: <token>`.
- **Per-request PAT (`--allow-per-request-pat` / `AZURE_DEVOPS_ALLOW_PER_REQUEST_PAT=true`):** Reads `X-Azure-DevOps-PAT` per request or session. When started in `pat` mode without a global `AZURE_DEVOPS_PAT`, requests without `X-Azure-DevOps-PAT` fail closed with HTTP `401`. Stateful sessions bind the SHA-256 digest of the PAT and reject mismatched PATs with HTTP `401`. This flag alone does not satisfy the non-loopback startup gate. Pair it with `--http-auth-token` or explicit `--allow-unauthenticated` when binding to `0.0.0.0` in Docker.
- **Microsoft Entra ID On-Behalf-Of (`AZURE_DEVOPS_AUTH_METHOD=entra-obo`):** Requires `--http-mode stateless`, rejects `--http-auth-token` and `--allow-per-request-pat`, and disables `list_event_types`, `poll_events`, and `/webhooks/ado`. Serves Request for Comments (RFC) 9728 metadata at `GET /.well-known/oauth-protected-resource` (and `/.well-known/oauth-protected-resource<httpPath>`) and appends `resource_metadata` to HTTP `401` `WWW-Authenticate` Bearer challenges. The metadata origin honors `X-Forwarded-Proto` only when the immediate peer matches `--trusted-proxies`. Upstream Microsoft Entra ID JSON Web Key Set (JWKS) or OBO exchange outages return HTTP `502 Bad Gateway` without incrementing the auth-failure lockout counter.

## Fail-Closed Security Invariants

The HTTP transport enforces five fail-closed defaults at startup and per request:

- **Loopback bind default:** The server binds to `127.0.0.1` by default so accidental network exposure does not happen.
- **Prompt-injection Spotlighting enabled by default:** `AZURE_DEVOPS_SPOTLIGHTING` defaults to `true` and wraps every tool text result in per-call 128-bit cryptographic nonces.
- **Non-loopback authentication gate:** Binding to a non-loopback host (`0.0.0.0`, `::`, or a local network address) fails startup unless you configure `--http-auth-token`, `entra-obo`, or explicit `--allow-unauthenticated`. Non-loopback binds also log a plaintext HTTP warning because you must terminate TLS at a reverse proxy.
- **DNS rebinding protection (`Host` and `Origin`):** The server validates the port-agnostic `Host` header and optional `Origin` header before reading bodies. It rejects requests with HTTP `403` unless they match loopback defaults (`127.0.0.1`, `localhost`, `::1`) or your `--allowed-hosts` and `--allowed-origins` allowlists.
- **Filesystem tool lockout (`HTTP_LOCKED_OUT_TOOLS`):** The server disables `create_work_item_attachment` and `get_work_item_attachment` on every HTTP request to block container or host filesystem access.

## Reverse Proxy, TLS, and `--trusted-proxies`

Terminate TLS at your reverse proxy or ingress controller, such as Nginx, Envoy, Kubernetes Ingress, or Azure Container Apps. Forward traffic to the container over your private network.

Configure your reverse proxy with these two settings for Streamable HTTP:

- **Forward the public `Host` header:** Preserve the external hostname that matches `--allowed-hosts` (`AZURE_DEVOPS_ALLOWED_HOSTS`) so `validateHostAndOrigin` accepts proxied requests.
- **Disable response buffering for SSE:** Turn off proxy buffering (such as `proxy_buffering off` in Nginx) so stateful `GET /mcp` and SSE `POST /mcp` responses stream immediately.

Always set `--trusted-proxies` (`AZURE_DEVOPS_TRUSTED_PROXIES`) to exact proxy IP addresses or IPv4 and IPv6 CIDR ranges behind ingress.

> **Shared-lockout warning:** If you omit `--trusted-proxies`, the server ignores `X-Forwarded-For` and keys every rate limiter on the proxy's socket IP. One client triggering 20 authentication failures per minute then locks out all users behind that proxy with HTTP `429`.

How `--trusted-proxies` resolves client keys:

- When the immediate socket peer is not in `--trusted-proxies`, the server ignores `X-Forwarded-For` and uses `req.socket.remoteAddress`.
- When the socket peer matches an IP or CIDR in `--trusted-proxies`, the server walks `X-Forwarded-For` right to left and selects the rightmost untrusted IP.
- Keep the CIDR list narrow because any host inside a trusted CIDR can choose its own `X-Forwarded-For` value. On Azure Container Apps, ingress proxies typically originate from `100.100.0.0/16`. In `entra-obo` mode, `AZURE_DEVOPS_LOG_LEVEL=debug` logs `MCP auth failure: client key=<ip> peer=<ip>` on failed auth attempts. For shared-token (`--http-auth-token`) or webhook deployments, check your reverse-proxy access logs or container peer IP directly.

## Rate Limits and Body Size Caps

All rate limiters use bounded-memory 60-second sliding windows that track at most `1,024` distinct client IP keys per limiter. Exceeding any cap returns HTTP `429` with a `Retry-After` header.

| Resource or Limit | Default Cap | Exceeded Response |
| --- | --- | --- |
| MCP endpoint requests (`/mcp`) | `600` requests per minute per client IP | HTTP `429` with `Retry-After` |
| Health probes (`/healthz`, `/readyz`) | `600` requests per minute per client IP (separate bucket) | HTTP `429` with `Retry-After` |
| Webhook ingestion (`/webhooks/ado`) | `120` requests per minute per client IP | HTTP `429` with `Retry-After` |
| MCP authentication failures | `20` failed attempts per minute per client IP | HTTP `429` with `Retry-After` |
| Webhook authentication failures | `20` failed attempts per minute per client IP | HTTP `429` with `Retry-After` |
| MCP request body cap | `4 MiB` (`4,194,304` bytes) | HTTP `413 Payload Too Large` |
| Webhook request body cap | `256 KiB` (`262,144` bytes) | HTTP `413 Payload Too Large` |

## Azure DevOps Service Hook Webhooks (`/webhooks/ado`)

`POST /webhooks/ado` returns HTTP `404` unless `--webhook-secret` (`AZURE_DEVOPS_WEBHOOK_SECRET`) is set and authentication is not `entra-obo`. Requests must use `POST` (`405` otherwise) and `Content-Type: application/json` (`415` otherwise).

### Supported Webhook Authentication Headers

The endpoint verifies one of three authentication mechanisms in constant time:

| Mechanism | Header Format | Notes |
| --- | --- | --- |
| Custom shared secret header | `X-ADO-Webhook-Secret: <secret>` | Exact constant-time match against `AZURE_DEVOPS_WEBHOOK_SECRET` |
| HTTP Basic authentication | `Authorization: Basic <base64(user:secret)>` | Native Azure DevOps Service Hook Basic Auth (validates the password portion) |
| Hash-based Message Authentication Code with SHA-256 (HMAC-SHA256) | `X-Webhook-Signature-256: sha256=<hex>` | HMAC-SHA256 digest computed over the exact raw request body bytes |

### Normalized Event Types

| Azure DevOps Service Hook Event | Normalized MCP Event Name |
| --- | --- |
| `git.push` | `ado.git.pushed` |
| `git.pullrequest.*`, `ms.vss-code.git-pullrequest-comment-event` | `ado.pull_request.updated` |
| `build.complete`, `ms.vss-pipelines.run-state-changed-event`, `ms.vss-pipelines.stage-state-changed-event` | `ado.pipeline.run_state_changed` |
| `workitem.created`, `workitem.updated`, `workitem.commented`, `workitem.deleted`, `workitem.restored` | `ado.work_item.updated` |

`POST /webhooks/ado` returns HTTP `200` with one of three JSON bodies:

- Test payloads: `{"ok":true,"kind":"test"}`
- Accepted events: `{"ok":true,"kind":"event","cursor":"<cursor>","event":"<canonical-event-name>"}`
- Unmapped or ignored events: `{"ok":true,"kind":"ignored","reason":"<reason>"}`

## Verify Your Deployment

1. Check the liveness probe:

```bash
curl -sS http://127.0.0.1:3000/healthz
```

Expected output in non-`entra-obo` mode (`entra-obo` returns `{"status":"ok"}`):

```json
{"status":"ok","version":"0.2.1"}
```

2. Check the readiness probe:

```bash
curl -sS http://127.0.0.1:3000/readyz
```

Expected output in non-`entra-obo` mode (`entra-obo` returns `{"status":"ready"}`):

```json
{"status":"ready","mode":"stateful","activeSessions":0}
```

3. Verify the MCP endpoint responds to an authenticated `initialize` call:

```bash
curl -i -sS -X POST http://127.0.0.1:3000/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer <SHARED_MCP_TOKEN>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}'
```

Confirm the response returns HTTP `200` with server info `"name":"azure-devops-mcp"`.

For `entra-obo` deployments, send a caller Microsoft Entra ID bearer token instead of `<SHARED_MCP_TOKEN>`, and follow [Verify Per-User Identity (`entra-obo`)](../authentication.md#verify-per-user-identity-entra-obo).

## Troubleshooting

### Refusal to Bind Non-Loopback Host at Startup

- **Symptom:** Container exits on startup with `Refusing to bind Streamable HTTP server to non-loopback host "0.0.0.0" without authentication`.
- **Cause:** `Dockerfile` sets `AZURE_DEVOPS_HTTP_HOST=0.0.0.0`, and your container environment provides no `--http-auth-token`, `entra-obo`, or `--allow-unauthenticated` setting.
- **Verification:** Check container startup logs:

```bash
docker logs ado-mcp
```

- **Fix:** Set `AZURE_DEVOPS_HTTP_AUTH_TOKEN=<SHARED_MCP_TOKEN>` or configure `AZURE_DEVOPS_AUTH_METHOD=entra-obo` with stateless mode.

### HTTP `403` Forbidden Host or Origin Behind Ingress

- **Symptom:** Requests through a reverse proxy return HTTP `403` with `Forbidden: Host "<hostname>" is not in the allowed hosts list` or an Origin error.
- **Cause:** DNS rebinding protection allows loopback hosts and origins only unless you allowlist your public domain.
- **Verification:** Inspect the `Host` and `Origin` headers forwarded by your proxy, or send a local probe with your public hostname:

```bash
curl -i -H "Host: <PUBLIC_HOSTNAME>" http://127.0.0.1:3000/healthz
```

- **Fix:** Add your public hostname to `--allowed-hosts` (`AZURE_DEVOPS_ALLOWED_HOSTS`) and any browser origin to `--allowed-origins` (`AZURE_DEVOPS_ALLOWED_ORIGINS`).

### HTTP `429` Shared Auth-Failure Lockout Behind Reverse Proxy

- **Symptom:** Multiple unrelated users receive HTTP `429` with `Too Many Requests: authentication failure limit reached` at the same time.
- **Cause:** `--trusted-proxies` is unset or does not cover the ingress IP range, so every caller shares the proxy's 20-failures-per-minute lockout bucket.
- **Verification:** In `entra-obo` mode with `AZURE_DEVOPS_LOG_LEVEL=debug`, inspect `client key` and `peer` entries in container `stderr`. For shared-token (`--http-auth-token`) deployments, check the proxy peer address in your ingress logs or inspect `AZURE_DEVOPS_TRUSTED_PROXIES`:

```bash
docker logs ado-mcp-obo 2>&1 | grep "MCP auth failure:"
docker exec ado-mcp sh -c 'printf "AZURE_DEVOPS_TRUSTED_PROXIES=%s\n" "${AZURE_DEVOPS_TRUSTED_PROXIES:-unset}"'
```

- **Fix:** Set `AZURE_DEVOPS_TRUSTED_PROXIES` to the exact proxy IPs or narrowest ingress CIDR range (for example `100.100.0.0/16` on Azure Container Apps).

### HTTP `404` on `POST /webhooks/ado`

- **Symptom:** Azure DevOps Service Hook deliveries receive HTTP `404` `{"error":"Not Found"}`.
- **Cause:** `AZURE_DEVOPS_WEBHOOK_SECRET` is unset, or the server is running in `entra-obo` mode where the server disables webhooks.
- **Verification:** Check whether `AZURE_DEVOPS_WEBHOOK_SECRET` is set without printing its value, and confirm `AZURE_DEVOPS_AUTH_METHOD` is not `entra-obo`:

```bash
docker exec ado-mcp sh -c 'printf "AZURE_DEVOPS_AUTH_METHOD=%s\nAZURE_DEVOPS_WEBHOOK_SECRET=%s\n" "${AZURE_DEVOPS_AUTH_METHOD:-unset}" "${AZURE_DEVOPS_WEBHOOK_SECRET:+set}"'
```

- **Fix:** Set `AZURE_DEVOPS_WEBHOOK_SECRET=<WEBHOOK_SECRET>` on a non-`entra-obo` deployment and configure the matching header in Azure DevOps Service Hooks.

### Startup Error or HTTP `405` with `entra-obo`

- **Symptom:** Startup fails with `Per-user (entra-obo) authentication requires --http-mode stateless`, or a client receives HTTP `405 Method not allowed in stateless mode` on `GET /mcp`.
- **Cause:** `entra-obo` requires stateless HTTP (`POST /mcp` only) so user tokens are never pinned across requests in a stateful session.
- **Verification:** Confirm `AZURE_DEVOPS_HTTP_MODE` is `stateless` and check that `/readyz` reports ready:

```bash
docker exec ado-mcp-obo sh -c 'printf "AZURE_DEVOPS_AUTH_METHOD=%s\nAZURE_DEVOPS_HTTP_MODE=%s\n" "${AZURE_DEVOPS_AUTH_METHOD:-unset}" "${AZURE_DEVOPS_HTTP_MODE:-unset}"'
curl -sS http://127.0.0.1:3000/readyz
```

- **Fix:** Pass `--transport http --http-mode stateless` (or `AZURE_DEVOPS_HTTP_MODE=stateless`) and remove any `--http-auth-token` or `--allow-per-request-pat` flags. Configure your MCP client to send `POST /mcp` requests without opening a long-lived `GET /mcp` SSE stream.
