import type {
  SharedMetadataCacheHandle,
  ToolContext,
} from './azure-devops-session.ts';
import type { AzureDevOpsBaseUrls } from '../azure-devops-url.ts';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../errors/index.ts';
import { createContextApiVersionNegotiator } from '../http/api-version-client.ts';

const IMS_AREA = 'ims';
const IMS_IDENTITIES_LOCATION_ID = '28010c54-d0c0-4c89-a5b0-1c9e188b9fb7';
const IDENTITY_CACHE_KEY = 'identity-resolver:cache:v1';

export const IDENTITY_CACHE_TTL_MS = 10 * 60 * 1000;
export const IDENTITY_CACHE_MAX_ENTRIES = 256;

interface CachedIdentityEntry {
  readonly value: ResolvedIdentity;
  readonly expiresAtMs: number;
}

interface IdentityCacheStore {
  readonly entries: Map<string, CachedIdentityEntry>;
  readonly inFlight: Map<string, Promise<ResolvedIdentity>>;
}

const identityCacheStores = new WeakSet<object>();

function isIdentityCacheStore(value: unknown): value is IdentityCacheStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    identityCacheStores.has(value)
  );
}

function getIdentityCacheStore(
  backingCache: SharedMetadataCacheHandle | undefined,
): IdentityCacheStore | undefined {
  if (!backingCache) {
    return undefined;
  }
  const existing = backingCache.get(IDENTITY_CACHE_KEY);
  if (isIdentityCacheStore(existing)) {
    return existing;
  }
  const store: IdentityCacheStore = {
    entries: new Map(),
    inFlight: new Map(),
  };
  identityCacheStores.add(store);
  backingCache.set(IDENTITY_CACHE_KEY, store);
  return store;
}

function setCachedIdentity(
  store: IdentityCacheStore,
  key: string,
  value: ResolvedIdentity,
  now: number,
): void {
  if (store.entries.has(key)) {
    store.entries.delete(key);
  }
  while (store.entries.size >= IDENTITY_CACHE_MAX_ENTRIES) {
    const oldestKey = store.entries.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    store.entries.delete(oldestKey);
  }
  store.entries.set(key, {
    value: { ...value },
    expiresAtMs: now + IDENTITY_CACHE_TTL_MS,
  });
}

async function withIdentityCache(
  ctx: ToolContext,
  key: string,
  loader: () => Promise<ResolvedIdentity>,
): Promise<ResolvedIdentity> {
  const backingCache = ctx.sharedMetadataCache ?? ctx.sessionCache;
  const store = getIdentityCacheStore(backingCache);
  if (!backingCache || !store) {
    return await loader();
  }

  const now = Date.now();
  const cached = store.entries.get(key);
  if (cached) {
    if (now < cached.expiresAtMs) {
      return { ...cached.value };
    }
    store.entries.delete(key);
  }

  const existingInFlight = store.inFlight.get(key);
  if (existingInFlight) {
    return { ...(await existingInFlight) };
  }

  const pending = loader()
    .then((resolved) => {
      if (backingCache.get(IDENTITY_CACHE_KEY) === store) {
        setCachedIdentity(store, key, resolved, Date.now());
      }
      return resolved;
    })
    .finally(() => {
      if (store.inFlight.get(key) === pending) {
        store.inFlight.delete(key);
      }
    });

  store.inFlight.set(key, pending);
  return { ...(await pending) };
}

function resolveCurrentUserTargetUrl(
  ctx: ToolContext,
  organizationId?: string,
): string {
  const trimmedOrg = organizationId?.trim();
  if (trimmedOrg && typeof ctx.resolveBaseUrls === 'function') {
    const resolved = ctx.resolveBaseUrls({ organizationId: trimmedOrg });
    const url = resolved.coreBaseUrl ?? resolved.identityBaseUrl ?? '';
    return url.replace(/\/+$/, '');
  }

  const baseUrl = (
    ctx.baseUrls?.coreBaseUrl ??
    ctx.config?.organizationUrl ??
    ctx.baseUrls?.identityBaseUrl ??
    ''
  ).replace(/\/+$/, '');

  return trimmedOrg ? `${baseUrl}#org=${trimmedOrg}` : baseUrl;
}

const identityApiVersionNegotiator = createContextApiVersionNegotiator({
  propagateRateLimitError: false,
  catalogOptions: {
    allowEmpty: false,
    includeUnkeyedEntries: true,
  },
  lookupOptions: {
    fallbackToFirstVersioned: true,
  },
});

export function clearIdentityApiVersionCache(): void {
  identityApiVersionNegotiator.clear();
}

export function buildResolveIdentityRequest(params: {
  readonly baseUrls: AzureDevOpsBaseUrls;
  readonly identifier: string;
  readonly apiVersion: string;
}) {
  const baseUrl = params.baseUrls.identityBaseUrl.replace(/\/+$/, '');
  return {
    method: 'GET' as const,
    url: `${baseUrl}/_apis/identities`,
    query: {
      searchFilter: 'General' as const,
      filterValue: params.identifier,
      queryMembership: 'None' as const,
      'api-version': params.apiVersion,
    },
  };
}

async function negotiateIdentityApiVersion(
  ctx: ToolContext,
  baseUrls: AzureDevOpsBaseUrls,
): Promise<string> {
  if (baseUrls.type === 'services') {
    return '7.1';
  }
  return await identityApiVersionNegotiator.negotiate({
    ctx,
    baseUrl: baseUrls.identityBaseUrl,
    area: IMS_AREA,
    locationId: IMS_IDENTITIES_LOCATION_ID,
    resourceName: 'identities',
    fallbackApiVersion: ctx.config.apiVersion,
    context: 'negotiate ims api-version',
  });
}

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ResolvedIdentity {
  id: string;
  displayName?: string | undefined;
  uniqueName?: string | undefined;
}

