# Authentication Guide

<!-- doc-meta: mode=how-to, audience=USER, OPS -->

Select, configure, verify, and troubleshoot all four authentication methods supported by the Model Context Protocol (MCP) server `@tiberriver256/mcp-server-azure-devops`.

## Fastest Setup (`init` and `doctor`)

Run the guided wizard to compute least-privilege Personal Access Token (PAT) scopes, print the token URL, test connectivity, and write `ado-mcp.env` (mode `0600`):

```bash
npx -y @tiberriver256/mcp-server-azure-devops init
```

Diagnose an existing configuration file or environment at any time with `doctor`:

```bash
npx -y @tiberriver256/mcp-server-azure-devops doctor --config ~/.config/ado-mcp/ado-mcp.env
```

## Authentication Method Comparison

Azure DevOps Server (on-premises) supports `pat` authentication only. Azure DevOps Services (cloud) supports all four methods.

| Method | `AZURE_DEVOPS_AUTH_METHOD` | Azure DevOps Services | Azure DevOps Server | Transport | Primary Use Case |
| --- | --- | --- | --- | --- | --- |
| Personal Access Token (PAT) | `pat` | Supported | Supported | `stdio`, `http` | On-premises Server and quick local setup |
| Azure Identity | `azure-identity` (default) | Supported | Not supported | `stdio`, `http` | Cloud local dev, service principals, and Managed Identity |
| Azure CLI | `azure-cli` | Supported | Not supported | `stdio`, `http` | Local Cloud development using `az login` |
| Microsoft Entra ID On-Behalf-Of (OBO) | `entra-obo` | Supported | Not supported | Stateless `http` only | Multi-user shared HTTP deployments where each call runs as the caller |

Ready-to-copy `.env` templates for all four methods live in [Environment Examples](./examples/README.md). For every environment variable and CLI flag, see the [Configuration Reference](./configuration.md).

## Method 1: Personal Access Token (`pat`)

**Compatibility:** Azure DevOps Services (Cloud) and Azure DevOps Server (On-Premises).

### Create a Least-Privilege PAT

1. Open `https://dev.azure.com/<YOUR_ORG>/_usersSettings/tokens` or your Server collection **Personal access tokens** page.
2. Select **New Token**.
3. Enter a descriptive name.
4. Set the shortest practical expiration date.
5. Choose **Custom defined** scopes, select **Show all scopes** if needed, and enable only permissions for your toolsets.
6. Select **Create**.
7. Copy the token into a password manager or secret store.

| Toolset Area | Minimum Read Scope | Write Scope |
| --- | --- | --- |
| Repositories and Pull Requests | **Code (Read)** | **Code (Read & Write)** |
| Work Items, Sprints, Backlogs, Capacity, and Project Details | **Work Items (Read)** | **Work Items (Read & Write)** |
| Pipelines and Builds | **Build (Read)** | **Build (Read & Execute)** |
| Projects, Teams, PR Checks, and Wiki Creation | **Project and Team (Read)** | None |
| Pull Request Reviewer and Team Member Resolution | **Identity (Read)** | None |
| User Profile and Organizations (Cloud) | **User Profile (Read)** | None |
| Wikis | **Wiki (Read)** | **Wiki (Read & Write)** |
| Test Plans and Build Test Results | **Test Management (Read)** | **Test Management (Read & Write)** |
| Open Data Protocol (OData) Analytics | **Analytics (Read)** | None |

The `work` toolset needs **Work Items (Read & Write)** for `reorder_backlog_work_items`, `update_team_capacity`, `create_iteration`, and `assign_iteration`. It adds **Identity (Read)** only when write tools are enabled, because `update_team_capacity` resolves an email or display name in `teamMemberId`. Read-only mode needs only **Work Items (Read)**.

The `work-items` toolset also needs **Code (Read)** for `list_work_items_for_artifact` and `link_work_item_to_pr`. Both tools resolve repository names to project and repository Globally Unique Identifiers (GUIDs) through the Git API. Pass `projectGuid` and `repositoryGuid` to `link_work_item_to_pr` to skip that lookup.

