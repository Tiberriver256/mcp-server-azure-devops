import type { WebApi } from 'azure-devops-node-api';
import type { AzureDevOpsConfig } from '../types/config.ts';
import {
  AuthenticationMethod,
  createAuthClient,
  createAuthProvider,
  disposeApiHttpClients,
  normalizeAuthMethod,
} from '../auth/auth-factory.ts';
import type { AuthProvider } from '../auth/auth-factory.ts';
import { resolveAzureDevOpsBaseUrls } from '../azure-devops-url.ts';
import type {
  AzureDevOpsBaseUrls,
  AzureDevOpsUrlOptions,
} from '../azure-devops-url.ts';
import {
  createHttpClient,
  mapHttpErrorToAzureDevOpsError,
} from '../http/http-client.ts';
import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '../http/http-client.ts';
import {
  AzureDevOpsError,
  AzureDevOpsValidationError,
} from '../errors/index.ts';
import type { EventEngine } from '../events/event-engine.ts';
import { logInfo } from '../logging.ts';
import { BoundedLruMap } from './bounded-cache.ts';

export const DEFAULT_API_VERSION = '7.1';
export const DEFAULT_MAX_WEB_API_ENTRIES = 32;
export const DEFAULT_MAX_SESSION_CACHE_ENTRIES = 256;

function isExpiredSessionCacheEntry(value: unknown): boolean {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('expiresAtMs' in value)
  ) {
    return false;
  }
  const expiresAtMs = (value as { readonly expiresAtMs?: unknown }).expiresAtMs;
  return typeof expiresAtMs === 'number' && expiresAtMs <= Date.now();
}

/**
 * Immutable, validated server configuration.
 * Never uses sentinel strings like `'no default project'`.
 */
export interface ResolvedAzureDevOpsConfig {
  readonly organizationUrl: string;
  readonly authMethod: AuthenticationMethod;
  readonly personalAccessToken?: string | undefined;
  readonly defaultProject?: string | undefined;
  readonly apiVersion: string;
  readonly toolsets?: readonly string[] | undefined;
  readonly enabledTools?: readonly string[] | undefined;
  readonly disabledTools?: readonly string[] | undefined;
  readonly readOnly: boolean;
  readonly spotlighting: boolean;
  readonly dynamicWorkItemSchemas?: boolean | undefined;
  readonly eventPollIntervalMs?: number | undefined;
  readonly eventBufferSize?: number | undefined;
  readonly transport?: 'stdio' | 'http' | undefined;
  readonly supportsTasks?: boolean | undefined;
}

export interface DetectedGitRemoteInfo {
  readonly orgUrl: string;
  readonly project?: string;
  readonly repository?: string;
  readonly isCloud: boolean;
}

export type ReportProgressFn = (
  progress: number,
  total?: number,
  message?: string,
) => Promise<void>;

export interface ToolExecutionOptions {
  readonly signal?: AbortSignal | undefined;
  readonly reportProgress?: ReportProgressFn | undefined;
  readonly inferredProject?: string | undefined;
}

/**
 * Throw a cancellation error when the caller's AbortSignal has aborted.
 */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new AzureDevOpsError('Operation cancelled by client');
  }
}

/**
 * Deep session seam passed to all tool handlers and resource handlers.
 *
 * Centralizes:
 * - Immutable resolved configuration (`defaultProject`, `apiVersion`, `organizationUrl`)
 * - Cached `WebApi` connections (per target organization URL) with automatic Entra token refresh
 * - Single `getAuthHeader()` source of truth (no per-feature `process.env` reads)
 * - Native `fetch`-backed `http` client with automatic auth injection for Azure DevOps hosts
 */
export interface WebApiCacheHandle {
  get(key: string): Promise<WebApi> | undefined;
  set(key: string, value: Promise<WebApi>): void;
  delete(key: string, expected?: Promise<WebApi>): boolean | void;
  getOrLoad?(key: string, loader: () => Promise<WebApi>): Promise<WebApi>;
}

