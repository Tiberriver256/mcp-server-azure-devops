import type { WebApi } from 'azure-devops-node-api';
import type {
  IRequestHandler,
  IRequestOptions,
} from 'azure-devops-node-api/interfaces/common/VsoBaseInterfaces.js';
import type {
  IHttpClient,
  IHttpClientResponse,
  IRequestInfo,
} from 'typed-rest-client/Interfaces.js';
import type * as http from 'http';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsValidationError,
  redactSecrets,
} from '../errors/index.ts';
import {
  formatOrgUrlForLog,
  isAzureDevOpsServicesUrl,
} from '../azure-devops-url.ts';
import { logInfo, logWarn } from '../logging.ts';

export { formatOrgUrlForLog };

/**
 * Authentication methods supported by the Azure DevOps client
 */
export const AuthenticationMethod = {
  /**
   * Personal Access Token authentication
   */
  PersonalAccessToken: 'pat',

  /**
   * Azure Identity authentication (scoped ChainedTokenCredential)
   */
  AzureIdentity: 'azure-identity',

  /**
   * Azure CLI authentication (AzureCliCredential)
   */
  AzureCli: 'azure-cli',

  /**
   * Entra ID on-behalf-of: the caller's own token is exchanged per request
   * (HTTP transport only), so Azure DevOps sees the signed-in end user.
   */
  EntraObo: 'entra-obo',
} as const;

export type AuthenticationMethod =
  (typeof AuthenticationMethod)[keyof typeof AuthenticationMethod];

/**
 * Authentication configuration for Azure DevOps
 */
export interface AuthConfig {
  /**
   * Authentication method to use
   */
  method: AuthenticationMethod;

  /**
   * Organization URL (e.g., https://dev.azure.com/myorg)
   */
  organizationUrl: string;

  /**
   * Personal Access Token for Azure DevOps (required for PAT authentication)
   */
  personalAccessToken?: string;

  /**
   * Pre-built credential (required for `entra-obo`, where it wraps the
   * caller's user assertion). Ignored by the other methods.
   */
  credential?: TokenCredentialLike;
}

/**
 * Azure DevOps Entra ID resource ID for OAuth token acquisition.
 */
export const AZURE_DEVOPS_RESOURCE_ID = '499b84ac-1321-427f-aa17-267ca6975798';
const AZURE_DEVOPS_SCOPE = `${AZURE_DEVOPS_RESOURCE_ID}/.default`;
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000; // Refresh 5 minutes before expiry

export interface CachedAccessToken {
  token: string;
  expiresOnTimestamp: number;
}

export interface TokenCredentialLike {
  getToken(scope: string): Promise<CachedAccessToken | null>;
}

export interface ManagedIdentityCredentialOptionsLike {
  clientId?: string;
  resourceId?: string;
  sendProbeRequest?: boolean;
  retryOptions?: {
    maxRetries?: number;
    retryDelayInMs?: number;
  };
}

export interface WorkloadIdentityCredentialOptionsLike {
  tenantId?: string;
  clientId?: string;
  tokenFilePath?: string;
}

export interface AzureIdentityModule {
  ChainedTokenCredential: new (
    ...sources: TokenCredentialLike[]
  ) => TokenCredentialLike;
  EnvironmentCredential: new () => TokenCredentialLike;
  WorkloadIdentityCredential: new (
    options?: WorkloadIdentityCredentialOptionsLike,
  ) => TokenCredentialLike;
  ManagedIdentityCredential: new (
    options?: ManagedIdentityCredentialOptionsLike,
  ) => TokenCredentialLike;
  AzureCliCredential: new () => TokenCredentialLike;
  AzureDeveloperCliCredential: new () => TokenCredentialLike;
  AzurePowerShellCredential: new () => TokenCredentialLike;
  VisualStudioCodeCredential?: new () => TokenCredentialLike;
}