The `pipelines` toolset adds **Code (Read)** only when write tools are enabled, because `create_pipeline` resolves non-UUID Azure DevOps Git repository names through the Git API. Read-only mode needs only **Build (Read)** and **Test Management (Read)**.

Select **Show all scopes** at the bottom of the Azure DevOps PAT form to reveal **Identity (Read)**, **User Profile (Read)**, **Wiki**, and **Analytics (Read)**.

### Configure PAT Authentication

For Azure DevOps Services:

```dotenv
AZURE_DEVOPS_AUTH_METHOD=pat
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG>
AZURE_DEVOPS_PAT=<YOUR_PAT>
AZURE_DEVOPS_DEFAULT_PROJECT=<YOUR_PROJECT>
```

For Azure DevOps Server (on-premises), enter your collection URL. Also set `AZURE_DEVOPS_API_VERSION` to match your release (`7.0` for Server 2022, `6.0` for 2020, or `5.0` for 2019):

```dotenv
AZURE_DEVOPS_AUTH_METHOD=pat
AZURE_DEVOPS_ORG_URL=https://ado.corp:8080/tfs/DefaultCollection
AZURE_DEVOPS_PAT=<YOUR_PAT>
AZURE_DEVOPS_API_VERSION=7.0
AZURE_DEVOPS_DEFAULT_PROJECT=<YOUR_PROJECT>
```

## Method 2: Azure Identity (`azure-identity`)

**Compatibility:** Azure DevOps Services (Cloud) only.

`azure-identity` is the default method when you omit `AZURE_DEVOPS_AUTH_METHOD`. It lazy-loads `@azure/identity`, acquires tokens for the Azure DevOps resource (`499b84ac-1321-427f-aa17-267ca6975798/.default`), caches the token per session, and refreshes it 5 minutes before expiry.

`azure-identity` builds a scoped `ChainedTokenCredential` that tries credential sources in this order until one succeeds:

1. Environment variables (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, or certificate credentials) when set.
2. Workload Identity (`AZURE_FEDERATED_TOKEN_FILE`) when set.
3. Managed Identity ahead of developer tools when Azure-hosted environment variables (`IDENTITY_ENDPOINT`, `MSI_ENDPOINT`, or `IMDS_ENDPOINT`) are set.
4. Azure CLI (`az login`), Azure Developer CLI (`azd`), and Azure PowerShell credentials.
5. Bounded Instance Metadata Service (IMDS) Managed Identity fallback for Azure Virtual Machines without host environment variables.

Set `AZURE_TOKEN_CREDENTIALS` (`dev`, `prod`, or a specific `@azure/identity` credential name) to restrict the chain explicitly.

### Option A: Local Development via Azure CLI

1. Install the Azure CLI from [Microsoft Learn Azure CLI installation](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli).
2. Run `az login` and sign in with an account that has access to your organization.
3. Configure your `.env` file or MCP client environment:

```dotenv
AZURE_DEVOPS_AUTH_METHOD=azure-identity
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG>
AZURE_DEVOPS_DEFAULT_PROJECT=<YOUR_PROJECT>
```

### Option B: Service Principal (Continuous Integration and Automation)

1. Create a Microsoft Entra ID service principal with `az ad sp create-for-rbac --name "AzureDevOpsMcpServer"`.
2. Add that service principal as a user in your Azure DevOps organization with least-privilege project access.
3. Provide the service principal environment variables:

```dotenv
AZURE_DEVOPS_AUTH_METHOD=azure-identity
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG>
AZURE_DEVOPS_DEFAULT_PROJECT=<YOUR_PROJECT>
AZURE_TENANT_ID=<TENANT_GUID>
AZURE_CLIENT_ID=<CLIENT_GUID>
AZURE_CLIENT_SECRET=<CLIENT_SECRET>
```

### Option C: Managed Identity (Azure-Hosted Services)

1. Enable a system-assigned or user-assigned Managed Identity on your Azure resource.
2. Add the Managed Identity to your Azure DevOps organization and assign project permissions.
3. Set `AZURE_DEVOPS_AUTH_METHOD=azure-identity` and `AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG>` with no secret variables.

