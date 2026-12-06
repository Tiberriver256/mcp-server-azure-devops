import type { ToolContext } from './azure-devops-session.ts';
import type { AzureDevOpsBaseUrls } from '../azure-devops-url.ts';
import {
  buildAreaCacheKey,
  buildAreaOptionsUrl,
  createBoundedAsyncCache,
  parseOptionsCatalog,
  resolveVersionFromCatalog,
} from '../api-version.ts';
import type { ApiResourceLocationLike } from '../api-version.ts';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../errors/index.ts';

const IMS_AREA = 'ims';
const IMS_IDENTITIES_LOCATION_ID = '28010c54-d0c0-4c89-a5b0-1c9e188b9fb7';
const OPTIONS_TIMEOUT_MS = 10_000;
const OPTIONS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const imsAreaCache = createBoundedAsyncCache<Map<
  string,
  ApiResourceLocationLike
> | null>();

export function clearIdentityApiVersionCache(): void {
  imsAreaCache.clear();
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
  const fallback = ctx.config.apiVersion;
  const baseUrl = baseUrls.identityBaseUrl.replace(/\/+$/, '');
  const cacheKey = buildAreaCacheKey(baseUrl, IMS_AREA);
  const optionsUrl = buildAreaOptionsUrl(baseUrl, IMS_AREA);

  const locations = await imsAreaCache.getOrLoad(cacheKey, async () => {
    try {
      const response = await ctx.requestAzureDevOps<unknown>({
        method: 'OPTIONS',
        url: optionsUrl,
        headers: { Accept: 'application/json' },
        timeoutMs: OPTIONS_TIMEOUT_MS,
        maxResponseBytes: OPTIONS_MAX_RESPONSE_BYTES,
        context: 'negotiate ims api-version',
      });
      if (response.status !== 200) {
        return null;
      }
      return parseOptionsCatalog(response.data, {
        allowEmpty: false,
        includeUnkeyedEntries: true,
      });
    } catch {
      return null;
    }
  });

  return resolveVersionFromCatalog(
    locations,
    IMS_IDENTITIES_LOCATION_ID,
    'identities',
    fallback,
    { fallbackToFirstVersioned: true },
  ).apiVersion;
}

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ResolvedIdentity {
  id: string;
  displayName?: string;
  uniqueName?: string;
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
    const accountObj: unknown = (rawProps as Record<string, unknown>).Account;
    if (
      typeof accountObj === 'object' &&
      accountObj !== null &&
      '$value' in accountObj
    ) {
      const val: unknown = (accountObj as Record<string, unknown>).$value;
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

  const baseUrls =
    organizationId && typeof ctx.resolveBaseUrls === 'function'
      ? ctx.resolveBaseUrls({ organizationId })
      : ctx.baseUrls;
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

  if (candidates.length === 1) {
    const [only] = candidates;
    return {
      id: only.id,
      displayName: getIdentityDisplayName(only),
      uniqueName: getIdentityAccount(only),
    };
  }

  const needle = trimmed.toLowerCase();
  const exactMatches = candidates.filter((entry) => {
    const account = getIdentityAccount(entry)?.toLowerCase();
    const mail = entry.properties?.Mail?.$value?.toLowerCase();
    const acct = entry.properties?.Account?.$value?.toLowerCase();
    return account === needle || mail === needle || acct === needle;
  });

  if (exactMatches.length === 1) {
    const [exact] = exactMatches;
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
}
