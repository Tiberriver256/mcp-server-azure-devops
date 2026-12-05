# Azure DevOps Organizations Tools

This reference documents the `organizations` toolset for Model Context Protocol (MCP) users and runtime MCP client agents. The toolset exposes one read-only tool (`list_organizations`) for listing all Azure DevOps Services organizations accessible to the active credentials.

> **Azure DevOps Services only:** `list_organizations` calls the Azure DevOps Services profile and accounts endpoints (`https://app.vssps.visualstudio.com`). Calling this tool against an on-premises Azure DevOps Server URL returns `AzureDevOpsValidationError`.

## Tools

### `list_organizations`

List all Azure DevOps Services organizations accessible to the authenticated caller.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services only (blocked with `AzureDevOpsValidationError` on Azure DevOps Server). Supports `pat`, `azure-identity`, `azure-cli`, and `entra-obo`.

**Parameters**

This tool accepts no parameters. Pass an empty JSON object (`{}`).

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| None | object | No | Empty JSON object (`{}`) with no properties. |

**Response**

Returns an array of `Organization` objects (`{ id, name, url }`):

```json
[
  {
    "id": "11111111-2222-3333-4444-555555555555",
    "name": "contoso-engineering",
    "url": "https://dev.azure.com/contoso-engineering"
  },
  {
    "id": "66666666-7777-8888-9999-000000000000",
    "name": "contoso-platform",
    "url": "https://dev.azure.com/contoso-platform"
  }
]
```

**Error Cases**

- `AzureDevOpsValidationError`: Configured URL points to an on-premises Azure DevOps Server instance.
- `AzureDevOpsAuthenticationError`: Personal Access Token (PAT) or Microsoft Entra ID credentials are invalid, expired, or unable to retrieve `publicAlias` (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks access to the profile or accounts endpoint (HTTP 403).
- `AzureDevOpsError`: Unexpected accounts response format or transport error.

**Example**

```json
{}
```

**Implementation Notes**

1. Query `https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=6.0` to obtain the caller's `publicAlias`.
2. Query `https://app.vssps.visualstudio.com/_apis/accounts?memberId={publicAlias}&api-version=6.0` to fetch all accessible organizations.
3. Authenticate both requests through `ctx.getAuthHeader()`, which supports `pat`, `azure-identity`, `azure-cli`, and `entra-obo` on Azure DevOps Services.