export interface SharedMetadataCacheHandle {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): boolean | void;
  coalesce?<T>(key: string, loader: () => Promise<T>): Promise<T>;
}

/**
 * Deduplicate concurrent in-flight async loads keyed by `key`.
 * Cleans up in a `finally` block using promise identity comparison so
 * rejected, timed-out, or superseded loads never stay stuck or clobber
 * newer in-flight entries.
 */
export function coalesceInFlight<T>(
  inFlight: Map<string, Promise<unknown>>,
  key: string,
  loader: () => Promise<T>,
): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return existing as Promise<T>;
  }
  let basePromise: Promise<T>;
  try {
    basePromise = loader();
  } catch (error: unknown) {
    basePromise = Promise.reject(error);
  }
  const pending: Promise<T> = basePromise.finally(() => {
    if (inFlight.get(key) === pending) {
      inFlight.delete(key);
    }
  });
  inFlight.set(key, pending);
  return pending;
}

export interface ToolContext {
  readonly config: ResolvedAzureDevOpsConfig;
  readonly baseUrls: AzureDevOpsBaseUrls;
  readonly http: HttpClient;
  readonly eventEngine?: EventEngine | undefined;
  readonly getEventEngine?:
    | (() => Promise<EventEngine | undefined>)
    | undefined;
  readonly sessionCache?: Map<string, unknown> | undefined;
  readonly sharedMetadataCache?: SharedMetadataCacheHandle | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly reportProgress?: ReportProgressFn | undefined;

  /**
   * Return a cached, authenticated `WebApi` instance for the configured org
   * (or an alternate cloud organization when `organizationId` is supplied).
   */
  getWebApi(organizationId?: string): Promise<WebApi>;

  /**
   * Return the Authorization header value (`Basic ...` or `Bearer ...`).
   */
  getAuthHeader(): Promise<string>;

  /**
   * Execute an authenticated HTTP request against an Azure DevOps REST endpoint.
   * Automatically attaches `Authorization` and maps HTTP failures to `AzureDevOpsError`.
   */
  requestAzureDevOps<T = unknown>(
    options: HttpRequestOptions & { context: string },
  ): Promise<HttpResponse<T>>;

  /**
   * Resolve base URLs for optional org/project overrides.
   */
  resolveBaseUrls(options?: AzureDevOpsUrlOptions): AzureDevOpsBaseUrls;

  /**
   * Resolve a required projectId (explicit argument -> configured defaultProject -> throws).
   */
  resolveProjectId(explicitProjectId?: string): string;

  /**
   * Resolve an optional projectId (explicit argument -> configured defaultProject -> undefined).
   */
  resolveOptionalProjectId(explicitProjectId?: string): string | undefined;
}

/**
 * Validate and normalize raw `AzureDevOpsConfig` without mutating the input object.
 */
export function resolveAzureDevOpsConfig(
  config: AzureDevOpsConfig,
): ResolvedAzureDevOpsConfig {
  const organizationUrl = config.organizationUrl?.trim() ?? '';
  if (!organizationUrl) {
    throw new AzureDevOpsValidationError('Organization URL is required');
  }

  const authMethod = config.authMethod ?? AuthenticationMethod.AzureIdentity;

  if (
    authMethod === AuthenticationMethod.PersonalAccessToken &&
    !config.personalAccessToken
  ) {
    throw new AzureDevOpsValidationError(
      'Personal access token is required when using PAT authentication',
    );
  }

  const trimmedProject = config.defaultProject?.trim();
  const defaultProject =
    trimmedProject &&
    trimmedProject.length > 0 &&
    trimmedProject !== 'no default project'
      ? trimmedProject
      : undefined;

  const trimmedApiVersion = config.apiVersion?.trim();
  const apiVersion =
    trimmedApiVersion && trimmedApiVersion.length > 0
      ? trimmedApiVersion
      : DEFAULT_API_VERSION;

  return {
    organizationUrl,
    authMethod,
    personalAccessToken: config.personalAccessToken,
    defaultProject,
    apiVersion,
    toolsets: config.toolsets ? [...config.toolsets] : undefined,
    enabledTools: config.enabledTools ? [...config.enabledTools] : undefined,
    disabledTools: config.disabledTools ? [...config.disabledTools] : undefined,
    readOnly: config.readOnly === true,
    spotlighting: config.spotlighting !== false,
    dynamicWorkItemSchemas: config.dynamicWorkItemSchemas !== false,
    ...(config.eventPollIntervalMs !== undefined
      ? { eventPollIntervalMs: config.eventPollIntervalMs }
      : {}),
    ...(config.eventBufferSize !== undefined
      ? { eventBufferSize: config.eventBufferSize }
      : {}),
    transport: config.transport ?? 'stdio',
    supportsTasks: config.supportsTasks !== false,
  };
}