export interface AzureDevOpsApiModule {
  WebApi: new (
    organizationUrl: string,
    authHandler: IRequestHandler,
    options?: IRequestOptions,
  ) => WebApi;
  getPersonalAccessTokenHandler: (
    personalAccessToken: string,
  ) => IRequestHandler;
}

/**
 * Optional dependency overrides for `createAuthProvider` and `createAuthClient`.
 * Defaults to lazy-loading `@azure/identity` and `azure-devops-node-api`.
 */
export interface AuthFactoryDependencies {
  loadAzureIdentity?: () => Promise<AzureIdentityModule>;
  loadAzureDevOpsApi?: () => Promise<AzureDevOpsApiModule>;
  env?: NodeJS.ProcessEnv;
}

function hasEnvironmentCredentialEnv(env: NodeJS.ProcessEnv): boolean {
  if (!env.AZURE_TENANT_ID || !env.AZURE_CLIENT_ID) {
    return false;
  }
  return Boolean(
    env.AZURE_CLIENT_SECRET ||
    env.AZURE_CLIENT_CERTIFICATE_PATH ||
    (env.AZURE_USERNAME && env.AZURE_PASSWORD),
  );
}

function hasWorkloadIdentityEnv(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env.AZURE_FEDERATED_TOKEN_FILE &&
    env.AZURE_CLIENT_ID &&
    env.AZURE_TENANT_ID,
  );
}

function hasManagedIdentityHostEnv(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env.IDENTITY_ENDPOINT ||
    env.MSI_ENDPOINT ||
    env.IMDS_ENDPOINT ||
    env.AZURE_POD_IDENTITY_AUTHORITY_HOST,
  );
}

function createManagedIdentityCredential(
  identity: AzureIdentityModule,
  env: NodeJS.ProcessEnv,
  sendProbeRequest: boolean,
): TokenCredentialLike {
  const options: ManagedIdentityCredentialOptionsLike = {
    sendProbeRequest,
    retryOptions: sendProbeRequest
      ? { maxRetries: 1, retryDelayInMs: 200 }
      : undefined,
  };
  if (env.AZURE_CLIENT_ID) {
    options.clientId = env.AZURE_CLIENT_ID;
  }
  return new identity.ManagedIdentityCredential(options);
}

function createWorkloadIdentityCredential(
  identity: AzureIdentityModule,
  env: NodeJS.ProcessEnv,
): TokenCredentialLike {
  const options: WorkloadIdentityCredentialOptionsLike = {};
  if (env.AZURE_TENANT_ID) {
    options.tenantId = env.AZURE_TENANT_ID;
  }
  if (env.AZURE_CLIENT_ID) {
    options.clientId = env.AZURE_CLIENT_ID;
  }
  if (env.AZURE_FEDERATED_TOKEN_FILE) {
    options.tokenFilePath = env.AZURE_FEDERATED_TOKEN_FILE;
  }
  return new identity.WorkloadIdentityCredential(options);
}

/**
 * Build an explicit, bounded `ChainedTokenCredential` for `azure-identity` auth.
 *
 * Unlike an unbounded `DefaultAzureCredential`, this orders developer CLI
 * credentials ahead of IMDS Managed Identity probes when no Azure host
 * environment variables are present, eliminating multi-second IMDS timeouts on
 * developer machines while preserving full support for Service Principals,
 * Workload Identity, Azure-hosted Managed Identity, bare Azure VMs, and the
 * `AZURE_TOKEN_CREDENTIALS` override.
 */
