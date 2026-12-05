# Quickstart and MCP Client Setup

<!-- doc-meta: mode=tutorial, audience=USER -->

Connect Claude Desktop, Cursor, or VS Code to Azure DevOps Services or Azure DevOps Server in under five minutes using `@tiberriver256/mcp-server-azure-devops`.

## Prerequisites

- **Node.js:** `>=24.0.0` (required by `package.json`).
- **npm package:** `@tiberriver256/mcp-server-azure-devops` (run directly with `npx`, with no clone needed).
- **Azure DevOps access:** An Azure DevOps Services organization or an Azure DevOps Server collection.

## Guided Setup (`init` and `doctor`)

Run the zero-dependency setup wizard to verify your connection, generate a mode `0600` self-documenting `ado-mcp.env` file, and register `--config` in your MCP client:

```bash
npx -y @tiberriver256/mcp-server-azure-devops init
```

Preview generated files without touching disk using `--dry-run`, or diagnose an existing setup at any time:

```bash
npx -y @tiberriver256/mcp-server-azure-devops init --dry-run
npx -y @tiberriver256/mcp-server-azure-devops doctor
```

If you prefer manual configuration, follow Option A or Option B below.

## Option A: Azure DevOps Services (Cloud)

1. Sign in with Azure CLI by running `az login`, or create a Personal Access Token (PAT).
2. Add the Model Context Protocol (MCP) server entry to your client configuration using `npx -y @tiberriver256/mcp-server-azure-devops`.
3. Set `AZURE_DEVOPS_ORG_URL` to `https://dev.azure.com/<YOUR_ORG>` and `AZURE_DEVOPS_AUTH_METHOD` to `azure-identity` or `pat`.
4. If you choose `pat`, also set `AZURE_DEVOPS_PAT` to `<YOUR_PAT>`.
5. Restart your MCP client and run the verification step below.

## Option B: Azure DevOps Server (On-Premises)

1. Create a PAT in your Azure DevOps Server collection because on-premises servers support `pat` authentication only.
2. Add the MCP server entry to your client configuration using `npx -y @tiberriver256/mcp-server-azure-devops`.
3. Set `AZURE_DEVOPS_ORG_URL` to your collection URL, such as `https://ado.corp:8080/tfs/DefaultCollection`.
4. Set `AZURE_DEVOPS_AUTH_METHOD` to `pat` and `AZURE_DEVOPS_PAT` to `<YOUR_PAT>`.
5. Set `AZURE_DEVOPS_API_VERSION` to match your release (`7.0` for Server 2022, `6.0` for 2020, or `5.0` for 2019).
6. Restart your MCP client and run the verification step below.

## Client Configurations

### Claude Desktop (Azure DevOps Services with Azure Identity)

Add this block to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "azureDevOps": {
      "command": "npx",
      "args": ["-y", "@tiberriver256/mcp-server-azure-devops"],
      "env": {
        "AZURE_DEVOPS_ORG_URL": "https://dev.azure.com/<YOUR_ORG>",
        "AZURE_DEVOPS_AUTH_METHOD": "azure-identity",
        "AZURE_DEVOPS_DEFAULT_PROJECT": "<YOUR_PROJECT>"
      }
    }
  }
}
```

### Cursor (Azure DevOps Server with PAT)

Add this block to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "azureDevOps": {
      "command": "npx",
      "args": ["-y", "@tiberriver256/mcp-server-azure-devops"],
      "env": {
        "AZURE_DEVOPS_ORG_URL": "https://ado.corp:8080/tfs/DefaultCollection",
        "AZURE_DEVOPS_AUTH_METHOD": "pat",
        "AZURE_DEVOPS_PAT": "<YOUR_PAT>",
        "AZURE_DEVOPS_API_VERSION": "7.0",
        "AZURE_DEVOPS_DEFAULT_PROJECT": "<YOUR_PROJECT>"
      }
    }
  }
}
```

### VS Code (Azure DevOps Services with PAT)

Add this block to `.vscode/mcp.json`:

```json
{
  "servers": {
    "azureDevOps": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@tiberriver256/mcp-server-azure-devops"],
      "env": {
        "AZURE_DEVOPS_ORG_URL": "https://dev.azure.com/<YOUR_ORG>",
        "AZURE_DEVOPS_AUTH_METHOD": "pat",
        "AZURE_DEVOPS_PAT": "<YOUR_PAT>",
        "AZURE_DEVOPS_DEFAULT_PROJECT": "<YOUR_PROJECT>"
      }
    }
  }
}
```

## Verify Your Connection

1. Open your MCP client and ask it to call `list_projects` (works on Cloud and Server) or `get_me` (Cloud only).
2. Confirm the response returns your project list or user profile wrapped in a Spotlighting nonce header.

## Scope Tools and Security Defaults

Limit the active tool surface with CLI flags or environment variables. CLI flags override environment variables, which override `.env`, which override code defaults.

```bash
npx -y @tiberriver256/mcp-server-azure-devops --toolsets pr-review --read-only
```

- **Evaluation order:** The server applies `toolsets` first, intersects with `enabled-tools`, subtracts `disabled-tools`, and then applies `read-only`.
- **Named presets:** `pr-review`, `ci-debug`, `boards`, and `core`. See the [Configuration Reference](./configuration.md) for all 22 CLI flags and 38 environment variables.
- **Read-only mode:** `--read-only` (`AZURE_DEVOPS_READ_ONLY=true`) is fail-closed and blocks `get_work_item_attachment` because that tool writes downloaded files to local disk.
- **Spotlighting:** Enabled by default (`AZURE_DEVOPS_SPOTLIGHTING=true`) to wrap tool output with per-call 128-bit nonces. Pass `--no-spotlighting` to opt out.
