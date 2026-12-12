/**
 * MCP ToolAnnotations describing tool behavior hints per the MCP specification.
 */
export interface ToolAnnotations {
  readonly title: string;
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

/**
 * Represents a tool that can be listed in the ListTools response
 */
export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * Optional object-rooted Draft-07 JSON Schema describing the tool's
   * `structuredContent` payload per MCP 2025-06-18.
   */
  outputSchema?: Record<string, unknown>;
  /**
   * Whether this tool is read-only (does not mutate Azure DevOps state).
   * Tools without `readOnly: true` are treated as write-capable (fail-closed)
   * and excluded when read-only mode is enabled.
   */
  readOnly: boolean;
  readonly annotations: ToolAnnotations;
}
