import { AzureDevOpsValidationError } from '../shared/errors/azure-devops-errors.ts';

export interface EnvTemplateValues {
  readonly orgUrl: string;
  readonly authMethod: 'pat' | 'azure-identity' | 'azure-cli' | 'entra-obo';
  readonly pat?: string | undefined;
  readonly apiVersion?: string | undefined;
  readonly defaultProject?: string | undefined;
  readonly toolsets?: string | undefined;
  readonly readOnly?: boolean | undefined;
  readonly spotlighting?: boolean | undefined;
  readonly transport?: 'stdio' | 'http' | undefined;
  readonly httpHost?: string | undefined;
  readonly httpPort?: number | undefined;
  readonly httpMode?: 'stateful' | 'stateless' | undefined;
  readonly allowedHosts?: string | undefined;
  readonly trustedProxies?: string | undefined;
  readonly httpAuthToken?: string | undefined;
  readonly oboTenantId?: string | undefined;
  readonly oboClientId?: string | undefined;
  readonly oboManagedIdentityClientId?: string | undefined;
}

export interface EnvOptionSpec {
  readonly key: string;
  readonly defaultValue: string;
  readonly section: string;
  readonly commentLines: readonly string[];
}

/**
 * Canonical catalog of every runtime environment variable documented in the
 * Squid-style self-documenting ado-mcp.env file. Exported so docs parity tests
 * assert 100% coverage against live src/ reads.
 */