export interface CreateSessionOptions {
  httpClient?: HttpClient | undefined;
  authProvider?: AuthProvider | undefined;
  eventEngine?: EventEngine | undefined;
  getEventEngine?: (() => Promise<EventEngine | undefined>) | undefined;
  sessionId?: string | undefined;
  webApiCache?: WebApiCacheHandle | undefined;
  sharedMetadataCache?: SharedMetadataCacheHandle | undefined;
  detectGitRemote?:
    | ((
        cwd: string,
      ) =>
        | DetectedGitRemoteInfo
        | undefined
        | Promise<DetectedGitRemoteInfo | undefined>)
    | undefined;
  webApiFactory?:
    | ((organizationUrl: string, provider: AuthProvider) => Promise<WebApi>)
    | undefined;
  maxWebApiEntries?: number | undefined;
  maxSessionCacheEntries?: number | undefined;
}

const SUB_CLIENT_GETTER_PATTERN = /^get[A-Z].*Api$/;

const sessionDisposers = new WeakMap<ToolContext, () => void>();
const wrappedWebApiDisposers = new WeakMap<WebApi, () => void>();

/**
 * Dispose all cached `WebApi` and sub-client HTTP agents owned by a session so
 * keep-alive sockets do not keep short-lived processes alive after close.
 */
export function disposeAzureDevOpsSession(session: ToolContext): void {
  const dispose = sessionDisposers.get(session);
  if (dispose) {
    dispose();
  }
}

/**
 * Dispose a `WebApi` instance along with any memoized sub-client HTTP agents
 * attached by `createAzureDevOpsSession`.
 */
export function disposeWebApiInstance(webApi: WebApi): void {
  const dispose = wrappedWebApiDisposers.get(webApi);
  if (dispose) {
    wrappedWebApiDisposers.delete(webApi);
    dispose();
    return;
  }
  disposeApiHttpClients(webApi);
}

type MethodFn = (this: unknown, ...args: unknown[]) => unknown;

function isMethodFn(value: unknown): value is MethodFn {
  return typeof value === 'function';
}

function readProperty(target: object, prop: PropertyKey): unknown {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (target as Record<PropertyKey, unknown>)[prop];
}

function hasSubClientGetter(target: object): boolean {
  let current: object | null = target;
  while (current !== null && current !== Object.prototype) {
    for (const key of Object.getOwnPropertyNames(current)) {
      if (SUB_CLIENT_GETTER_PATTERN.test(key)) {
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (
          descriptor &&
          (typeof descriptor.value === 'function' ||
            typeof descriptor.get === 'function')
        ) {
          return true;
        }
      }
    }
    const proto: unknown = Object.getPrototypeOf(current);
    current = typeof proto === 'object' ? proto : null;
  }
  return false;
}

interface WrappedWebApi {
  readonly webApi: WebApi;
  readonly dispose: () => void;
}

