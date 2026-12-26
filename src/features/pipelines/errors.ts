import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/index.ts';
import {
  isHttpError,
  mapHttpErrorToAzureDevOpsError,
} from '../../shared/http/http-client.ts';
import {
  PIPELINES_UNSUPPORTED_ERROR_MESSAGE,
  isUnsupportedPipelinesLocationError,
} from './api-version.ts';

export interface MapPipelineErrorOptions {
  readonly notFoundPrefix: string;
  readonly fallbackPrefix: string;
  readonly httpErrorContext?: string;
  readonly checkUnsupportedLocation?: boolean;
  readonly caseSensitiveMatching?: boolean;
}

/**
 * Convert SDK / REST / HTTP errors thrown by pipeline feature modules into
 * typed AzureDevOpsError subclasses while preserving caller-specific message
 * prefixes and matching semantics.
 */
export function mapPipelineError(
  error: unknown,
  options: MapPipelineErrorOptions,
): never {
  if (error instanceof AzureDevOpsError) {
    throw error;
  }

  if (options.httpErrorContext && isHttpError(error)) {
    throw mapHttpErrorToAzureDevOpsError(error, options.httpErrorContext);
  }

  if (
    options.checkUnsupportedLocation &&
    isUnsupportedPipelinesLocationError(error)
  ) {
    throw new AzureDevOpsValidationError(PIPELINES_UNSUPPORTED_ERROR_MESSAGE);
  }

  if (error instanceof Error) {
    const message = options.caseSensitiveMatching
      ? error.message
      : error.message.toLowerCase();
    const isAuthError = options.caseSensitiveMatching
      ? message.includes('Authentication') ||
        message.includes('Unauthorized') ||
        message.includes('401')
      : message.includes('authentication') ||
        message.includes('unauthorized') ||
        message.includes('401');

    if (isAuthError) {
      throw new AzureDevOpsAuthenticationError(
        `Failed to authenticate: ${error.message}`,
      );
    }

    if (
      message.includes('not found') ||
      message.includes('does not exist') ||
      message.includes('404')
    ) {
      throw new AzureDevOpsResourceNotFoundError(
        `${options.notFoundPrefix}: ${error.message}`,
      );
    }
  }

  throw new AzureDevOpsError(
    `${options.fallbackPrefix}: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
}
