# Authentication Guide for Azure DevOps MCP Server

This guide provides detailed information about the authentication methods supported by the Azure DevOps MCP Server, including setup instructions, configuration examples, and troubleshooting tips.

## Supported Authentication Methods

The Azure DevOps MCP Server supports four authentication methods:

1. **Personal Access Token (PAT)** - Simple token-based authentication
2. **Azure Identity (DefaultAzureCredential)** - Flexible authentication using the Azure Identity SDK
3. **Azure CLI** - Authentication using your Azure CLI login
4. **Entra ID on-behalf-of (`entra-obo`)** - Per-user authentication for a shared HTTP deployment; every Azure DevOps call runs as the signed-in caller

Azure DevOps Server (on-prem) supports PAT authentication only. Azure Identity and Azure CLI are supported for Azure DevOps Services.

## Method 1: Personal Access Token (PAT) Authentication

PAT authentication is the simplest method and works well for personal use or testing.

### Setup Instructions

1. **Generate a PAT in Azure DevOps**:

   - Go to https://dev.azure.com/{your-organization}/_usersSettings/tokens
   - Or click on your profile picture > Personal access tokens
   - Select "+ New Token"
   - Name your token (e.g., "MCP Server Access")
   - Set an expiration date
   - Select the following scopes:
     - **Code**: Read & Write
     - **Work Items**: Read & Write
     - **Build**: Read & Execute
     - **Project and Team**: Read
     - **Graph**: Read
     - **Release**: Read & Execute
     - **Wiki**: Read & Write (if using Wiki tools)
     - **Test Management**: Read & Write (if using Test Plans tools; write operations also require Basic + Test Plans or Visual Studio Enterprise license)
   - Click "Create" and copy the generated token

2. **Configure your `.env` file**:
   ```
   AZURE_DEVOPS_AUTH_METHOD=pat
   AZURE_DEVOPS_ORG_URL=https://dev.azure.com/your-organization
   AZURE_DEVOPS_PAT=your-personal-access-token
   AZURE_DEVOPS_DEFAULT_PROJECT=your-default-project
   ```

### Security Considerations

- PATs have an expiration date and will need to be renewed
- Store your PAT securely and never commit it to source control
- Consider using environment variables or a secrets manager in production
- Scope your PAT to only the permissions needed for your use case

## Method 2: Azure Identity Authentication (DefaultAzureCredential)

Azure Identity authentication uses the `DefaultAzureCredential` class from the `@azure/identity` package, which provides a simplified authentication experience by trying multiple credential types in sequence.

> Note: Azure Identity authentication is supported for Azure DevOps Services only.

### How DefaultAzureCredential Works

`DefaultAzureCredential` tries the following credential types in order:

1. Environment variables (EnvironmentCredential)
2. Managed Identity (ManagedIdentityCredential)
3. Azure CLI (AzureCliCredential)
4. Visual Studio Code (VisualStudioCodeCredential)
5. Azure PowerShell (AzurePowerShellCredential)
6. Interactive Browser (InteractiveBrowserCredential) - optional, disabled by default

This makes it ideal for applications that need to work in different environments (local development, Azure-hosted) without code changes.

### Setup Instructions

1. **Install the Azure Identity SDK**:
   The SDK is already included as a dependency in the Azure DevOps MCP Server.

2. **Configure your `.env` file**:

   ```
   AZURE_DEVOPS_AUTH_METHOD=azure-identity
   AZURE_DEVOPS_ORG_URL=https://dev.azure.com/your-organization
   AZURE_DEVOPS_DEFAULT_PROJECT=your-default-project
   ```

3. **Set up credentials based on your environment**:

   a. **For service principals (client credentials)**:

   ```
   AZURE_TENANT_ID=your-tenant-id
   AZURE_CLIENT_ID=your-client-id
   AZURE_CLIENT_SECRET=your-client-secret
   ```

   b. **For managed identities in Azure**:
   No additional configuration needed if running in Azure with a managed identity.

   c. **For local development**:

   - Log in with Azure CLI: `az login`
   - Or use Visual Studio Code Azure Account extension

### Security Considerations

- Use managed identities in Azure for improved security
- For service principals, rotate client secrets regularly
- Store credentials securely using Azure Key Vault or environment variables
- Apply the principle of least privilege when assigning roles

## Method 3: Azure CLI Authentication