function wrapWebApiWithSubClientCache(api: WebApi): WrappedWebApi {
  if (typeof api !== 'object' || api === null || !hasSubClientGetter(api)) {
    const dispose = (): void => {
      disposeApiHttpClients(api);
    };
    if (typeof api === 'object' && api !== null) {
      wrappedWebApiDisposers.set(api, dispose);
    }
    return {
      webApi: api,
      dispose,
    };
  }

  const subClientCache = new Map<string, Promise<unknown>>();
  const memoizedGetters = new Map<string, (...args: unknown[]) => unknown>();

  const proxy = new Proxy(api, {
    get(target, prop, _receiver) {
      if (typeof prop === 'string' && SUB_CLIENT_GETTER_PATTERN.test(prop)) {
        const original = readProperty(target, prop);
        if (isMethodFn(original)) {
          let wrapped = memoizedGetters.get(prop);
          if (!wrapped) {
            wrapped = (...args: unknown[]): unknown => {
              const hasCustomArgs = args.some((arg) => arg !== undefined);
              if (hasCustomArgs) {
                return original.apply(target, args);
              }

              const cached = subClientCache.get(prop);
              if (cached) {
                return cached;
              }

              const result: unknown = original.apply(target, args);
              const pending = Promise.resolve(result).catch(
                (error: unknown) => {
                  if (subClientCache.get(prop) === pending) {
                    subClientCache.delete(prop);
                  }
                  throw error;
                },
              );
              subClientCache.set(prop, pending);
              return pending;
            };
            memoizedGetters.set(prop, wrapped);
          }
          return wrapped;
        }
        return original;
      }

      const value = readProperty(target, prop);
      if (isMethodFn(value)) {
        const bound: unknown = value.bind(target);
        return bound;
      }
      return value;
    },
  });

  const dispose = (): void => {
    disposeApiHttpClients(api);
    for (const pending of subClientCache.values()) {
      void pending.then(
        (subClient) => {
          disposeApiHttpClients(subClient);
        },
        () => {
          // Ignore rejected sub-client promises during teardown
        },
      );
    }
    subClientCache.clear();
    memoizedGetters.clear();
  };

  wrappedWebApiDisposers.set(proxy, dispose);
  return { webApi: proxy, dispose };
}

/**
 * Create a single deep session per MCP server instance.
 */