## Method 3: Azure CLI (`azure-cli`)

**Compatibility:** Azure DevOps Services (Cloud) only.

`azure-cli` uses `AzureCliCredential` directly, skipping environment and managed identity probes.

1. Install the Azure CLI from [Microsoft Learn Azure CLI installation](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli).
2. Run `az login` in your terminal.
3. Set `AZURE_DEVOPS_AUTH_METHOD=azure-cli` and `AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG>`.

```dotenv
AZURE_DEVOPS_AUTH_METHOD=azure-cli
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG>
AZURE_DEVOPS_DEFAULT_PROJECT=<YOUR_PROJECT>
```

## Method 4: Microsoft Entra ID On-Behalf-Of (`entra-obo`)

**Compatibility:** Azure DevOps Services (Cloud) over stateless Streamable HTTP only.

Methods 1 through 3 give the server one shared identity. `entra-obo` makes every HTTP request run as the signed-in caller so Azure DevOps enforces the caller's permissions and records the caller in work item history.

The request flow runs in three stages:

1. The MCP client sends the user's Microsoft Entra ID access token in `Authorization: Bearer <token>`.
2. The server validates the signature against tenant JSON Web Key Set (JWKS) keys, issuer, audience, expiry, and `Mcp.Invoke`.
3. The server exchanges the token on behalf of the user for an Azure DevOps token before any MCP tool runs.

Missing or invalid tokens return HTTP `401` with a `WWW-Authenticate` Bearer challenge that includes `resource_metadata="<origin>/.well-known/oauth-protected-resource"`. Missing admin consent returns HTTP `403`. Conditional Access or Multi-Factor Authentication (MFA) step-up returns HTTP `401` with an `insufficient_claims` challenge. Upstream JWKS or OBO outages return HTTP `502` without incrementing the auth-failure lockout counter.

When `entra-obo` is active, the HTTP transport serves Request for Comments (RFC) 9728 OAuth Protected Resource Metadata on `GET /.well-known/oauth-protected-resource` and `GET /.well-known/oauth-protected-resource<httpPath>`. Each endpoint returns JSON with `resource`, `authorization_servers`, `scopes_supported`, and `bearer_methods_supported: ["header"]`. Both routes enforce `Host` and `Origin` checks plus rate limiting, and they return HTTP `404` when `entra-obo` is disabled.

Startup enforces these constraints automatically:

- You must run `--transport http --http-mode stateless` because stateful sessions would pin expired user tokens.
- You cannot combine `entra-obo` with `--http-auth-token` or `--allow-per-request-pat`.
- The server disables `list_event_types`, `poll_events`, and `POST /webhooks/ado` because the shared event buffer is not user-scoped.

### Register the Microsoft Entra ID Applications

Configure the **server app registration** (this MCP server):

1. Create a single-tenant app registration in Microsoft Entra ID.
2. Open **Expose an API**.
3. Set the Application ID URI to `api://<SERVER_CLIENT_ID>`.
4. Add the delegated scope `Mcp.Invoke`.
5. Open **API permissions**.
6. Add the **Azure DevOps** (`499b84ac-1321-427f-aa17-267ca6975798`) delegated permission `user_impersonation`.
7. Select **Grant admin consent**.
8. Configure exactly one credential on the app registration in order of preference.

Choose one of these three credentials:

- **Federated credential with user-assigned Managed Identity (recommended):** Set `AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID` so no secret needs rotation.
- **Certificate:** Set `AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH` to a Privacy-Enhanced Mail (PEM) file containing the certificate and private key.
- **Client secret (development only):** Set `AZURE_DEVOPS_OBO_CLIENT_SECRET`.

Configure the **client app registration** (for example, Copilot Studio):

1. Create a single-tenant app registration with a client secret.
2. Open **API permissions**.
3. Add the server app's delegated `Mcp.Invoke` permission.
4. Select **Grant admin consent**.
5. Register the Web redirect URI provided by your MCP client.

