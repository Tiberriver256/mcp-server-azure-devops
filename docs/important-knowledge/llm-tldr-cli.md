# llm-tldr CLI usage (uv)

This reference guide is for repository coding agents (`AGENT-REPO`) and contributors (`CONTRIB`) who analyze this codebase with `llm-tldr`. Use the CLI only via `uv` instead of `pip` and skip the Model Context Protocol (MCP) server mode.

## Install (uv)

- Install once: `uv tool install llm-tldr`

## Core workflow

- `tldr tree <path>`: Inspect the directory structure.
- `tldr structure <path> --lang typescript`: List the TypeScript symbols.
- `tldr search "<regex>" <path>`: Search the codebase for entry points.
- `tldr extract <file> --function <name> --lang typescript`: Extract the details for a single function.
- `tldr context <entry> --project . --lang typescript`: Retrieve the call graph context for an entry point.

## Indexing and Daemon

- `tldr warm .`: Build the call graph cache.
- `tldr daemon status`: Check the daemon status.
- `tldr daemon notify <file> --project .`: Notify the daemon after edits so it reindexes after the threshold.

## Semantic search (optional, heavy download)

- `tldr semantic index . --lang all --model all-MiniLM-L6-v2`: Build the semantic search index.
- `tldr semantic search "<query>" --path . --lang typescript`: Run a semantic search query.

## Example: URL-based server selection in this repository

1. Locate the entry points:
   - `tldr search "resolveAzureDevOpsBaseUrls|organizationUrl|getOrgNameFromUrl" src`
2. Inspect the URL resolution logic:
   - `tldr extract src/shared/azure-devops-url.ts --function resolveAzureDevOpsBaseUrls --lang typescript`
   - `tldr extract src/shared/azure-devops-url.ts --function getOrgNameFromUrl --lang typescript`
3. Check the session routing:
   - `tldr extract src/shared/session/azure-devops-session.ts --function createAzureDevOpsSession --lang typescript`
4. Summarize how URL patterns drive cloud (`dev.azure.com` and `almsearch.dev.azure.com`) versus on-premises collection routing.