export function createAzureDevOpsSession(
  rawConfig: AzureDevOpsConfig,
  deps: CreateSessionOptions = {},
): ToolContext {
  const config = resolveAzureDevOpsConfig(rawConfig);
  const baseUrls = resolveAzureDevOpsBaseUrls(config.organizationUrl, {
    projectId: config.defaultProject,
  });
  const http = deps.httpClient ?? createHttpClient();

  let authProvider: AuthProvider | null = deps.authProvider ?? null;
  const getAuthProvider = (): AuthProvider => {
    if (!authProvider) {
      authProvider = createAuthProvider({
        method: config.authMethod,
        organizationUrl: config.organizationUrl,
        personalAccessToken: config.personalAccessToken,
      });
    }
    return authProvider;
  };

  // Cache WebApi per target URL with LRU bounds; evict failed promises so transient errors can recover
  let ownedWebApiCache: BoundedLruMap<string, Promise<WebApi>> | undefined;
  let webApiCache: WebApiCacheHandle;
  if (deps.webApiCache) {
    webApiCache = deps.webApiCache;
  } else {
    ownedWebApiCache = new BoundedLruMap<string, Promise<WebApi>>(
      deps.maxWebApiEntries ?? DEFAULT_MAX_WEB_API_ENTRIES,
    );
    webApiCache = ownedWebApiCache;
  }
  const webApiDisposers = new Set<() => void>();
  let sessionDisposed = false;

  const getWebApi = async (organizationId?: string): Promise<WebApi> => {
    const trimmedOrg = organizationId?.trim();
    let targetUrl = config.organizationUrl;

    if (trimmedOrg && trimmedOrg.length > 0) {
      if (
        baseUrls.type === 'services' &&
        trimmedOrg !== baseUrls.organization
      ) {
        targetUrl = resolveAzureDevOpsBaseUrls(config.organizationUrl, {
          organizationId: trimmedOrg,
        }).coreBaseUrl;
      } else if (
        baseUrls.type === 'server' &&
        baseUrls.instanceBaseUrl &&
        trimmedOrg !== baseUrls.collection
      ) {
        targetUrl = `${baseUrls.instanceBaseUrl.replace(/\/+$/, '')}/${encodeURIComponent(trimmedOrg)}`;
      }
    }

    const provider = getAuthProvider();

    // Ensure Entra bearer token is still fresh when reusing a cached WebApi
    if (provider.method !== AuthenticationMethod.PersonalAccessToken) {
      await provider.getBearerToken();
    }

    const factory =
      deps.webApiFactory ??
      ((url: string, p: AuthProvider) =>
        createAuthClient(
          {
            method: config.authMethod,
            organizationUrl: url,
            personalAccessToken: config.personalAccessToken,
          },
          p,
        ));

    const loadWebApi = (): Promise<WebApi> => {
      logInfo('Azure DevOps: connecting...');
      return factory(targetUrl, provider).then((api) => {
        logInfo('Azure DevOps: connection ok');
        const wrapped = wrapWebApiWithSubClientCache(api);
        // Only register per-session disposal when this session owns webApiCache.
        // Shared caches (injected via deps.webApiCache) own disposal on eviction/clear.
        if (ownedWebApiCache !== undefined) {
          if (sessionDisposed) {
            wrapped.dispose();
          } else {
            webApiDisposers.add(wrapped.dispose);
          }
        }
        return wrapped.webApi;
      });
    };

    if (typeof webApiCache.getOrLoad === 'function') {
      return await webApiCache.getOrLoad(targetUrl, loadWebApi);
    }

    const existing = webApiCache.get(targetUrl);
    if (existing) {
      return await existing;
    }

    const pending = loadWebApi().catch((error: unknown) => {
      if (ownedWebApiCache !== undefined) {
        if (ownedWebApiCache.peek(targetUrl) === pending) {
          ownedWebApiCache.delete(targetUrl);
        }
      } else {
        webApiCache.delete(targetUrl, pending);
      }
      throw error;
    });

    webApiCache.set(targetUrl, pending);
    return await pending;
  };

  const getAuthHeader = async (): Promise<string> => {
    return await getAuthProvider().getAuthorizationHeader();
  };

  const requestAzureDevOps = async <T = unknown>(
    options: HttpRequestOptions & { context: string },
  ): Promise<HttpResponse<T>> => {
    const { context, ...httpOptions } = options;
    try {
      const authHeader = await getAuthHeader();
      const sanitizedHeaders: Record<string, string> = {};
      if (httpOptions.headers) {
        for (const [key, value] of Object.entries(httpOptions.headers)) {
          if (key.toLowerCase() !== 'authorization') {
            sanitizedHeaders[key] = value;
          }
        }
      }
      return await http.request<T>({
        ...httpOptions,
        headers: {
          ...sanitizedHeaders,
          Authorization: authHeader,
        },
      });
    } catch (error) {
      throw mapHttpErrorToAzureDevOpsError(error, context);
    }
  };

  const resolveBaseUrls = (
    options?: AzureDevOpsUrlOptions,
  ): AzureDevOpsBaseUrls => {
    if (!options || (!options.organizationId && !options.projectId)) {
      return baseUrls;
    }
    return resolveAzureDevOpsBaseUrls(config.organizationUrl, {
      organizationId: options.organizationId?.trim() || undefined,
      projectId: options.projectId?.trim() || config.defaultProject,
    });
  };

  const resolveOptionalProjectId = (
    explicitProjectId?: string,
  ): string | undefined => {
    const trimmed = explicitProjectId?.trim();
    if (trimmed && trimmed.length > 0 && trimmed !== 'no default project') {
      return trimmed;
    }
    return config.defaultProject;
  };

  const resolveProjectId = (explicitProjectId?: string): string => {
    const resolved = resolveOptionalProjectId(explicitProjectId);
    if (!resolved) {
      throw new AzureDevOpsValidationError(
        'projectId is required (provide projectId or set AZURE_DEVOPS_DEFAULT_PROJECT)',
      );
    }
    return resolved;
  };

  // Session-scoped metadata cache (e.g. parsed work item form layouts, completion candidates)
  const sessionCache = new BoundedLruMap<string, unknown>(
    deps.maxSessionCacheEntries ?? DEFAULT_MAX_SESSION_CACHE_ENTRIES,
    { isExpired: isExpiredSessionCacheEntry },
  );

  const session: ToolContext = {
    config,
    baseUrls,
    http,
    ...(deps.eventEngine ? { eventEngine: deps.eventEngine } : {}),
    ...(deps.getEventEngine ? { getEventEngine: deps.getEventEngine } : {}),
    sessionCache,
    ...(deps.sharedMetadataCache
      ? { sharedMetadataCache: deps.sharedMetadataCache }
      : {}),
    getWebApi,
    getAuthHeader,
    requestAzureDevOps,
    resolveBaseUrls,
    resolveProjectId,
    resolveOptionalProjectId,
  };

  sessionDisposers.set(session, () => {
    sessionDisposed = true;
    ownedWebApiCache?.clear();
    for (const dispose of webApiDisposers) {
      dispose();
    }
    webApiDisposers.clear();
  });

  return session;
}