interface RawIdentity {
  id?: string;
  providerDisplayName?: string;
  customDisplayName?: string;
  properties?: {
    Account?: { $value?: string };
    Mail?: { $value?: string };
  };
}

interface IdentitiesResponse {
  value?: RawIdentity[];
}

export function isUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

/**
 * Resolve the currently authenticated caller's Azure DevOps identity GUID via
 * `connection.connect()` (`/_apis/connectionData`), which works across both
 * Azure DevOps Services (Cloud) and Azure DevOps Server 2019–2022 (On-Prem).
 */
export async function resolveCurrentUserId(
  ctx: ToolContext,
  organizationId?: string,
): Promise<ResolvedIdentity> {
  const targetUrl = resolveCurrentUserTargetUrl(ctx, organizationId);
  const cacheKey = `currentUser\0${targetUrl}`;

  return await withIdentityCache(ctx, cacheKey, async () => {
    const connection = await ctx.getWebApi(organizationId);
    const connData = await connection.connect();
    const user = connData?.authenticatedUser;
    const id = user?.id?.trim();
    if (!id) {
      throw new AzureDevOpsResourceNotFoundError(
        'Unable to determine authenticated user identity from Azure DevOps connectionData',
      );
    }
    const rawProps: unknown = user?.properties;
    let uniqueName: string | undefined;
    if (
      typeof rawProps === 'object' &&
      rawProps !== null &&
      'Account' in rawProps
    ) {
      const accountObj: unknown = (rawProps as Record<string, unknown>)[
        'Account'
      ];
      if (
        typeof accountObj === 'object' &&
        accountObj !== null &&
        '$value' in accountObj
      ) {
        const val: unknown = (accountObj as Record<string, unknown>)['$value'];
        if (typeof val === 'string') {
          uniqueName = val;
        }
      }
    }
    return {
      id,
      displayName: user?.providerDisplayName ?? user?.customDisplayName,
      uniqueName,
    };
  });
}

function getIdentityAccount(identity: RawIdentity): string | undefined {
  return (
    identity.properties?.Mail?.$value ?? identity.properties?.Account?.$value
  );
}

function getIdentityDisplayName(identity: RawIdentity): string | undefined {
  return identity.customDisplayName ?? identity.providerDisplayName;
}

/**
 * Resolve an identity identifier (UUID, email, UPN, domain\alias, or display name)
 * to a single unambiguous Azure DevOps identity GUID across Cloud (`vssps`) and
 * On-Prem Server (`coreBaseUrl`).
 */
export async function resolveIdentityId(
  ctx: ToolContext,
  identifier: string,
  organizationId?: string,
): Promise<ResolvedIdentity> {
  const trimmed = identifier.trim();
  if (!trimmed) {
    throw new AzureDevOpsValidationError(
      'Identity identifier must not be empty',
    );
  }

  if (isUuid(trimmed)) {
    return { id: trimmed };
  }

  const trimmedOrg = organizationId?.trim();
  const baseUrls =
    trimmedOrg && typeof ctx.resolveBaseUrls === 'function'
      ? ctx.resolveBaseUrls({ organizationId: trimmedOrg })
      : ctx.baseUrls;
  const normalizedIdentityBaseUrl = baseUrls.identityBaseUrl.replace(
    /\/+$/,
    '',
  );
  const normalizedQuery = trimmed.toLowerCase();
  const cacheKey = `identity\0${normalizedIdentityBaseUrl}\0${normalizedQuery}`;

  return await withIdentityCache(ctx, cacheKey, async () => {
    const apiVersion = await negotiateIdentityApiVersion(ctx, baseUrls);
    const req = buildResolveIdentityRequest({
      baseUrls,
      identifier: trimmed,
      apiVersion,
    });

    const response = await ctx.requestAzureDevOps<IdentitiesResponse>({
      ...req,
      context: `resolve identity '${trimmed}'`,
    });

    const candidates = (response.data?.value ?? []).filter(
      (entry): entry is RawIdentity & { id: string } =>
        typeof entry.id === 'string' && entry.id.trim().length > 0,
    );

    if (candidates.length === 0) {
      throw new AzureDevOpsResourceNotFoundError(
        `No Azure DevOps identity found matching '${trimmed}'`,
      );
    }

    const [only] = candidates;
    if (candidates.length === 1 && only !== undefined) {
      return {
        id: only.id,
        displayName: getIdentityDisplayName(only),
        uniqueName: getIdentityAccount(only),
      };
    }

    const exactMatches = candidates.filter((entry) => {
      const account = getIdentityAccount(entry)?.toLowerCase();
      const mail = entry.properties?.Mail?.$value?.toLowerCase();
      const acct = entry.properties?.Account?.$value?.toLowerCase();
      return (
        account === normalizedQuery ||
        mail === normalizedQuery ||
        acct === normalizedQuery
      );
    });

    const [exact] = exactMatches;
    if (exactMatches.length === 1 && exact !== undefined) {
      return {
        id: exact.id,
        displayName: getIdentityDisplayName(exact),
        uniqueName: getIdentityAccount(exact),
      };
    }

    const summary = candidates
      .slice(0, 5)
      .map((entry) => {
        const name = getIdentityDisplayName(entry) ?? 'Unknown';
        const account = getIdentityAccount(entry);
        return account
          ? `${name} <${account}> (${entry.id})`
          : `${name} (${entry.id})`;
      })
      .join(', ');

    throw new AzureDevOpsValidationError(
      `Ambiguous identity '${trimmed}' matched ${candidates.length} identities (${summary}). Provide an exact email/uniqueName or UUID.`,
    );
  });
}
