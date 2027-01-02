import type { ApiErrorResponse } from '../errors/index.ts';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsRateLimitError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../errors/index.ts';
import {
  buildRequestUrl,
  extractContinuationToken,
  extractETag,
  extractHeader,
  extractRawETag,
  isSameOrigin,
  parseRetryAfterValue,
  sanitizeUrlForError,
} from './http-primitives.ts';

export {
  buildRequestUrl,
  extractContinuationToken,
  extractETag,
  extractHeader,
  extractRawETag,
  isSameOrigin,
  parseRetryAfterValue,
  sanitizeUrlForError,
};

export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_HTTP_RESPONSE_BYTES = 25 * 1024 * 1024; // 25 MiB

export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'OPTIONS';
export type HttpResponseType = 'json' | 'text' | 'arraybuffer';

export interface HttpRequestOptions {
  method?: HttpMethod;
  url: string;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
  responseType?: HttpResponseType;
  timeoutMs?: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
}

export interface HttpResponse<T = unknown> {
  status: number;
  headers: Record<string, string>;
  data: T;
}

/**
 * Typed HTTP error produced by HttpClient.
 * Intentionally omits request headers and authorization credentials so
 * secrets can never leak into logs or serialized Error.cause chains.
 */
export class HttpError extends Error {
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly responseData: unknown;
  readonly headers: Record<string, string>;

  constructor(params: {
    message: string;
    status: number;
    statusText: string;
    url: string;
    responseData?: unknown;
    headers?: Record<string, string>;
  }) {
    super(params.message);
    this.name = 'HttpError';
    this.status = params.status;
    this.statusText = params.statusText;
    this.url = sanitizeUrlForError(params.url);
    this.responseData = params.responseData;
    this.headers = params.headers ?? {};
  }
}

export function isHttpError(error: unknown): error is HttpError {
  return error instanceof HttpError;
}

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

export async function readBoundedResponseBuffer(
  response: Response,
  maxBytes: number,
  safeUrl: string,
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      if (response.body) {
        await response.body.cancel().catch(() => undefined);
      }
      throw new AzureDevOpsError(
        `Response from ${safeUrl} (${declared} bytes) exceeds maximum allowed size of ${maxBytes} bytes`,
      );
    }
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new AzureDevOpsError(
        `Response from ${safeUrl} (${ab.byteLength} bytes) exceeds maximum allowed size of ${maxBytes} bytes`,
      );
    }
    return Buffer.from(ab);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let finished = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          finished = true;
          await reader.cancel().catch(() => undefined);
          throw new AzureDevOpsError(
            `Response from ${safeUrl} exceeded maximum allowed size of ${maxBytes} bytes`,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    if (!finished) {
      void reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes);
}

function tryParseJson(text: string): unknown {
  if (text.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function extractErrorMessage(data: unknown, fallback: string): string {
  if (
    typeof data === 'object' &&
    data !== null &&
    'message' in data &&
    typeof data.message === 'string' &&
    data.message.trim().length > 0
  ) {
    return data.message;
  }
  return fallback;
}

/**
 * Parse an HTTP `Retry-After` header (RFC 9110 §10.2.3) into a guaranteed valid,
 * bounded `Date` in `[now, now + 24h]`, falling back to `now + 60s` on malformed values.
 */
export function parseRetryAfterDate(
  headers: Record<string, string>,
  nowMs: number = Date.now(),
): Date {
  return parseRetryAfterValue(extractHeader(headers, 'retry-after'), nowMs);
}

function toApiErrorResponse(data: unknown): ApiErrorResponse | undefined {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return undefined;
  }
  const record: ApiErrorResponse = {};
  for (const [key, value] of Object.entries(data)) {
    record[key] = value;
  }
  return record;
}

/**
 * Convert an HttpError (or unknown HTTP/network failure) into the canonical
 * AzureDevOpsError subtype without leaking credentials.
 */
export function mapHttpErrorToAzureDevOpsError(
  error: unknown,
  context: string,
): AzureDevOpsError {
  if (error instanceof AzureDevOpsError) {
    return error;
  }

  if (isHttpError(error)) {
    const message = extractErrorMessage(error.responseData, error.message);
    const apiData = toApiErrorResponse(error.responseData);

    switch (error.status) {
      case 400:
      case 412:
        return new AzureDevOpsValidationError(
          `Invalid request while ${context}: ${message}`,
          apiData,
        );
      case 203:
      case 401:
        return new AzureDevOpsAuthenticationError(
          `Authentication failed while ${context}: ${message}`,
        );
      case 403:
        return new AzureDevOpsPermissionError(
          `Permission denied while ${context}: ${message}`,
        );
      case 404:
        return new AzureDevOpsResourceNotFoundError(
          `Resource not found while ${context}: ${message}`,
        );
      case 429:
        return new AzureDevOpsRateLimitError(
          `Rate limit exceeded while ${context}: ${message}`,
          parseRetryAfterDate(error.headers),
        );
      default:
        return new AzureDevOpsError(`Failed while ${context}: ${message}`);
    }
  }

  return new AzureDevOpsError(
    `Unexpected error while ${context}: ${error instanceof Error ? error.message : String(error)}`,
  );
}

export interface HttpClient {
  request<T = unknown>(options: HttpRequestOptions): Promise<HttpResponse<T>>;
  get<T = unknown>(
    url: string,
    options?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
  ): Promise<HttpResponse<T>>;
  post<T = unknown>(
    url: string,
    body?: unknown,
    options?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
  ): Promise<HttpResponse<T>>;
  put<T = unknown>(
    url: string,
    body?: unknown,
    options?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
  ): Promise<HttpResponse<T>>;
}

export interface HttpClientConfig {
  fetchFn?: typeof fetch;
  defaultTimeoutMs?: number;
  maxResponseBytes?: number;
}

function decodeResponsePayload<T>(
  buffer: Buffer,
  responseType: HttpResponseType,
  safeUrl: string,
): T {
  let payload: unknown;
  if (responseType === 'arraybuffer') {
    payload = buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength,
    );
  } else {
    const text = buffer.toString('utf8');
    if (responseType === 'text') {
      payload = text;
    } else if (text.trim().length === 0) {
      payload = undefined;
    } else {
      try {
        payload = JSON.parse(text);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new AzureDevOpsError(
          `Invalid JSON response from ${safeUrl}: ${detail}`,
        );
      }
    }
  }
  // Single HTTP deserialization boundary for generic HttpClient.request<T> callers.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return payload as T;
}