Azure CLI authentication uses the `AzureCliCredential` class from the `@azure/identity` package, which authenticates using the Azure CLI's logged-in account.

> Note: Azure CLI authentication is supported for Azure DevOps Services only.

### Setup Instructions

1. **Install the Azure CLI**:

   - Follow the instructions at https://docs.microsoft.com/cli/azure/install-azure-cli

2. **Log in to Azure**:

   ```bash
   az login
   ```

3. **Configure your `.env` file**:
   ```
   AZURE_DEVOPS_AUTH_METHOD=azure-cli
   AZURE_DEVOPS_ORG_URL=https://dev.azure.com/your-organization
   AZURE_DEVOPS_DEFAULT_PROJECT=your-default-project
   ```

### Security Considerations

- Azure CLI authentication is best for local development
- Ensure your Azure CLI session is kept secure
- Log out when not in use: `az logout`

## Method 4: Entra ID On-Behalf-Of (per-user, HTTP only)

Methods 1-3 give the server one identity, so on a shared HTTP deployment every
caller's changes are recorded as that identity. `entra-obo` instead makes each
request act as the person who sent it:

1. The MCP client (for example a Copilot Studio agent) signs the user in and
   sends their Entra access token for this server: `Authorization: Bearer <token>`.
2. The server validates the token (signature against the tenant's keys, issuer,
   audience, expiry, a delegated user token carrying `Mcp.Invoke`).
3. The server exchanges it on-behalf-of the user for an Azure DevOps token and
   builds that request's MCP server with it.

Azure DevOps then enforces the caller's own permissions and records the caller
in work item History. A request without a valid token gets HTTP 401 with a
`WWW-Authenticate` challenge before any MCP work starts; consent and
Conditional Access failures during the exchange also come back as HTTP errors
(403 for missing consent, 401 with an `insufficient_claims` challenge for MFA
step-up).

Constraints, enforced at startup:

- HTTP transport in **stateless** mode only (`--transport http --http-mode stateless`).
  A stateful session would keep using the first request's token after it expires.
- Cannot be combined with `--http-auth-token` or per-request PATs. Each request
  is authenticated, so binding a non-loopback host does not need `--http-auth-token`.
- Azure DevOps Services only (Entra-backed organizations).
- `list_event_types` and `poll_events` are disabled and the webhook endpoint is
  off: the event buffer is shared, not scoped to a caller.

### Entra ID setup

**Server app registration** (this MCP server):

1. Create an app registration, single tenant.
2. **Expose an API**: set the Application ID URI to `api://<server-client-id>`
   and add a delegated scope `Mcp.Invoke` (admins and users can consent).
3. **API permissions**: add *Azure DevOps* (`499b84ac-1321-427f-aa17-267ca6975798`)
   → delegated `user_impersonation`, then **Grant admin consent**.
4. Give the app one credential, in order of preference:
   - a federated credential trusting a user-assigned managed identity
     (no secret to rotate; use `AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID`),
   - a certificate (`AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH`, PEM with private key),
   - a client secret (`AZURE_DEVOPS_OBO_CLIENT_SECRET`, development only).

**Client app registration** (the MCP client, e.g. Copilot Studio):

1. Create an app registration, single tenant, with a client secret.
2. **API permissions**: add the server app's `Mcp.Invoke` delegated permission
   and grant admin consent.
3. Add the client's redirect URI once the client shows it (Web platform).

### Run it

```bash
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<org> \
AZURE_DEVOPS_AUTH_METHOD=entra-obo \
AZURE_DEVOPS_OBO_TENANT_ID=<tenant-guid> \
AZURE_DEVOPS_OBO_CLIENT_ID=<server-client-id> \
AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID=<managed-identity-client-id> \
mcp-server-azure-devops --transport http --http-mode stateless \
  --host 0.0.0.0 --port 3000 --allowed-hosts <public-hostname>
```

Terminate TLS in front of it (Azure Container Apps ingress does this).

Behind a managed ingress, set `AZURE_DEVOPS_TRUSTED_PROXIES` (or
`--trusted-proxies`) to the ingress address range. Otherwise every caller
arrives from the same few proxy addresses and shares one rate-limit and
auth-failure bucket, so one client sending bad tokens locks out every user.
Entries may be exact addresses or CIDR ranges. On Azure Container Apps the
ingress proxies were observed in `100.100.0.0/16`; confirm for your
environment with `AZURE_DEVOPS_LOG_LEVEL=debug`, which logs the peer address
of each authentication failure. Trust the narrowest addresses or ranges that
cover the real proxies: any host inside a trusted range controls its own
`X-Forwarded-For` and can pick its rate-limit and lockout key. On Azure
Container Apps, assign the user-assigned managed identity to the app and set the
variables above; the repository `Dockerfile` already exposes port 3000.

