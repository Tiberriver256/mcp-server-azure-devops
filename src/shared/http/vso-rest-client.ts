import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../errors/index.ts';
import { extractContinuationToken } from './http-client.ts';

export interface VsoVersioningData {
  requestUrl?: string | undefined;
  apiVersion?: string | undefined;
}

export interface VsoRestResponse<T> {
  statusCode?: number;
  result: T;
  headers?: Record<string, unknown>;
}

export interface VsoRestClientLike {
  vsoClient?: {
    getVersioningData?: (
      apiVersion: string,
      area: string,
      locationId: string,
      routeValues?: Record<string, unknown>,
      queryParams?: Record<string, unknown>,
    ) => Promise<VsoVersioningData>;
  };
  createRequestOptions?: (
    contentType: string,
    apiVersion: string,
  ) => Record<string, unknown>;
  rest?: {
    get?: <T>(
      url: string,
      options?: Record<string, unknown>,
    ) => Promise<VsoRestResponse<T>>;
    del?: <T>(
      url: string,
      options?: Record<string, unknown>,
    ) => Promise<VsoRestResponse<T>>;
  };
  formatResponse?: (
    data: unknown,
    typeInfo: unknown,
    isCollection: boolean,
  ) => unknown;
}

export interface VsoRestGetClientLike {
  vsoClient: {
    getVersioningData: (
      apiVersion: string,
      area: string,
      locationId: string,
      routeValues?: Record<string, unknown>,
      queryParams?: Record<string, unknown>,
    ) => Promise<VsoVersioningData>;
  };
  createRequestOptions: (
    contentType: string,
    apiVersion: string,
  ) => Record<string, unknown>;
  rest: {
    get: <T>(
      url: string,
      options?: Record<string, unknown>,
    ) => Promise<VsoRestResponse<T>>;
  };
  formatResponse?: (
    data: unknown,
    typeInfo: unknown,
    isCollection: boolean,
  ) => unknown;
}

