# Environment Configuration Examples

This reference and how-to index serves local Model Context Protocol (MCP) users (`USER`) and self-hosting operators (`OPS`). Copy one of the `.env` templates below to configure authentication and transport settings for `@tiberriver256/mcp-server-azure-devops`.

## Available Examples

| File | Authentication Method | Transport | Target Platform |
| --- | --- | --- | --- |
| [pat-authentication.env](./pat-authentication.env) | `pat` | `stdio` (or `http`) | Azure DevOps Services and Azure DevOps Server |
| [azure-identity-authentication.env](./azure-identity-authentication.env) | `azure-identity` | `stdio` (or `http`) | Azure DevOps Services (Cloud only) |
| [azure-cli-authentication.env](./azure-cli-authentication.env) | `azure-cli` | `stdio` (or `http`) | Azure DevOps Services (Cloud only) |
| [entra-obo-http.env](./entra-obo-http.env) | `entra-obo` | Stateless `http` only | Azure DevOps Services (Cloud only) |

## Use an Example File

1. Pick the template that matches your authentication method and deployment target.
2. Copy the template to `.env` in your working directory.
3. Replace every `<PLACEHOLDER>` value with your real settings and secrets.
4. Start the server and confirm a successful connection with `list_projects` or `GET /healthz`.

```bash
cp docs/examples/pat-authentication.env .env
npx -y @tiberriver256/mcp-server-azure-devops
```

If you run from a local source checkout instead of `npx`, compile first with `npm run build` and then run `npm start`.

## Related Guides

- [Authentication Guide](../authentication.md) for Personal Access Token (PAT) scopes, Azure Identity setup, Microsoft Entra ID On-Behalf-Of (`entra-obo`), and troubleshooting.
- [Configuration Reference](../configuration.md) for all 37 environment variables, 21 CLI flags, and toolset presets.
- [HTTP and Docker Runbook](../deployment/http-and-docker.md) for Streamable HTTP, Docker, reverse-proxy Classless Inter-Domain Routing (CIDR) ranges, rate limits, and webhooks.