export function createScopedAzureIdentityCredential(
  identity: AzureIdentityModule,
  env: NodeJS.ProcessEnv = process.env,
): TokenCredentialLike {
  const override = env.AZURE_TOKEN_CREDENTIALS?.trim().toLowerCase();
  if (override) {
    switch (override) {
      case 'environmentcredential':
        return new identity.EnvironmentCredential();
      case 'workloadidentitycredential':
        return createWorkloadIdentityCredential(identity, env);
      case 'managedidentitycredential':
        return createManagedIdentityCredential(identity, env, false);
      case 'azureclicredential':
        return new identity.AzureCliCredential();
      case 'azuredeveloperclicredential':
        return new identity.AzureDeveloperCliCredential();
      case 'azurepowershellcredential':
        return new identity.AzurePowerShellCredential();
      case 'visualstudiocodecredential':
        if (identity.VisualStudioCodeCredential) {
          return new identity.VisualStudioCodeCredential();
        }
        throw new AzureDevOpsAuthenticationError(
          'VisualStudioCodeCredential is not available in the installed @azure/identity module',
        );
      case 'dev':
        return new identity.ChainedTokenCredential(
          new identity.AzureCliCredential(),
          new identity.AzureDeveloperCliCredential(),
          new identity.AzurePowerShellCredential(),
        );
      case 'prod': {
        const prodChain: TokenCredentialLike[] = [];
        if (hasEnvironmentCredentialEnv(env)) {
          prodChain.push(new identity.EnvironmentCredential());
        }
        if (hasWorkloadIdentityEnv(env)) {
          prodChain.push(createWorkloadIdentityCredential(identity, env));
        }
        prodChain.push(createManagedIdentityCredential(identity, env, true));
        return new identity.ChainedTokenCredential(...prodChain);
      }
      default:
        throw new AzureDevOpsAuthenticationError(
          `Unsupported AZURE_TOKEN_CREDENTIALS value '${env.AZURE_TOKEN_CREDENTIALS}'. Use dev, prod, EnvironmentCredential, WorkloadIdentityCredential, ManagedIdentityCredential, AzureCliCredential, AzureDeveloperCliCredential, AzurePowerShellCredential, or VisualStudioCodeCredential.`,
        );
    }
  }

  const chain: TokenCredentialLike[] = [];

  if (hasEnvironmentCredentialEnv(env)) {
    chain.push(new identity.EnvironmentCredential());
  }

  if (hasWorkloadIdentityEnv(env)) {
    chain.push(createWorkloadIdentityCredential(identity, env));
  }

  const hostedManagedIdentity = hasManagedIdentityHostEnv(env);
  if (hostedManagedIdentity) {
    chain.push(createManagedIdentityCredential(identity, env, true));
  }

  chain.push(
    new identity.AzureCliCredential(),
    new identity.AzureDeveloperCliCredential(),
    new identity.AzurePowerShellCredential(),
  );

  if (!hostedManagedIdentity) {
    chain.push(createManagedIdentityCredential(identity, env, true));
  }

  return new identity.ChainedTokenCredential(...chain);
}

/**
 * Normalize an auth method string case-insensitively to AuthenticationMethod.
 */
export function normalizeAuthMethod(
  authMethodStr?: string,
): AuthenticationMethod {
  if (!authMethodStr) {
    return AuthenticationMethod.AzureIdentity;
  }

  const normalized = authMethodStr.trim().toLowerCase();
  if (normalized === AuthenticationMethod.PersonalAccessToken.toLowerCase()) {
    return AuthenticationMethod.PersonalAccessToken;
  }
  if (normalized === AuthenticationMethod.AzureIdentity.toLowerCase()) {
    return AuthenticationMethod.AzureIdentity;
  }
  if (normalized === AuthenticationMethod.AzureCli.toLowerCase()) {
    return AuthenticationMethod.AzureCli;
  }
  if (normalized === AuthenticationMethod.EntraObo.toLowerCase()) {
    return AuthenticationMethod.EntraObo;
  }

  logWarn(
    `Unrecognized auth method '${authMethodStr}'. Using default (${AuthenticationMethod.AzureIdentity}).`,
  );
  return AuthenticationMethod.AzureIdentity;
}

/**
 * Encode a Personal Access Token into an HTTP Basic Authorization header value.
 */