### Start the Server and Connect Copilot Studio

```bash
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG> \
AZURE_DEVOPS_AUTH_METHOD=entra-obo \
AZURE_DEVOPS_OBO_TENANT_ID=<TENANT_GUID> \
AZURE_DEVOPS_OBO_CLIENT_ID=<SERVER_CLIENT_ID> \
AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID=<MANAGED_IDENTITY_CLIENT_ID> \
npx -y @tiberriver256/mcp-server-azure-devops \
  --transport http \
  --http-mode stateless \
  --host 0.0.0.0 \
  --port 3000 \
  --allowed-hosts <PUBLIC_HOSTNAME> \
  --trusted-proxies <PROXY_IP_OR_CIDR>
```

Set `<PROXY_IP_OR_CIDR>` to your exact reverse-proxy IP or narrowest ingress Classless Inter-Domain Routing (CIDR) range (for example, `100.100.0.0/16` on Azure Container Apps). Terminate Transport Layer Security (TLS) at your reverse proxy or ingress. See the [HTTP and Docker Runbook](./deployment/http-and-docker.md) for reverse-proxy CIDR tuning, rate limits, and Docker deployment.

To connect Microsoft Copilot Studio:

1. Open your agent and select **Tools**, **Add a tool**, **New tool**, and **Model Context Protocol**.
2. Set the server URL to `https://<PUBLIC_HOSTNAME>/mcp` and choose **OAuth 2.0** with **Manual** configuration.
3. Enter the client app registration ID and secret.
4. Set Authorization URL to `https://login.microsoftonline.com/<TENANT_GUID>/oauth2/v2.0/authorize`.
5. Set Token URL and Refresh URL to `https://login.microsoftonline.com/<TENANT_GUID>/oauth2/v2.0/token`.
6. Set Scopes to `api://<SERVER_CLIENT_ID>/Mcp.Invoke offline_access` and keep the connection on **end-user credentials**.
7. Copy the generated redirect URL back into the client app registration in Microsoft Entra ID.

## Verify Authentication

### Verify Local Stdio (`pat`, `azure-identity`, or `azure-cli`)

Run `doctor` first to validate Node.js, file permissions, placeholders, auth compatibility, custom certificates, and live connectivity:

```bash
npx -y @tiberriver256/mcp-server-azure-devops doctor --config ~/.config/ado-mcp/ado-mcp.env
```

If you configure `.env` manually instead of using `init`, run these checks:

1. Start the server with debug logging enabled to confirm sanitized startup configuration on `stderr`:

```bash
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG> \
AZURE_DEVOPS_LOG_LEVEL=debug \
npx -y @tiberriver256/mcp-server-azure-devops
```

2. Call `list_projects` from your MCP client (works on Cloud and On-Premises) or `get_me` (Cloud only).
3. Confirm the response returns your accessible projects or user profile with no HTTP `401` or `403` error.

### Verify Per-User Identity (`entra-obo`)

1. Update a test work item through the MCP client while signed in as a Contributor user.
2. Open the work item **History** tab in Azure DevOps and confirm **Changed By** shows that test user.
3. Repeat the update as a Reader user and confirm Azure DevOps rejects the write with a permission error.

## Troubleshooting

### PAT Unauthorized or Missing Scope (`TF400813` or `TF401027`)

- **Symptom:** Tool calls fail with HTTP `401` or `403` and `TF400813` or `TF401027`.
- **Cause:** The PAT is expired, lacks access to the target organization, or omits a required scope.
- **Verification:** Test the PAT directly against the projects REST API:

```bash
curl -i -u ":<YOUR_PAT>" "https://dev.azure.com/<YOUR_ORG>/_apis/projects?api-version=7.1"
```

- **Fix:** Create a new PAT with the required scopes from the table above and update `AZURE_DEVOPS_PAT`.

### On-Premises Server Rejects `azure-identity` or `azure-cli`