### Connect Copilot Studio

In the agent: **Tools → Add a tool → New tool → Model Context Protocol**.

- Server URL: `https://<public-hostname>/mcp`
- Authentication: **OAuth 2.0 → Manual**
  - Client ID / secret: the *client* app registration
  - Authorization URL: `https://login.microsoftonline.com/<tenant-guid>/oauth2/v2.0/authorize`
  - Token URL and Refresh URL: `https://login.microsoftonline.com/<tenant-guid>/oauth2/v2.0/token`
  - Scopes: `api://<server-client-id>/Mcp.Invoke offline_access`
- Copy the redirect URL Copilot Studio shows into the client app registration.
- Keep the tool's connection on **end-user credentials**, so each user signs in
  as themselves.

To verify, update a work item through the agent as a test user and check that
its History shows that user under *Changed By*, then repeat as a user with only
Reader access and confirm the update is refused.

## Configuration Reference

| Variable                       | Description                                                                        | Required                     | Default          |
| ------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------- | ---------------- |
| `AZURE_DEVOPS_AUTH_METHOD`     | Authentication method (`pat`, `azure-identity`, `azure-cli`, or `entra-obo`) - case-insensitive | No                           | `azure-identity` |
| `AZURE_DEVOPS_ORG_URL`         | Full URL to your Azure DevOps organization                                         | Yes                          | -                |
| `AZURE_DEVOPS_PAT`             | Personal Access Token (for PAT auth)                                               | Only with PAT auth           | -                |
| `AZURE_DEVOPS_DEFAULT_PROJECT` | Default project if none specified                                                  | No                           | -                |
| `AZURE_DEVOPS_API_VERSION`     | REST api-version for the tools that call the REST API directly (see [REST API version](#rest-api-version)) | No                           | `7.1`            |
| `AZURE_TENANT_ID`              | Azure AD tenant ID (for service principals)                                        | Only with service principals | -                |
| `AZURE_CLIENT_ID`              | Azure AD application ID (for service principals)                                   | Only with service principals | -                |
| `AZURE_CLIENT_SECRET`          | Azure AD client secret (for service principals)                                    | Only with service principals | -                |
| `AZURE_DEVOPS_OBO_TENANT_ID`   | Entra tenant ID (GUID) whose tokens are accepted                                   | Only with `entra-obo`        | -                |
| `AZURE_DEVOPS_OBO_CLIENT_ID`   | Server app registration client ID (GUID)                                           | Only with `entra-obo`        | -                |
| `AZURE_DEVOPS_OBO_AUDIENCE`    | Accepted token audience (the client ID is always accepted too)                     | No                           | `api://<client-id>` |
| `AZURE_DEVOPS_OBO_REQUIRED_SCOPE` | Delegated scope every caller token must carry                                   | No                           | `Mcp.Invoke`     |
| `AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID` | Managed identity used as the app's federated credential (set exactly one of the three credentials) | One of three with `entra-obo` | - |
| `AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH` | PEM certificate + key for the server app                               | One of three with `entra-obo` | -               |
| `AZURE_DEVOPS_OBO_CLIENT_SECRET` | Client secret for the server app (development only)                              | One of three with `entra-obo` | -               |
| `AZURE_DEVOPS_LOG_LEVEL`       | Stderr logging threshold (`debug`, `info`, `warn`, `error`); `debug` also prints sanitized startup config (falls back to `LOG_LEVEL`) | No                           | `info`           |

### REST API version

Most tools go through `azure-devops-node-api`, which negotiates the REST
api-version with the server on its own. The pipeline, search and wiki tools call
the REST API directly and use `AZURE_DEVOPS_API_VERSION` instead.

The default `7.1` is what Azure DevOps Services expects. On-premises releases cap
out earlier, and a version above the cap is rejected with
`The requested REST API version of <x> is out of range for this server`:

| Product                     | Highest api-version |
| --------------------------- | ------------------- |
| Azure DevOps Services       | `7.1`               |
| Azure DevOps Server 2022    | `7.0`               |
| Azure DevOps Server 2020    | `6.0`               |
| Azure DevOps Server 2019    | `5.0`               |
| Team Foundation Server 2018 | `4.0`               |

See [REST API versioning](https://learn.microsoft.com/en-us/azure/devops/integrate/concepts/rest-api-versioning)
for the full matrix.

Known limitation: this is one value for every direct call. On `6.0` and older,
some areas (pipelines, search) only ship as `-preview.N` revisions while others
are stable at the same major version, so a single setting cannot satisfy both and
part of the tools may still be rejected on those releases.

## Troubleshooting Authentication Issues

### PAT Authentication Issues

1. **Invalid PAT**: Ensure your PAT hasn't expired and has the required scopes

   - Error: `TF400813: The user 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' is not authorized to access this resource.`
   - Solution: Generate a new PAT with the correct scopes

2. **Scope issues**: If receiving 403 errors, check if your PAT has the necessary permissions

   - Error: `TF401027: You need the Git 'Read' permission to perform this action.`
   - Solution: Update your PAT with the required scopes

3. **Organization access**: Verify your PAT has access to the organization specified in the URL
   - Error: `TF400813: Resource not found for anonymous request.`
   - Solution: Ensure your PAT has access to the specified organization

### Azure Identity Authentication Issues

1. **Missing credentials**: Ensure you have the necessary credentials configured

   - Error: `CredentialUnavailableError: DefaultAzureCredential failed to retrieve a token`
   - Solution: Check that you're logged in with Azure CLI or have environment variables set

2. **Permission issues**: Verify your identity has the necessary permissions

   - Error: `AuthorizationFailed: The client does not have authorization to perform action`
   - Solution: Assign the appropriate roles to your identity

3. **Token acquisition errors**: Check network connectivity and Azure AD endpoint availability
   - Error: `ClientAuthError: Interaction required`
   - Solution: Check network connectivity or use a different credential type

### Azure CLI Authentication Issues

1. **CLI not installed**: Ensure Azure CLI is installed and in your PATH

   - Error: `AzureCliCredential authentication failed: Azure CLI not found`
   - Solution: Install Azure CLI

2. **Not logged in**: Verify you're logged in to Azure CLI

   - Error: `AzureCliCredential authentication failed: Please run 'az login'`
   - Solution: Run `az login`

3. **Permission issues**: Check if your Azure CLI account has access to Azure DevOps
   - Error: `TF400813: The user is not authorized to access this resource`
   - Solution: Log in with an account that has access to Azure DevOps

## Best Practices

1. **Choose the right authentication method for your environment**:

   - For local development: Azure CLI or PAT
   - For CI/CD pipelines: PAT or service principal
   - For Azure-hosted applications: Managed Identity

2. **Follow the principle of least privilege**:

   - Only grant the permissions needed for your use case
   - Regularly review and rotate credentials

3. **Secure your credentials**:

   - Use environment variables or a secrets manager
   - Never commit credentials to source control
   - Set appropriate expiration dates for PATs

4. **Monitor and audit authentication**:
   - Review Azure DevOps access logs
   - Set up alerts for suspicious activity

## Examples

### Example 1: Local Development with PAT

```bash
# .env file
AZURE_DEVOPS_AUTH_METHOD=pat
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/mycompany
AZURE_DEVOPS_PAT=abcdefghijklmnopqrstuvwxyz0123456789
AZURE_DEVOPS_DEFAULT_PROJECT=MyProject
```

### Example 2: Azure-hosted Application with Managed Identity

```bash
# .env file
AZURE_DEVOPS_AUTH_METHOD=azure-identity
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/mycompany
AZURE_DEVOPS_DEFAULT_PROJECT=MyProject
```

### Example 3: CI/CD Pipeline with Service Principal

```bash
# .env file
AZURE_DEVOPS_AUTH_METHOD=azure-identity
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/mycompany
AZURE_DEVOPS_DEFAULT_PROJECT=MyProject
AZURE_TENANT_ID=00000000-0000-0000-0000-000000000000
AZURE_CLIENT_ID=11111111-1111-1111-1111-111111111111
AZURE_CLIENT_SECRET=your-client-secret
```

### Example 4: Local Development with Azure CLI

```bash
# .env file
AZURE_DEVOPS_AUTH_METHOD=azure-cli
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/mycompany
AZURE_DEVOPS_DEFAULT_PROJECT=MyProject
```
