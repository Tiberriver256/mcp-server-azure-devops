import type { WebApi } from 'azure-devops-node-api';
import type { AzureDevOpsBaseUrls } from '../../shared/azure-devops-url.ts';
import { resolveAzureDevOpsBaseUrls } from '../../shared/azure-devops-url.ts';
import { AzureDevOpsValidationError } from '../../shared/errors/index.ts';
import { createSessionFromEnv } from '../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';
import { negotiateSearchApiVersion } from './api-version.ts';

export interface SearchExecutionOptions {
  readonly organizationId?: string | undefined;
  readonly projectId?: string | undefined;
}

export interface SearchRequestParams<TOptions> {
  readonly baseUrls: AzureDevOpsBaseUrls;
  readonly apiVersion: string;
  readonly options: TOptions;
  readonly defaultProject?: string | undefined;
}

export interface BuiltSearchRequest<TBody> {
  readonly method: 'POST';
  readonly url: string;
  readonly query: { readonly 'api-version': string };
  readonly body: TBody;
}

/**
 * Resolve the effective project ID for a search request and enforce the
 * Azure DevOps Server requirement that a project ID must be available.
 */
export function resolveSearchProjectId(params: {
  readonly baseUrls: AzureDevOpsBaseUrls;
  readonly projectId?: string | undefined;
  readonly defaultProject?: string | undefined;
  readonly searchLabel: string;
}): string | undefined {
  const { baseUrls, projectId, defaultProject, searchLabel } = params;
  const explicitProjectId = projectId?.trim() || undefined;
  const effectiveProjectId =
    explicitProjectId ??
    (baseUrls.type === 'server'
      ? (defaultProject ?? baseUrls.projectFromUrl)
      : undefined);

  if (baseUrls.type === 'server' && !effectiveProjectId) {
    throw new AzureDevOpsValidationError(
      `Project ID is required for Azure DevOps Server ${searchLabel} search`,
    );
  }

  return effectiveProjectId;
}

/**
 * Execute an Azure DevOps Search REST request with session resolution,
 * pre-validation, per-area API version negotiation, and request dispatch.
 */
export async function executeSearch<
  TOptions extends SearchExecutionOptions,
  TRequest,
  TResponse,
>(params: {
  readonly connectionOrContext: WebApi | ToolContext;
  readonly options: TOptions;
  readonly buildRequest: (
    requestParams: SearchRequestParams<TOptions>,
  ) => BuiltSearchRequest<TRequest>;
  readonly locationId: string;
  readonly resourceName: string;
  readonly context: string;
  readonly resolveFallbackApiVersion?: (
    baseUrls: AzureDevOpsBaseUrls,
    configuredApiVersion: string,
  ) => string;
}): Promise<TResponse> {
  const {
    connectionOrContext,
    options,
    buildRequest,
    locationId,
    resourceName,
    context,
    resolveFallbackApiVersion,
  } = params;

  const isContext = 'requestAzureDevOps' in connectionOrContext;
  const serverUrl = isContext
    ? connectionOrContext.config.organizationUrl
    : connectionOrContext.serverUrl;
  const session = isContext
    ? connectionOrContext
    : createSessionFromEnv({ organizationUrl: serverUrl });

  const explicitProjectId = options.projectId?.trim() || undefined;
  const baseUrls = resolveAzureDevOpsBaseUrls(serverUrl, {
    organizationId: options.organizationId,
    projectId: explicitProjectId ?? session.config.defaultProject,
  });

  const fallbackApiVersion = resolveFallbackApiVersion
    ? resolveFallbackApiVersion(baseUrls, session.config.apiVersion)
    : session.config.apiVersion;

  // Validate server projectId requirement before issuing an OPTIONS negotiation call.
  buildRequest({
    baseUrls,
    apiVersion: fallbackApiVersion,
    options,
    defaultProject: session.config.defaultProject,
  });

  const apiVersion = await negotiateSearchApiVersion(
    session,
    baseUrls.searchBaseUrl,
    locationId,
    resourceName,
    fallbackApiVersion,
  );

  const req = buildRequest({
    baseUrls,
    apiVersion,
    options,
    defaultProject: session.config.defaultProject,
  });

  const response = await session.requestAzureDevOps<TResponse>({
    ...req,
    context,
  });

  return response.data;
}