export function createBasicAuthHeader(pat: string): string {
  const base64Token = Buffer.from(`:${pat}`).toString('base64');
  return `Basic ${base64Token}`;
}

/**
 * Whether an error looks like an Azure DevOps API location lookup failure.
 */
export function isLocationLookupFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('Failed to find api location');
}

/**
 * Whether an error looks like a credential / HTTP auth failure.
 */
export function isCredentialAuthFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /\b401\b/.test(message) ||
    /\b403\b/.test(message) ||
    /unauthorized/i.test(message) ||
    /authentication failed/i.test(message) ||
    /access denied/i.test(message) ||
    /TF400813/i.test(message) ||
    /failed to acquire (token|azure)/i.test(message)
  );
}

/**
 * Reusable credential & authorization header provider.
 *
 * - Lazy-loads `@azure/identity` ONLY when `azure-identity` or `azure-cli` auth
 *   is actually used (zero startup cost / zero heap allocation for PAT users).
 * - Reuses a single `TokenCredential` instance and deduplicates concurrent
 *   refreshes so MSAL caches work and `az` CLI is not spawned on every call.
 */
export interface AuthProvider {
  readonly method: AuthenticationMethod;
  getAuthorizationHeader(): Promise<string>;
  getBearerToken(): Promise<string>;
  createRequestHandler(): Promise<IRequestHandler>;
}

/**
 * Refreshable Bearer token handler for `azure-devops-node-api`'s `WebApi`.
 * Reads the latest cached token via a live getter so multiple cached `WebApi`
 * instances (e.g., across organizations) stay synchronized after any refresh.
 */
export class RefreshingBearerCredentialHandler implements IRequestHandler {
  private readonly getCurrentToken: () => string;
  private readonly refreshToken: () => Promise<string>;

  constructor(
    getCurrentToken: () => string,
    refreshToken: () => Promise<string>,
  ) {
    this.getCurrentToken = getCurrentToken;
    this.refreshToken = refreshToken;
  }

  prepareRequest(options: http.RequestOptions): void {
    const isHeadersRecord = (
      value: http.OutgoingHttpHeaders | readonly string[] | undefined,
    ): value is http.OutgoingHttpHeaders =>
      value !== undefined && !Array.isArray(value);

    const headers: http.OutgoingHttpHeaders = isHeadersRecord(options.headers)
      ? options.headers
      : {};
    headers['Authorization'] = `Bearer ${this.getCurrentToken()}`;
    headers['X-TFS-FedAuthRedirect'] = 'Suppress';
    options.headers = headers;
  }

  canHandleAuthentication(response: IHttpClientResponse): boolean {
    return response.message.statusCode === 401;
  }

  async handleAuthentication(
    httpClient: IHttpClient,
    requestInfo: IRequestInfo,
    objs: unknown,
  ): Promise<IHttpClientResponse> {
    await this.refreshToken();
    this.prepareRequest(requestInfo.options);

    const isReadableStream = (value: unknown): value is NodeJS.ReadableStream =>
      typeof value === 'object' &&
      value !== null &&
      'pipe' in value &&
      typeof value.pipe === 'function';

    // typed-rest-client only invokes handleAuthentication after piping `objs`
    // into the failed initial request; replaying any ReadableStream risks
    // silently uploading truncated/corrupted data or hanging on an ended stream.
    if (isReadableStream(objs)) {
      throw new AzureDevOpsAuthenticationError(
        'Authentication expired during a streaming upload; please retry the operation',
      );
    }

    // Pass `null` (not `''`) when there is no body so typed-rest-client does NOT
    // inject `Content-Length: 0` onto GET/HEAD/DELETE retries.
    // `requestRaw`'s TypeScript signature expects `string | NodeJS.ReadableStream`,
    // while typed-rest-client's runtime explicitly checks `if (typeof data === 'string')`.
    const payload = typeof objs === 'string' ? objs : null;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const rawData = payload as unknown as string;
    return await httpClient.requestRaw(requestInfo, rawData);
  }
}

