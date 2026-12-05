# Azure DevOps User Tools

This reference documents the `users` toolset for Model Context Protocol (MCP) users and runtime MCP client agents. The toolset exposes one read-only tool (`get_me`) for retrieving profile details of the authenticated caller on Azure DevOps Services.

> **Azure DevOps Services only:** `get_me` calls the Azure DevOps Services profile endpoint (`https://vssps.dev.azure.com/{organization}/_apis/profile/profiles/me?api-version=7.1`). Calling this tool against an on-premises Azure DevOps Server URL returns `AzureDevOpsValidationError`.

## Tools

### `get_me`

Get the unique identifier, display name, and email address for the authenticated Azure DevOps Services user.

- **Access**: Read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`)
- **Compatibility**: Azure DevOps Services only (blocked with `AzureDevOpsValidationError` on Azure DevOps Server). Supports `pat`, `azure-identity`, `azure-cli`, and `entra-obo`.

**Parameters**

This tool accepts no parameters and uses a strict empty schema (`z.object({}).strict()`) that rejects unexpected keys.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| None | object | No | Empty JSON object (`{}`) with no properties. |

**Response**

Returns a `UserProfile` object containing `id`, `displayName`, and `email`:

```json
{
  "id": "01234567-89ab-cdef-0123-456789abcdef",
  "displayName": "Alex Rivera",
  "email": "alex.rivera@example.com"
}
```

**Error Cases**

- `AzureDevOpsValidationError` (`isError: true` tool result): The configured URL points to an on-premises Azure DevOps Server instance, or organization extraction fails.
- `ZodError` (`isError: true` tool result): The caller passes unexpected input parameters to `GetMeSchema` (`z.object({}).strict()`).
- `AzureDevOpsAuthenticationError`: Personal Access Token (PAT) or Microsoft Entra ID token is missing, invalid, or expired (HTTP 203 or 401).
- `AzureDevOpsPermissionError`: Caller lacks permission to read the profile endpoint (HTTP 403).
- `AzureDevOpsError`: Unexpected response format or transport error.

**Example**

```json
{}
```
