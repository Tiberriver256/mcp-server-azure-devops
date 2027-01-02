import { randomUUID } from 'node:crypto';
import { AzureDevOpsError } from '../../shared/errors/azure-devops-errors.ts';
import {
  HttpError,
  isHttpError,
  mapHttpErrorToAzureDevOpsError,
} from '../../shared/http/http-client.ts';
import {
  buildRequestUrl,
  extractHeader,
} from '../../shared/http/http-primitives.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';
import {
  buildSingleOpBatchPayload,
  extractODataServiceRelativeTarget,
  mapAnalyticsStatusError,
  parseSingleOpBatchResponse,
} from './odata-guardrails.ts';
import { MAX_ODATA_GET_URL_LENGTH } from './types.ts';
import type { ODataVersion } from './types.ts';

/**
 * Map an Azure DevOps Analytics HTTP/fetch error into an actionable
 * `AzureDevOpsError` with Analytics-specific guidance (404 disabled/extension/version,
 * 403 View analytics / vso.analytics, 429 throttling, TF400733 timeout, VS403* codes).
 */
export function mapAnalyticsHttpError(
  error: unknown,
  context: string,
  version: ODataVersion,
  nowMs: number = Date.now(),
): AzureDevOpsError {
  if (error instanceof AzureDevOpsError) {
    return error;
  }

  if (isHttpError(error)) {
    return mapAnalyticsStatusError({
      status: error.status,
      message: error.message,
      responseData: error.responseData,
      headers: error.headers,
      context,
      version,
      nowMs,
    });
  }

  if (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  ) {
    return new AzureDevOpsError(
      `Analytics query timed out while ${context} (TF400733 / client timeout): ${error.message}. Narrow the date range or aggregate server-side with '$apply'.`,
    );
  }

  return mapHttpErrorToAzureDevOpsError(error, context);
}

/**
 * Execute an authenticated Analytics HTTP request via `ctx.http`, using
 * `ctx.getAuthHeader()` and mapping failures through `mapAnalyticsHttpError`.
 */
export async function executeAnalyticsHttpRequest<T>(
  ctx: ToolContext,
  options: {
    readonly method: 'GET' | 'POST';
    readonly url: string;
    readonly query?: Record<string, string | number | boolean | undefined>;
    readonly headers?: Record<string, string>;
    readonly body?: string;
    readonly responseType: 'json' | 'text';
    readonly context: string;
    readonly version: ODataVersion;
  },
): Promise<{ status: number; headers: Record<string, string>; data: T }> {
  try {
    const authHeader = await ctx.getAuthHeader();
    return await ctx.http.request<T>({
      method: options.method,
      url: options.url,
      ...(options.query !== undefined ? { query: options.query } : {}),
      ...(options.body !== undefined ? { body: options.body } : {}),
      responseType: options.responseType,
      headers: {
        ...options.headers,
        Authorization: authHeader,
      },
    });
  } catch (error) {
    throw mapAnalyticsHttpError(error, options.context, options.version);
  }
}

export interface ExecuteODataGetOrBatchParams {
  readonly odataBaseUrl: string;
  readonly url: string;
  readonly query?: Record<string, string | number | boolean | undefined>;
  readonly version: ODataVersion;
  readonly context: string;
}

/**
 * Execute a validated OData GET request (initial entity query or same-origin
 * `@odata.nextLink` page) either via direct GET (when <= 2,800 chars) or
 * transparently upgraded to a single-operation `POST .../$batch` (avoiding
 * Azure DevOps' misleading 404 on overlong GET URLs).
 */
export async function executeODataGetOrBatch(
  ctx: ToolContext,
  params: ExecuteODataGetOrBatchParams,
): Promise<{ payload: unknown; usedBatch: boolean }> {
  const fullGetUrl = buildRequestUrl(params.url, params.query);

  if (fullGetUrl.length <= MAX_ODATA_GET_URL_LENGTH) {
    const response = await executeAnalyticsHttpRequest<unknown>(ctx, {
      method: 'GET',
      url: params.url,
      ...(params.query !== undefined ? { query: params.query } : {}),
      headers: {
        Accept: 'application/json',
      },
      responseType: 'json',
      context: params.context,
      version: params.version,
    });
    return { payload: response.data, usedBatch: false };
  }

  const relativeTarget = extractODataServiceRelativeTarget(
    fullGetUrl,
    params.odataBaseUrl,
  );
  const batchPayload = buildSingleOpBatchPayload(
    relativeTarget,
    `batch_${randomUUID()}`,
  );
  const batchUrl = `${params.odataBaseUrl}/$batch`;

  const response = await executeAnalyticsHttpRequest<string>(ctx, {
    method: 'POST',
    url: batchUrl,
    body: batchPayload.body,
    headers: {
      'Content-Type': batchPayload.contentType,
      Accept: 'multipart/mixed, application/json',
    },
    responseType: 'text',
    context: `${params.context} via $batch`,
    version: params.version,
  });

  const inner = parseSingleOpBatchResponse(
    response.data,
    extractHeader(response.headers, 'content-type'),
  );

  if (inner.status >= 400) {
    throw mapAnalyticsHttpError(
      new HttpError({
        message: `HTTP ${inner.status} ${inner.statusText || 'Error'}`.trim(),
        status: inner.status,
        statusText: inner.statusText,
        url: batchUrl,
        responseData: inner.data,
        headers: inner.headers,
      }),
      `${params.context} via $batch`,
      params.version,
    );
  }

  return { payload: inner.data, usedBatch: true };
}