export function createAuthProvider(
  config: AuthConfig,
  deps: AuthFactoryDependencies = {},
): AuthProvider {
  if (!config.organizationUrl) {
    throw new AzureDevOpsAuthenticationError('Organization URL is required');
  }

  if (
    !isAzureDevOpsServicesUrl(config.organizationUrl) &&
    config.method !== AuthenticationMethod.PersonalAccessToken
  ) {
    throw new AzureDevOpsAuthenticationError(
      'Azure DevOps Server requires Personal Access Token authentication',
    );
  }

  if (
    config.method === AuthenticationMethod.PersonalAccessToken &&
    !config.personalAccessToken
  ) {
    throw new AzureDevOpsAuthenticationError(
      'Personal Access Token is required',
    );
  }

  if (
    config.method !== AuthenticationMethod.PersonalAccessToken &&
    config.method !== AuthenticationMethod.AzureIdentity &&
    config.method !== AuthenticationMethod.AzureCli &&
    config.method !== AuthenticationMethod.EntraObo
  ) {
    throw new AzureDevOpsAuthenticationError(
      `Unsupported authentication method: ${String(config.method)}`,
    );
  }

  if (config.method === AuthenticationMethod.EntraObo && !config.credential) {
    throw new AzureDevOpsAuthenticationError(
      'entra-obo authentication needs a per-request user credential; it is only available over the HTTP transport',
    );
  }

  let credentialInstance: TokenCredentialLike | null = null;
  let cachedToken: CachedAccessToken | null = null;
  let inFlightToken: Promise<CachedAccessToken> | null = null;

  const getCredential = async (): Promise<TokenCredentialLike> => {
    if (credentialInstance) {
      return credentialInstance;
    }
    if (config.credential) {
      credentialInstance = config.credential;
      return credentialInstance;
    }

    const identity = deps.loadAzureIdentity
      ? await deps.loadAzureIdentity()
      : await import('@azure/identity');
    credentialInstance =
      config.method === AuthenticationMethod.AzureCli
        ? new identity.AzureCliCredential()
        : createScopedAzureIdentityCredential(
            identity,
            deps.env ?? process.env,
          );
    return credentialInstance;
  };

  const acquireToken = async (forceRefresh = false): Promise<string> => {
    const now = Date.now();
    if (
      !forceRefresh &&
      cachedToken &&
      cachedToken.expiresOnTimestamp - TOKEN_REFRESH_BUFFER_MS > now
    ) {
      return cachedToken.token;
    }

    if (!inFlightToken) {
      inFlightToken = (async () => {
        try {
          const credential = await getCredential();
          const token = await credential.getToken(AZURE_DEVOPS_SCOPE);
          if (!token || !token.token) {
            throw new Error('Failed to acquire token');
          }
          cachedToken = token;
          return token;
        } catch (error) {
          const label =
            config.method === AuthenticationMethod.AzureCli
              ? 'Azure CLI'
              : config.method === AuthenticationMethod.EntraObo
                ? 'Entra on-behalf-of'
                : 'Azure Identity';
          throw new AzureDevOpsAuthenticationError(
            `Failed to acquire ${label} token: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        } finally {
          inFlightToken = null;
        }
      })();
    }

    const resolved = await inFlightToken;
    return resolved.token;
  };

  const getAuthorizationHeader = async (): Promise<string> => {
    if (config.method === AuthenticationMethod.PersonalAccessToken) {
      return createBasicAuthHeader(config.personalAccessToken ?? '');
    }
    const token = await acquireToken(false);
    return `Bearer ${token}`;
  };

  const getBearerToken = async (): Promise<string> => {
    if (config.method === AuthenticationMethod.PersonalAccessToken) {
      throw new AzureDevOpsAuthenticationError(
        'Bearer token is not available for PAT authentication',
      );
    }
    return await acquireToken(false);
  };

  const createRequestHandler = async (): Promise<IRequestHandler> => {
    if (config.method === AuthenticationMethod.PersonalAccessToken) {
      const ado = deps.loadAzureDevOpsApi
        ? await deps.loadAzureDevOpsApi()
        : await import('azure-devops-node-api');
      return ado.getPersonalAccessTokenHandler(
        config.personalAccessToken ?? '',
      );
    }

    const initialToken = await acquireToken(false);
    return new RefreshingBearerCredentialHandler(
      () => cachedToken?.token ?? initialToken,
      () => acquireToken(true),
    );
  };

  return {
    method: config.method,
    getAuthorizationHeader,
    getBearerToken,
    createRequestHandler,
  };
}

/**
 * Classify a connection failure from Azure DevOps WebApi initialization.
 */
export function classifyConnectionError(
  error: unknown,
  organizationUrl: string,
): AzureDevOpsError {
  if (error instanceof AzureDevOpsError) {
    return error;
  }

  const orgDisplay = formatOrgUrlForLog(organizationUrl);
  const message = redactSecrets(
    error instanceof Error ? error.message : String(error),
  );

  if (isLocationLookupFailure(error)) {
    return new AzureDevOpsValidationError(
      `Failed to resolve Azure DevOps API location for org ${orgDisplay}: ${message}. ` +
        'This is usually a wrong or unreachable AZURE_DEVOPS_ORG_URL ' +
        '(expected https://dev.azure.com/<org>), not a credential failure.',
      undefined,
      { cause: new Error(message) },
    );
  }

  if (isCredentialAuthFailure(error)) {
    return new AzureDevOpsAuthenticationError(
      `Failed to authenticate with Azure DevOps: ${message}`,
    );
  }

  return new AzureDevOpsError(`Failed to connect to Azure DevOps: ${message}`);
}

interface DisposableHttpClient {
  dispose?: () => void;
}

interface ApiWithHttpClients {
  http?: DisposableHttpClient;
  rest?: {
    client?: DisposableHttpClient;
  };
}

/**
 * Safely dispose any underlying `typed-rest-client` HttpClient agents on a
 * `WebApi` or sub-client instance so keep-alive sockets do not block exit.
 */
export function disposeApiHttpClients(api: unknown): void {
  if (typeof api !== 'object' || api === null) {
    return;
  }
  const candidate = api as ApiWithHttpClients;
  if (typeof candidate.http?.dispose === 'function') {
    candidate.http.dispose();
  }
  if (typeof candidate.rest?.client?.dispose === 'function') {
    candidate.rest.client.dispose();
  }
}

/**
 * Creates an authenticated `WebApi` client for Azure DevOps and verifies
 * API location reachability once.
 */
export async function createAuthClient(
  config: AuthConfig,
  provider?: AuthProvider,
  deps: AuthFactoryDependencies = {},
): Promise<WebApi> {
  const authProvider = provider ?? createAuthProvider(config, deps);
  const orgDisplay = formatOrgUrlForLog(config.organizationUrl);
  logInfo(`Azure DevOps auth: method=${config.method}, org=${orgDisplay}`);

  let client: WebApi | undefined;
  try {
    const [ado, authHandler] = await Promise.all([
      deps.loadAzureDevOpsApi
        ? deps.loadAzureDevOpsApi()
        : import('azure-devops-node-api'),
      authProvider.createRequestHandler(),
    ]);

    client = new ado.WebApi(config.organizationUrl, authHandler, {
      keepAlive: true,
    });
    const locationsApi = await client.getLocationsApi();
    try {
      await locationsApi.getResourceAreas();
    } finally {
      disposeApiHttpClients(locationsApi);
    }

    return client;
  } catch (error) {
    disposeApiHttpClients(client);
    throw classifyConnectionError(error, config.organizationUrl);
  }
}