- **Symptom:** The first authenticated tool or resource call fails with `Azure DevOps Server requires Personal Access Token authentication`. Server startup succeeds and `/healthz` returns HTTP `200` because credential initialization is lazy. In `entra-obo` HTTP mode, the first authenticated request returns HTTP `502`.
- **Cause:** `AZURE_DEVOPS_ORG_URL` points to an on-premises host while `AZURE_DEVOPS_AUTH_METHOD` is left at the default `azure-identity`.
- **Verification:** Inspect your non-secret connection variables without printing tokens:

```bash
env | grep -E '^AZURE_DEVOPS_(ORG_URL|AUTH_METHOD|API_VERSION)='
```

- **Fix:** Set `AZURE_DEVOPS_AUTH_METHOD=pat` and provide a valid `AZURE_DEVOPS_PAT`.

### Azure Identity Cannot Acquire a Token

- **Symptom:** Tool calls fail with `Authentication Failed: Failed to acquire Azure Identity token: ChainedTokenCredential authentication failed.` followed by per-provider `CredentialUnavailableError:` lines.
- **Cause:** No Azure CLI session, Managed Identity, or service principal credentials are available to `@azure/identity`.
- **Verification:** Check whether Azure CLI can mint an Azure DevOps token:

```bash
az account get-access-token --resource 499b84ac-1321-427f-aa17-267ca6975798 --query expiresOn
```

- **Fix:** Run `az login`, attach a Managed Identity to your host, or set `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, and `AZURE_CLIENT_SECRET`.

### `entra-obo` Missing Admin Consent (`HTTP 403`)

- **Symptom:** MCP requests fail with HTTP `403` and `Forbidden: the server app has no consent for Azure DevOps`.
- **Cause:** A Microsoft Entra ID administrator has not granted consent for `user_impersonation` on the server app registration.
- **Verification:** Filter server logs for Microsoft Entra ID consent errors:

```bash
docker logs ado-mcp-obo 2>&1 | grep -E 'AADSTS65001|consent_required'
```

- **Fix:** Open the server app registration **API permissions** page and select **Grant admin consent** for Azure DevOps `user_impersonation`.

### On-Premises API Version Out of Range (`HTTP 400`)

- **Symptom:** Direct REST tools (`pipelines`, `search`, `wikis`, or build timeline and log endpoints) or Server identity lookups (`vote_pull_request`, `manage_pull_request_reviewers`) fail with `VssVersionOutOfRangeException`.
- **Cause:** Direct REST tools fall back to the `7.1` default when `OPTIONS /_apis/<area>` fails or a proxy blocks it. Server identity lookups (`/_apis/identities`) send `AZURE_DEVOPS_API_VERSION` directly, which exceeds the maximum version on Azure DevOps Server 2019, 2020, or 2022.
- **Verification:** Print `AZURE_DEVOPS_API_VERSION` and compare it against the [Configuration Reference](./configuration.md#rest-api-version-matrix):

```bash
env | grep -E '^AZURE_DEVOPS_(ORG_URL|API_VERSION)='
```

- **Fix:** Set `AZURE_DEVOPS_API_VERSION` to `7.0` (Server 2022), `6.0` (Server 2020), or `5.0` (Server 2019).

### Corporate TLS Certificates (`NODE_EXTRA_CA_CERTS`) and Sign-In Redirects (`HTTP 203`)

- **Symptom:** Requests to Azure DevOps Server fail with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `SELF_SIGNED_CERT_IN_CHAIN`, or HTTP `203` HTML sign-in redirects.
- **Cause:** Node.js does not trust your internal corporate Certificate Authority (CA), or the PAT or collection URL redirected to an interactive sign-in page.
- **Verification:** Run `doctor` with your CA bundle path exported:

```bash
NODE_EXTRA_CA_CERTS=/path/to/ca-bundle.pem \
npx -y @tiberriver256/mcp-server-azure-devops doctor --config ~/.config/ado-mcp/ado-mcp.env
```

- **Fix:** Export `NODE_EXTRA_CA_CERTS` pointing to a readable Privacy-Enhanced Mail (PEM) bundle, and verify the PAT belongs to the target collection URL.
