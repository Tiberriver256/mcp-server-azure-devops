import {
  AzureDevOpsValidationError,
  redactSecrets,
} from './errors/azure-devops-errors.ts';

/**
 * RFC 5424 syslog severity levels supported by MCP `logging/setLevel` and
 * `notifications/message`, ordered from least severe (`debug`) to most severe
 * (`emergency`).
 */
export const MCP_LOG_LEVELS = [
  'debug',
  'info',
  'notice',
  'warning',
  'error',
  'critical',
  'alert',
  'emergency',
] as const;

export type McpLogLevel = (typeof MCP_LOG_LEVELS)[number];

export const DEFAULT_MCP_LOG_LEVEL: McpLogLevel = 'warning';

export const MCP_LOG_LEVEL_SEVERITY: Readonly<Record<McpLogLevel, number>> = {
  debug: 0,
  info: 1,
  notice: 2,
  warning: 3,
  error: 4,
  critical: 5,
  alert: 6,
  emergency: 7,
};

export interface McpLogNotificationParams {
  readonly level: McpLogLevel;
  readonly logger?: string;
  readonly data: unknown;
}

export interface FormatMcpLogNotificationInput {
  readonly level: McpLogLevel;
  readonly logger?: string;
  readonly data: unknown;
}

const DEFAULT_MAX_REDACTION_DEPTH = 6;

export function isMcpLogLevel(value: unknown): value is McpLogLevel {
  return (
    typeof value === 'string' && Object.hasOwn(MCP_LOG_LEVEL_SEVERITY, value)
  );
}

export function parseMcpLogLevel(value: unknown): McpLogLevel {
  if (!isMcpLogLevel(value)) {
    throw new AzureDevOpsValidationError(
      `Invalid MCP log level "${String(value)}". Expected one of: ${MCP_LOG_LEVELS.join(', ')}.`,
    );
  }
  return value;
}

export function compareMcpLogLevels(a: McpLogLevel, b: McpLogLevel): number {
  return MCP_LOG_LEVEL_SEVERITY[a] - MCP_LOG_LEVEL_SEVERITY[b];
}

/**
 * Return true iff a log message at `messageLevel` meets or exceeds the
 * session's minimum threshold (`minLevel`, defaulting to `warning`).
 */
export function shouldEmitMcpLog(
  messageLevel: McpLogLevel,
  minLevel: McpLogLevel = DEFAULT_MCP_LOG_LEVEL,
): boolean {
  return (
    MCP_LOG_LEVEL_SEVERITY[messageLevel] >= MCP_LOG_LEVEL_SEVERITY[minLevel]
  );
}

function sanitizeRecursive(
  value: unknown,
  depth: number,
  maxDepth: number,
  seen: Set<object>,
): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value);
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value !== 'object') {
    return redactSecrets(String(value));
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  if (depth >= maxDepth) {
    return '[Truncated]';
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) =>
        sanitizeRecursive(item, depth + 1, maxDepth, seen),
      );
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizeRecursive(entry, depth + 1, maxDepth, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Recursively redact secrets from structured MCP log notification payloads
 * without mutating the input.
 */
export function sanitizeMcpLogData(
  data: unknown,
  maxDepth: number = DEFAULT_MAX_REDACTION_DEPTH,
): unknown {
  const safeDepth =
    Number.isInteger(maxDepth) && maxDepth >= 0
      ? maxDepth
      : DEFAULT_MAX_REDACTION_DEPTH;
  return sanitizeRecursive(data, 0, safeDepth, new Set<object>());
}

/**
 * Construct a redacted `notifications/message` params payload.
 */
export function formatMcpLogNotification(
  input: FormatMcpLogNotificationInput,
): McpLogNotificationParams {
  const logger = input.logger?.trim();
  return {
    level: input.level,
    ...(logger && logger.length > 0 ? { logger } : {}),
    data: sanitizeMcpLogData(input.data),
  };
}
