import type { AuthenticationMethod } from '../auth/auth-factory.ts';

/**
 * Azure DevOps configuration type definition
 */
export interface AzureDevOpsConfig {
  /**
   * The Azure DevOps organization URL (e.g., https://dev.azure.com/organization)
   */
  organizationUrl: string;

  /**
   * Authentication method to use (pat, azure-identity, azure-cli)
   * @default 'azure-identity'
   */
  authMethod?: AuthenticationMethod | undefined;

  /**
   * Personal Access Token for authentication (required for PAT authentication)
   */
  personalAccessToken?: string | undefined;

  /**
   * Optional default project to use when not specified
   */
  defaultProject?: string | undefined;

  /**
   * Optional API version to use (defaults to latest)
   */
  apiVersion?: string | undefined;

  /**
   * Optional list of toolsets to enable (e.g., ['work-items', 'pull-requests'] or ['all'])
   */
  toolsets?: readonly string[] | undefined;

  /**
   * Optional explicit allowlist of tool names to enable
   */
  enabledTools?: readonly string[] | undefined;

  /**
   * Optional explicit denylist of tool names to disable
   */
  disabledTools?: readonly string[] | undefined;

  /**
   * When true, only tools explicitly marked read-only are exposed and callable
   */
  readOnly?: boolean | undefined;

  /**
   * When true (default), untrusted external text is wrapped in spotlighting
   * delimiters to mitigate indirect prompt injection.
   * @default true
   */
  spotlighting?: boolean | undefined;

  /**
   * Minimum polling interval in milliseconds for opt-in event resource watchers.
   * @default 30000
   */
  eventPollIntervalMs?: number | undefined;

  /**
   * Maximum bounded ring-buffer capacity for MCP events.
   * @default 1000
   */
  eventBufferSize?: number | undefined;

  /**
   * When true (default), `tools/list` synthesizes process-aware `outputSchema`
   * field definitions for work item tools from the active project's work item
   * types and pre-warms per-type form-layout caches.
   * @default true
   */
  dynamicWorkItemSchemas?: boolean | undefined;

  /**
   * Active MCP transport mode. Used to restrict local-only capabilities such as
   * `roots/list` workspace inference strictly to stdio sessions.
   * @default 'stdio'
   */
  transport?: 'stdio' | 'http' | undefined;

  /**
   * When true (default), the server advertises MCP Tasks (`capabilities.tasks`,
   * `execution.taskSupport`) and handles `tasks/*` requests. Set to `false` in
   * stateless HTTP mode where per-request server instances close immediately.
   * @default true
   */
  supportsTasks?: boolean | undefined;
}
