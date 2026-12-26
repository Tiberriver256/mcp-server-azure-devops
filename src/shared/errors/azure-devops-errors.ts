/**
 * Base error class for Azure DevOps API errors.
 * All specific Azure DevOps errors should extend this class.
 *
 * @class AzureDevOpsError
 * @extends {Error}
 */
export class AzureDevOpsError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AzureDevOpsError';
  }
}

/**
 * Error thrown when authentication with Azure DevOps fails.
 * This can occur due to invalid credentials, expired tokens, or network issues.
 *
 * @class AzureDevOpsAuthenticationError
 * @extends {AzureDevOpsError}
 */
export class AzureDevOpsAuthenticationError extends AzureDevOpsError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AzureDevOpsAuthenticationError';
  }
}

/**
 * Type for API response error details
 */
export type ApiErrorResponse = {
  message?: string;
  statusCode?: number;
  details?: unknown;
  [key: string]: unknown;
};

/**
 * Error thrown when input validation fails.
 * This includes invalid parameters, malformed requests, or missing required fields.
 *
 * @class AzureDevOpsValidationError
 * @extends {AzureDevOpsError}
 * @property {ApiErrorResponse} [response] - The raw response from the API containing validation details
 */
export class AzureDevOpsValidationError extends AzureDevOpsError {
  response?: ApiErrorResponse;

  constructor(
    message: string,
    response?: ApiErrorResponse,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'AzureDevOpsValidationError';
    this.response = response;
  }
}

/**
 * Error thrown when a requested resource is not found.
 * This can occur when trying to access non-existent projects, repositories, or work items.
 *
 * @class AzureDevOpsResourceNotFoundError
 * @extends {AzureDevOpsError}
 */
export class AzureDevOpsResourceNotFoundError extends AzureDevOpsError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AzureDevOpsResourceNotFoundError';
  }
}

/**
 * Error thrown when the user lacks permissions for an operation.
 * This occurs when trying to access or modify resources without proper authorization.
 *
 * @class AzureDevOpsPermissionError
 * @extends {AzureDevOpsError}
 */
export class AzureDevOpsPermissionError extends AzureDevOpsError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AzureDevOpsPermissionError';
  }
}

/**
 * Error thrown when the API rate limit is exceeded.
 * Contains information about when the rate limit will reset.
 *
 * @class AzureDevOpsRateLimitError
 * @extends {AzureDevOpsError}
 * @property {Date} resetAt - The time when the rate limit will reset
 */
export class AzureDevOpsRateLimitError extends AzureDevOpsError {
  resetAt: Date;

  constructor(message: string, resetAt: Date, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AzureDevOpsRateLimitError';
    this.resetAt = resetAt;
  }
}

/**
 * Helper function to check if an error is an Azure DevOps error.
 * Useful for type narrowing in catch blocks.
 *
 * @param {unknown} error - The error to check
 * @returns {boolean} True if the error is an Azure DevOps error
 *
 * @example
 * try {
 *   // Some Azure DevOps operation
 * } catch (error) {
 *   if (isAzureDevOpsError(error)) {
 *     // Handle Azure DevOps specific error
 *   } else {
 *     // Handle other errors
 *   }
 * }
 */
export function isAzureDevOpsError(error: unknown): error is AzureDevOpsError {
  return error instanceof AzureDevOpsError;
}

/**
 * Format an Azure DevOps error for display.
 * Provides a consistent error message format across different error types.
 *
 * @param {unknown} error - The error to format
 * @returns {string} A formatted error message
 *
 * @example
 * try {
 *   // Some Azure DevOps operation
 * } catch (error) {
 *   console.error(formatAzureDevOpsError(error));
 * }
 */
export function formatAzureDevOpsError(error: unknown): string {
  // Handle non-error objects
  if (error === null) {
    return 'null';
  }

  if (error === undefined) {
    return 'undefined';
  }

  if (typeof error === 'string') {
    return error;
  }

  if (typeof error === 'number' || typeof error === 'boolean') {
    return String(error);
  }

  // Handle error-like objects
  const errorName =
    typeof error === 'object' && 'name' in error && error.name
      ? String(error.name)
      : 'Unknown';
  const errorMessage =
    typeof error === 'object' && 'message' in error && error.message
      ? String(error.message)
      : 'Unknown error';
  let message = `${errorName}: ${errorMessage}`;

  if (error instanceof AzureDevOpsValidationError) {
    if (error.response) {
      message += `\nResponse: ${JSON.stringify(error.response)}`;
    } else {
      message += '\nNo response details available';
    }
  } else if (error instanceof AzureDevOpsRateLimitError) {
    const resetLabel = Number.isFinite(error.resetAt.getTime())
      ? error.resetAt.toISOString()
      : 'unknown';
    message += `\nReset at: ${resetLabel}`;
  }

  return message;
}

/**
 * Scrub Authorization header values and URL-embedded credentials from any
 * error message or stack trace before emitting to stderr or MCP tool output.
 */
export function redactSecrets(input: string): string {
  return input
    .replace(
      /(authorization["']?\s*[:=]\s*["']?(?:basic|bearer)\s+)[^\s"',;}\])]+/gi,
      '$1[REDACTED]',
    )
    .replace(/\b(Basic|Bearer)\s+[A-Za-z0-9+/=._-]{16,}/gi, '$1 [REDACTED]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[REDACTED]@');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Extract a numeric HTTP status code from an unknown error object.
 * Checks `error.statusCode` first, then `error.response.status`.
 *
 * @param {unknown} error - The error to inspect
 * @returns {number | undefined} The numeric HTTP status code, or undefined if not present
 */
export function extractErrorStatusCode(error: unknown): number | undefined {
  if (!isRecord(error)) {
    return undefined;
  }

  if (typeof error.statusCode === 'number') {
    return error.statusCode;
  }

  if (isRecord(error.response) && typeof error.response.status === 'number') {
    return error.response.status;
  }

  return undefined;
}

/**
 * Determine whether an unknown error represents an HTTP 404 Not Found response.
 *
 * @param {unknown} error - The error to inspect
 * @returns {boolean} True when `error.statusCode === 404` or `error.response?.status === 404`
 */
export function isNotFoundError(error: unknown): boolean {
  if (!isRecord(error)) {
    return false;
  }

  if (error.statusCode === 404) {
    return true;
  }

  return isRecord(error.response) && error.response.status === 404;
}