export const SELF_DOCUMENTING_ENV_SPECS: readonly EnvOptionSpec[] = [
  // Core Connection and Authentication
  {
    key: 'AZURE_DEVOPS_ORG_URL',
    defaultValue: 'https://dev.azure.com/<YOUR_ORG>',
    section: 'Core Connection and Authentication',
    commentLines: [
      'Organization URL (Azure DevOps Services) or collection URL (Azure DevOps Server).',
      'Cloud example: https://dev.azure.com/your-org',
      'Server example: https://ado.corp:8080/tfs/DefaultCollection',
    ],
  },
  {
    key: 'AZURE_DEVOPS_AUTH_METHOD',
    defaultValue: 'azure-identity',
    section: 'Core Connection and Authentication',
    commentLines: [
      'Authentication method: pat, azure-identity, azure-cli, or entra-obo.',
      'Azure DevOps Server (on-premises) supports pat only.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_PAT',
    defaultValue: '<YOUR_PAT>',
    section: 'Core Connection and Authentication',
    commentLines: [
      'Personal Access Token (required when AZURE_DEVOPS_AUTH_METHOD=pat).',
      'Keep this file at mode 0600 and never commit it to version control.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_DEFAULT_PROJECT',
    defaultValue: '<YOUR_PROJECT>',
    section: 'Core Connection and Authentication',
    commentLines: [
      'Default Azure DevOps project name or GUID used when a tool omits projectId.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_API_VERSION',
    defaultValue: '7.1',
    section: 'Core Connection and Authentication',
    commentLines: [
      'REST API version cap for direct-HTTP tools and Server identity lookups.',
      'Recommended values: 7.1 (Services), 7.0 (Server 2022), 6.0 (Server 2020), 5.0 (Server 2019).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_ENV_FILE',
    defaultValue: '',
    section: 'Core Connection and Authentication',
    commentLines: [
      'Optional alternate .env file path (also configurable via --config <path>).',
    ],
  },

  // Tool Filtering and Security
  {
    key: 'AZURE_DEVOPS_TOOLSETS',
    defaultValue: 'all',
    section: 'Tool Filtering and Security',
    commentLines: [
      'Comma-separated toolsets or presets: all, pr-review, ci-debug, boards, core,',
      'users, organizations, projects, repositories, work-items, search, pull-requests,',
      'pipelines, wikis, test-plans, work, analytics, events.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_ENABLED_TOOLS',
    defaultValue: '',
    section: 'Tool Filtering and Security',
    commentLines: [
      'Optional comma-separated allowlist of exact tool names intersected after toolsets.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_DISABLED_TOOLS',
    defaultValue: '',
    section: 'Tool Filtering and Security',
    commentLines: [
      'Optional comma-separated denylist of exact tool names removed after enabled tools.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_READ_ONLY',
    defaultValue: 'false',
    section: 'Tool Filtering and Security',
    commentLines: [
      'Set to true for fail-closed read-only mode (exposes 69 read-only tools and blocks',
      'get_work_item_attachment because it writes downloaded files to local disk).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_SPOTLIGHTING',
    defaultValue: 'true',
    section: 'Tool Filtering and Security',
    commentLines: [
      'Wraps untrusted tool output in per-call 128-bit nonce delimiters against prompt injection.',
      'Keep true unless a trusted local client cannot parse Spotlighting wrappers.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_DYNAMIC_WORK_ITEM_SCHEMAS',
    defaultValue: 'true',
    section: 'Tool Filtering and Security',
    commentLines: [
      'Synthesizes process-aware work item outputSchema fields in tools/list when a project is known.',
      'Set to false for air-gapped or zero-network-call tools/list startup.',
    ],
  },

  // Logging
  {
    key: 'AZURE_DEVOPS_LOG_LEVEL',
    defaultValue: 'info',
    section: 'Logging',
    commentLines: [
      'Minimum log level written to stderr (stdout carries MCP stdio JSON-RPC frames):',
      'debug, info, warn, or error. Setting debug prints sanitized startup config.',
    ],
  },
  {
    key: 'LOG_LEVEL',
    defaultValue: 'info',
    section: 'Logging',
    commentLines: [
      'Fallback log level used only when AZURE_DEVOPS_LOG_LEVEL is unset.',
    ],
  },

  // Streamable HTTP Transport and Network Security
  {
    key: 'AZURE_DEVOPS_TRANSPORT',
    defaultValue: 'stdio',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'Transport mode: stdio (local MCP clients) or http (Streamable HTTP server).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_HTTP_HOST',
    defaultValue: '127.0.0.1',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'HTTP listen interface. Non-loopback binds (such as 0.0.0.0) fail closed unless auth is set.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_HTTP_PORT',
    defaultValue: '3000',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'HTTP listen port (0 selects an ephemeral port, valid range 0 to 65535).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_HTTP_PATH',
    defaultValue: '/mcp',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: ['Streamable HTTP endpoint path (must start with /).'],
  },
  {
    key: 'AZURE_DEVOPS_HTTP_MODE',
    defaultValue: 'stateful',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'HTTP session lifecycle: stateful (default) or stateless (required for entra-obo).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_HTTP_JSON_RESPONSE',
    defaultValue: 'false',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'Set to true to return application/json responses instead of Server-Sent Events when possible.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_ALLOWED_HOSTS',
    defaultValue: '<PUBLIC_HOSTNAME>',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'Comma-separated allowed Host header hostnames beyond loopback defaults (DNS rebinding guard).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_ALLOWED_ORIGINS',
    defaultValue: 'https://<PUBLIC_HOSTNAME>',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'Comma-separated allowed Origin headers (scheme://hostname) beyond loopback defaults.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_TRUSTED_PROXIES',
    defaultValue: '<PROXY_IP_OR_CIDR>',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'Comma-separated reverse-proxy IPs or IPv4/IPv6 CIDR ranges trusted for X-Forwarded-For.',
      'Required behind ingress to avoid shared 20-failures/minute auth lockouts.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_HTTP_AUTH_TOKEN',
    defaultValue: '<HTTP_BEARER_TOKEN>',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'Shared Bearer or X-API-Key token protecting /mcp (cannot be combined with entra-obo).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_ALLOW_PER_REQUEST_PAT',
    defaultValue: 'false',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'Opt-in to accept per-request X-Azure-DevOps-PAT headers over Streamable HTTP.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_ALLOW_UNAUTHENTICATED',
    defaultValue: 'false',
    section: 'Streamable HTTP Transport and Network Security',
    commentLines: [
      'Unsafe opt-in allowing non-loopback HTTP binds without Bearer auth or entra-obo.',
    ],
  },

  // Webhooks and Events
  {
    key: 'AZURE_DEVOPS_WEBHOOK_SECRET',
    defaultValue: '<WEBHOOK_SECRET>',
    section: 'Webhooks and Events',
    commentLines: [
      'Shared secret enabling POST /webhooks/ado (endpoint returns HTTP 404 when unset).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_EVENT_POLL_INTERVAL_MS',
    defaultValue: '30000',
    section: 'Webhooks and Events',
    commentLines: ['Event polling interval in milliseconds (minimum 10000).'],
  },
  {
    key: 'AZURE_DEVOPS_EVENT_BUFFER_SIZE',
    defaultValue: '1000',
    section: 'Webhooks and Events',
    commentLines: [
      'Maximum retained events in the in-memory ring buffer (valid range 1 to 10000).',
    ],
  },

  // Microsoft Entra ID On-Behalf-Of (entra-obo)
  {
    key: 'AZURE_DEVOPS_OBO_TENANT_ID',
    defaultValue: '<TENANT_GUID>',
    section: 'Microsoft Entra ID On-Behalf-Of (entra-obo)',
    commentLines: [
      'Microsoft Entra ID tenant GUID (required when AZURE_DEVOPS_AUTH_METHOD=entra-obo).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_OBO_CLIENT_ID',
    defaultValue: '<SERVER_CLIENT_ID>',
    section: 'Microsoft Entra ID On-Behalf-Of (entra-obo)',
    commentLines: [
      'Application (client) GUID of this MCP server app registration.',
    ],
  },
  {
    key: 'AZURE_DEVOPS_OBO_AUDIENCE',
    defaultValue: 'api://<SERVER_CLIENT_ID>',
    section: 'Microsoft Entra ID On-Behalf-Of (entra-obo)',
    commentLines: [
      'Expected token audience URI (defaults to api://<AZURE_DEVOPS_OBO_CLIENT_ID>).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_OBO_REQUIRED_SCOPE',
    defaultValue: 'Mcp.Invoke',
    section: 'Microsoft Entra ID On-Behalf-Of (entra-obo)',
    commentLines: [
      'Delegated scope required in caller access tokens (defaults to Mcp.Invoke).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID',
    defaultValue: '<MANAGED_IDENTITY_CLIENT_ID>',
    section: 'Microsoft Entra ID On-Behalf-Of (entra-obo)',
    commentLines: [
      'User-assigned Managed Identity GUID with a federated credential (recommended OBO credential).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH',
    defaultValue: '/path/to/obo-cert.pem',
    section: 'Microsoft Entra ID On-Behalf-Of (entra-obo)',
    commentLines: [
      'PEM certificate and private key path (set exactly one OBO credential).',
    ],
  },
  {
    key: 'AZURE_DEVOPS_OBO_CLIENT_SECRET',
    defaultValue: '<OBO_CLIENT_SECRET>',
    section: 'Microsoft Entra ID On-Behalf-Of (entra-obo)',
    commentLines: [
      'App registration client secret for local development only (set exactly one OBO credential).',
    ],
  },

  // Azure Identity Service Principal (azure-identity)
  {
    key: 'AZURE_TENANT_ID',
    defaultValue: '<TENANT_GUID>',
    section: 'Azure Identity Service Principal (azure-identity)',
    commentLines: [
      'Microsoft Entra ID tenant GUID for automated service principal auth.',
    ],
  },
  {
    key: 'AZURE_CLIENT_ID',
    defaultValue: '<CLIENT_GUID>',
    section: 'Azure Identity Service Principal (azure-identity)',
    commentLines: [
      'Microsoft Entra ID application (client) GUID for service principal auth.',
    ],
  },
  {
    key: 'AZURE_CLIENT_SECRET',
    defaultValue: '<CLIENT_SECRET>',
    section: 'Azure Identity Service Principal (azure-identity)',
    commentLines: [
      'Microsoft Entra ID client secret for service principal auth.',
    ],
  },
];

export const SELF_DOCUMENTING_ENV_VARS: readonly string[] =
  SELF_DOCUMENTING_ENV_SPECS.map((s) => s.key);

/**
 * Format a single value safely for Node.js `process.loadEnvFile()` (dotenv syntax).
 * Rejects CR/LF/NUL characters to prevent line injection into `.env` files.
 */
export function formatDotEnvValue(raw: string, keyName: string): string {
  if (/[\r\n\0]/.test(raw)) {
    throw new AzureDevOpsValidationError(
      `Invalid value for ${keyName}: control characters (CR, LF, NUL) are not allowed in .env files`,
    );
  }
  if (raw === '') {
    return '';
  }
  // Quote if value has leading/trailing whitespace, quotes, hash, dollar, backslash,
  // or spaces so Node's process.loadEnvFile() round-trips the value verbatim.
  const needsQuotes =
    /^\s|\s$|[\s"'#`\\$]/.test(raw) || raw.startsWith('=') || raw.includes(';');
  if (!needsQuotes) {
    return raw;
  }
  // Single quotes in Node's process.loadEnvFile() preserve everything verbatim except `'`.
  if (!raw.includes("'")) {
    return `'${raw}'`;
  }
  // Backticks in Node's process.loadEnvFile() also preserve everything verbatim except `` ` ``.
  if (!raw.includes('`')) {
    return `\`${raw}\``;
  }
  // Double quotes do not interpret backslashes except `\n` -> newline, so allow only when safe.
  if (!raw.includes('"') && !raw.includes('\\n')) {
    return `"${raw}"`;
  }
  // Unquoted fallback works when there is no `#`, no leading/trailing space, and no leading quote.
  if (!raw.includes('#') && !/^\s|\s$/.test(raw) && !/^["'`]/.test(raw)) {
    return raw;
  }
  throw new AzureDevOpsValidationError(
    `Value for ${keyName} cannot be represented safely in .env syntax because it combines single quotes, backticks, and double quotes or '#'. Pass it via the host environment instead.`,
  );
}

/**
 * Render a Squid/Privoxy-style self-documenting `ado-mcp.env` file:
 * active settings uncommented at the top, followed by the required/defaults divider,
 * followed by every optional setting documented right above its commented default.
 */
export function renderSelfDocumentingEnvFile(
  values: EnvTemplateValues,
): string {
  const active = new Map<string, string>();
  active.set('AZURE_DEVOPS_ORG_URL', values.orgUrl);
  active.set('AZURE_DEVOPS_AUTH_METHOD', values.authMethod);

  if (values.pat !== undefined && values.pat.length > 0) {
    active.set('AZURE_DEVOPS_PAT', values.pat);
  }
  if (values.apiVersion !== undefined && values.apiVersion.length > 0) {
    active.set('AZURE_DEVOPS_API_VERSION', values.apiVersion);
  }
  if (values.defaultProject !== undefined && values.defaultProject.length > 0) {
    active.set('AZURE_DEVOPS_DEFAULT_PROJECT', values.defaultProject);
  }
  if (
    values.toolsets !== undefined &&
    values.toolsets.length > 0 &&
    values.toolsets !== 'all'
  ) {
    active.set('AZURE_DEVOPS_TOOLSETS', values.toolsets);
  }
  if (values.readOnly === true) {
    active.set('AZURE_DEVOPS_READ_ONLY', 'true');
  }
  if (values.spotlighting === false) {
    active.set('AZURE_DEVOPS_SPOTLIGHTING', 'false');
  }
  if (values.transport === 'http') {
    active.set('AZURE_DEVOPS_TRANSPORT', 'http');
    if (values.httpHost) {
      active.set('AZURE_DEVOPS_HTTP_HOST', values.httpHost);
    }
    if (values.httpPort !== undefined) {
      active.set('AZURE_DEVOPS_HTTP_PORT', String(values.httpPort));
    }
    if (values.httpMode) {
      active.set('AZURE_DEVOPS_HTTP_MODE', values.httpMode);
    }
    if (values.allowedHosts) {
      active.set('AZURE_DEVOPS_ALLOWED_HOSTS', values.allowedHosts);
    }
    if (values.trustedProxies) {
      active.set('AZURE_DEVOPS_TRUSTED_PROXIES', values.trustedProxies);
    }
    if (values.httpAuthToken) {
      active.set('AZURE_DEVOPS_HTTP_AUTH_TOKEN', values.httpAuthToken);
    }
  }
  if (values.authMethod === 'entra-obo') {
    if (values.oboTenantId) {
      active.set('AZURE_DEVOPS_OBO_TENANT_ID', values.oboTenantId);
    }
    if (values.oboClientId) {
      active.set('AZURE_DEVOPS_OBO_CLIENT_ID', values.oboClientId);
    }
    if (values.oboManagedIdentityClientId) {
      active.set(
        'AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID',
        values.oboManagedIdentityClientId,
      );
    }
  }

  const lines: string[] = [
    '# ============================================================================',
    '# Azure DevOps MCP Server: Self-Documenting Configuration (ado-mcp.env)',
    '# ============================================================================',
    '# Active settings are uncommented below. Every other option is documented and',
    '# commented out beneath the divider. Remove the leading `# ` to enable it.',
    '#',
    '# Inspect active settings only:',
    '#   grep -vE "^\\s*(#|$)" ado-mcp.env',
    '# Keep permissions restricted to your user:',
    '#   chmod 600 ado-mcp.env',
    '# ============================================================================',
    '',
    '# --- Active Configuration ---',
  ];

  for (const [key, val] of active.entries()) {
    lines.push(`${key}=${formatDotEnvValue(val, key)}`);
  }

  lines.push(
    '',
    '# ============================================================================',
    '# The values below this line do not need to be changed',
    '# ============================================================================',
  );

  let currentSection = '';
  for (const spec of SELF_DOCUMENTING_ENV_SPECS) {
    if (active.has(spec.key)) {
      continue;
    }
    if (spec.section !== currentSection) {
      currentSection = spec.section;
      lines.push('', `# --- ${currentSection} ---`);
    }
    lines.push('');
    for (const comment of spec.commentLines) {
      lines.push(`# ${comment}`);
    }
    const formattedDefault =
      spec.defaultValue === ''
        ? ''
        : formatDotEnvValue(spec.defaultValue, spec.key);
    lines.push(`# ${spec.key}=${formattedDefault}`);
  }

  lines.push('');
  return lines.join('\n');
}