export interface VsoRestDelClientLike {
  vsoClient: {
    getVersioningData: (
      apiVersion: string,
      area: string,
      locationId: string,
      routeValues?: Record<string, unknown>,
      queryParams?: Record<string, unknown>,
    ) => Promise<VsoVersioningData>;
  };
  createRequestOptions: (
    contentType: string,
    apiVersion: string,
  ) => Record<string, unknown>;
  rest: {
    del: <T>(
      url: string,
      options?: Record<string, unknown>,
    ) => Promise<VsoRestResponse<T>>;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isArrayOf<T>(value: unknown): value is T[] {
  return Array.isArray(value);
}

function stripUndefinedQueryParams(
  queryParams?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!queryParams) {
    return undefined;
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(queryParams)) {
    if (value !== undefined) {
      clean[key] = value;
    }
  }
  return clean;
}

/**
 * Runtime capability guard verifying that a `VsoClient`-backed API client
 * supports versioned REST `GET` calls. `formatResponse` remains optional.
 */
export function hasVsoRestGet(client: unknown): client is VsoRestGetClientLike {
  if (!isRecord(client)) {
    return false;
  }
  const { vsoClient, createRequestOptions, rest } = client;
  return (
    isRecord(vsoClient) &&
    typeof vsoClient['getVersioningData'] === 'function' &&
    typeof createRequestOptions === 'function' &&
    isRecord(rest) &&
    typeof rest['get'] === 'function'
  );
}

/**
 * Runtime capability guard verifying that a `VsoClient`-backed API client
 * supports versioned REST `DELETE` calls.
 */
export function hasVsoRestDel(client: unknown): client is VsoRestDelClientLike {
  if (!isRecord(client)) {
    return false;
  }
  const { vsoClient, createRequestOptions, rest } = client;
  return (
    isRecord(vsoClient) &&
    typeof vsoClient['getVersioningData'] === 'function' &&
    typeof createRequestOptions === 'function' &&
    isRecord(rest) &&
    typeof rest['del'] === 'function'
  );
}

export interface GetVersionedVsoCollectionParams {
  client: unknown;
  apiVersion: string;
  area: string;
  locationId: string;
  routeValues?: Record<string, unknown>;
  queryParams?: Record<string, unknown>;
  typeInfo?: unknown;
  transformUrl?: (requestUrl: string, apiVersion: string) => string;
  onMissingVersioningData?: () => Error;
  onNotFound?: (requestUrl: string) => Error;
}

export type GetVersionedVsoCollectionResult<T> =
  | { handled: true; items: T[]; continuationToken?: string | undefined }
  | { handled: false };

/**
 * Execute a versioned Azure DevOps REST collection `GET` request via
 * `vsoClient.getVersioningData`, `createRequestOptions`, and `rest.get`,
 * preserving `x-ms-continuationtoken` headers.
 *
 * Returns `{ handled: false }` when the client lacks the required REST
 * capabilities so callers can invoke an SDK fallback cleanly.
 */
export async function getVersionedVsoCollection<T>(
  params: GetVersionedVsoCollectionParams,
): Promise<GetVersionedVsoCollectionResult<T>> {
  if (!hasVsoRestGet(params.client)) {
    return { handled: false };
  }

  const cleanQuery = stripUndefinedQueryParams(params.queryParams);
  const verData =
    cleanQuery !== undefined
      ? await params.client.vsoClient.getVersioningData(
          params.apiVersion,
          params.area,
          params.locationId,
          params.routeValues,
          cleanQuery,
        )
      : await params.client.vsoClient.getVersioningData(
          params.apiVersion,
          params.area,
          params.locationId,
          params.routeValues,
        );

  if (!verData?.requestUrl || !verData.apiVersion) {
    throw params.onMissingVersioningData
      ? params.onMissingVersioningData()
      : new AzureDevOpsError(
          `Unable to resolve endpoint URL for area '${params.area}' location '${params.locationId}'`,
        );
  }

  const requestUrl = params.transformUrl
    ? params.transformUrl(verData.requestUrl, verData.apiVersion)
    : verData.requestUrl;

  const requestOptions = params.client.createRequestOptions(
    'application/json',
    verData.apiVersion,
  );

  const res = await params.client.rest.get<
    { value?: T[] } | T[] | null | undefined
  >(requestUrl, requestOptions);

  if (res.statusCode === 404) {
    throw params.onNotFound
      ? params.onNotFound(requestUrl)
      : new AzureDevOpsResourceNotFoundError(
          `Requested resource not found (${requestUrl})`,
        );
  }

  const formatted: unknown =
    typeof params.client.formatResponse === 'function'
      ? params.client.formatResponse(res.result, params.typeInfo, true)
      : Array.isArray(res.result)
        ? res.result
        : (res.result?.value ?? []);

  return {
    handled: true,
    items: isArrayOf<T>(formatted) ? formatted : [],
    continuationToken: extractContinuationToken(res.headers),
  };
}

export interface DeleteVersionedVsoResourceParams {
  client: unknown;
  apiVersion: string;
  area: string;
  locationId: string;
  routeValues?: Record<string, unknown>;
  queryParams?: Record<string, unknown>;
  onMissingVersioningData?: () => Error;
  onNotFound?: (requestUrl: string) => Error;
  onErrorStatus?: (statusCode: number, requestUrl: string) => Error;
}

export type DeleteVersionedVsoResourceResult =
  | { handled: true }
  | { handled: false };

/**
 * Execute a versioned Azure DevOps REST `DELETE` request via
 * `vsoClient.getVersioningData`, `createRequestOptions`, and `rest.del`,
 * surfacing HTTP 404 and `>= 400` status codes via caller error factories.
 *
 * Returns `{ handled: false }` when the client lacks the required REST
 * capabilities so callers can invoke an SDK fallback cleanly.
 */
export async function deleteVersionedVsoResource(
  params: DeleteVersionedVsoResourceParams,
): Promise<DeleteVersionedVsoResourceResult> {
  if (!hasVsoRestDel(params.client)) {
    return { handled: false };
  }

  const cleanQuery = stripUndefinedQueryParams(params.queryParams);
  const verData =
    cleanQuery !== undefined
      ? await params.client.vsoClient.getVersioningData(
          params.apiVersion,
          params.area,
          params.locationId,
          params.routeValues,
          cleanQuery,
        )
      : await params.client.vsoClient.getVersioningData(
          params.apiVersion,
          params.area,
          params.locationId,
          params.routeValues,
        );

  if (!verData?.requestUrl || !verData.apiVersion) {
    throw params.onMissingVersioningData
      ? params.onMissingVersioningData()
      : new AzureDevOpsError(
          `Unable to resolve endpoint URL for area '${params.area}' location '${params.locationId}'`,
        );
  }

  const requestOptions = params.client.createRequestOptions(
    'application/json',
    verData.apiVersion,
  );

  const res = await params.client.rest.del<unknown>(
    verData.requestUrl,
    requestOptions,
  );

  if (res.statusCode === 404) {
    throw params.onNotFound
      ? params.onNotFound(verData.requestUrl)
      : new AzureDevOpsResourceNotFoundError(
          `Requested resource not found (${verData.requestUrl})`,
        );
  }

  if (res.statusCode !== undefined && res.statusCode >= 400) {
    throw params.onErrorStatus
      ? params.onErrorStatus(res.statusCode, verData.requestUrl)
      : new AzureDevOpsError(
          `Request failed with HTTP ${res.statusCode} (${verData.requestUrl})`,
        );
  }

  return { handled: true };
}