/**
 * Create a zero-dependency HTTP client backed by Node.js 22 native fetch.
 */
export function createHttpClient(config: HttpClientConfig = {}): HttpClient {
  const fetchFn = config.fetchFn ?? globalThis.fetch;
  const defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const defaultMaxBytes =
    config.maxResponseBytes ?? DEFAULT_MAX_HTTP_RESPONSE_BYTES;

  const request = async <T = unknown>(
    options: HttpRequestOptions,
  ): Promise<HttpResponse<T>> => {
    const method = options.method ?? 'GET';
    const fullUrl = buildRequestUrl(options.url, options.query);
    const safeUrl = sanitizeUrlForError(fullUrl);
    const responseType = options.responseType ?? 'json';
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const maxBytes = options.maxResponseBytes ?? defaultMaxBytes;

    const headers: Record<string, string> = { ...options.headers };
    let serializedBody: string | undefined;

    if (options.body !== undefined) {
      if (typeof options.body === 'string') {
        serializedBody = options.body;
      } else {
        serializedBody = JSON.stringify(options.body);
        if (!extractHeader(headers, 'content-type')) {
          headers['Content-Type'] = 'application/json';
        }
      }
    }

    const timeoutSignal =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    const signal =
      options.signal && timeoutSignal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : (options.signal ?? timeoutSignal);

    const response = await fetchFn(fullUrl, {
      method,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      ...(signal !== undefined ? { signal } : {}),
    });

    const responseHeaders = headersToRecord(response.headers);
    const contentType = (responseHeaders['content-type'] ?? '').toLowerCase();

    // Azure DevOps REST APIs return HTTP 203 Non-Authoritative Information with an
    // HTML sign-in page when a PAT is invalid or expired. Treat this as auth failure
    // rather than silently returning HTML cast as JSON/text.
    const isAuthRedirect203 =
      response.status === 203 &&
      (contentType.includes('text/html') || responseType === 'json');

    if (!response.ok || isAuthRedirect203) {
      const errorBuf = await readBoundedResponseBuffer(
        response,
        Math.min(maxBytes, 1024 * 1024),
        safeUrl,
      ).catch(() => Buffer.alloc(0));
      const errorText = errorBuf.toString('utf8');
      const errorData = tryParseJson(errorText);
      const fallbackMessage = isAuthRedirect203
        ? 'HTTP 203 Non-Authoritative Information (sign-in required; check PAT or credentials)'
        : `HTTP ${response.status} ${response.statusText || 'Error'}`.trim();
      const message = extractErrorMessage(errorData, fallbackMessage);

      throw new HttpError({
        message,
        status: response.status,
        statusText: response.statusText,
        url: fullUrl,
        responseData: errorData,
        headers: responseHeaders,
      });
    }

    if (response.status === 204) {
      if (response.body) {
        await response.body.cancel().catch(() => undefined);
      }
      return {
        status: response.status,
        headers: responseHeaders,
        data: decodeResponsePayload<T>(Buffer.alloc(0), responseType, safeUrl),
      };
    }

    const buffer = await readBoundedResponseBuffer(response, maxBytes, safeUrl);
    return {
      status: response.status,
      headers: responseHeaders,
      data: decodeResponsePayload<T>(buffer, responseType, safeUrl),
    };
  };

  return {
    request,
    get: <T = unknown>(
      url: string,
      options?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
    ) => request<T>({ ...options, method: 'GET', url }),
    post: <T = unknown>(
      url: string,
      body?: unknown,
      options?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
    ) => request<T>({ ...options, method: 'POST', url, body }),
    put: <T = unknown>(
      url: string,
      body?: unknown,
      options?: Omit<HttpRequestOptions, 'method' | 'url' | 'body'>,
    ) => request<T>({ ...options, method: 'PUT', url, body }),
  };
}