/**
 * Bind per-request cancellation and progress callbacks onto a shared session
 * `ToolContext` without mutating the base session.
 */
export function withToolExecutionContext(
  base: ToolContext,
  execution: ToolExecutionOptions,
): ToolContext {
  const inferredProject = execution.inferredProject?.trim() || undefined;
  if (!execution.signal && !execution.reportProgress && !inferredProject) {
    return base;
  }
  const signal = execution.signal;
  const projectResolvers = inferredProject
    ? {
        resolveOptionalProjectId: (
          explicitProjectId?: string,
        ): string | undefined =>
          base.resolveOptionalProjectId(explicitProjectId) ?? inferredProject,
        resolveProjectId: (explicitProjectId?: string): string =>
          base.resolveOptionalProjectId(explicitProjectId) ?? inferredProject,
      }
    : {};
  return {
    ...base,
    ...(signal ? { signal } : {}),
    ...(execution.reportProgress
      ? { reportProgress: execution.reportProgress }
      : {}),
    ...projectResolvers,
    requestAzureDevOps: <T = unknown>(
      options: HttpRequestOptions & { context: string },
    ) =>
      base.requestAzureDevOps<T>(
        signal ? { ...options, signal: options.signal ?? signal } : options,
      ),
  };
}

/**
 * Create a ToolContext from process.env (intended for standalone callers and
 * integration tests; the MCP server constructs its session explicitly from CLI/env config).
 */
export function createSessionFromEnv(
  overrides: Partial<AzureDevOpsConfig> = {},
  deps?: CreateSessionOptions,
): ToolContext {
  const organizationUrl =
    overrides.organizationUrl ?? process.env['AZURE_DEVOPS_ORG_URL'] ?? '';
  const authMethod =
    overrides.authMethod ??
    normalizeAuthMethod(process.env['AZURE_DEVOPS_AUTH_METHOD']);
  const personalAccessToken =
    overrides.personalAccessToken ?? process.env['AZURE_DEVOPS_PAT'];
  const defaultProject =
    overrides.defaultProject ?? process.env['AZURE_DEVOPS_DEFAULT_PROJECT'];
  const apiVersion =
    overrides.apiVersion ?? process.env['AZURE_DEVOPS_API_VERSION'];

  return createAzureDevOpsSession(
    {
      organizationUrl,
      authMethod,
      personalAccessToken,
      defaultProject,
      apiVersion,
      ...(overrides.dynamicWorkItemSchemas !== undefined
        ? { dynamicWorkItemSchemas: overrides.dynamicWorkItemSchemas }
        : {}),
    },
    deps,
  );
}
