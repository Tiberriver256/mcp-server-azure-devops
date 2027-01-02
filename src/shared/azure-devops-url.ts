import { AzureDevOpsValidationError } from './errors/azure-devops-errors.ts';

export type AzureDevOpsUrlType = 'services' | 'server';

export interface AzureDevOpsBaseUrls {
  type: AzureDevOpsUrlType;
  organization?: string | undefined;
  collection?: string | undefined;
  instanceBaseUrl?: string | undefined;
  coreBaseUrl: string;
  searchBaseUrl: string;
  identityBaseUrl: string;
  analyticsBaseUrl: string;
  projectFromUrl?: string | undefined;
}

export interface AzureDevOpsUrlOptions {
  organizationId?: string | undefined;
  projectId?: string | undefined;
}

const DEV_AZURE_HOST = 'dev.azure.com';
const SEARCH_HOST = 'almsearch.dev.azure.com';
const IDENTITY_HOST = 'vssps.dev.azure.com';
const ANALYTICS_HOST = 'analytics.dev.azure.com';
const VSTS_HOST_SUFFIX = '.visualstudio.com';

export function resolveAzureDevOpsBaseUrls(
  serverUrl: string,
  options: AzureDevOpsUrlOptions = {},
): AzureDevOpsBaseUrls {
  const url = parseUrl(serverUrl);
  const hostname = url.hostname.toLowerCase();

  if (isServicesHost(hostname)) {
    const organization =
      options.organizationId ?? extractServicesOrganization(url);

    if (!organization) {
      throw new AzureDevOpsValidationError(
        'Could not extract organization from Azure DevOps Services URL',
      );
    }

    const encodedOrg = encodeURIComponent(organization);

    return {
      type: 'services',
      organization,
      coreBaseUrl: `https://${DEV_AZURE_HOST}/${encodedOrg}`,
      searchBaseUrl: `https://${SEARCH_HOST}/${encodedOrg}`,
      identityBaseUrl: `https://${IDENTITY_HOST}/${encodedOrg}`,
      analyticsBaseUrl: `https://${ANALYTICS_HOST}/${encodedOrg}`,
    };
  }

  const serverInfo = extractServerInfo(url, options.projectId);
  const collection = options.organizationId ?? serverInfo.collection;

  if (!collection) {
    throw new AzureDevOpsValidationError(
      'Azure DevOps Server URL must include a collection',
    );
  }

  const instanceBaseUrl = buildBaseUrl(url.origin, serverInfo.instanceSegments);
  const coreBaseUrl = joinUrl(instanceBaseUrl, collection);

  return {
    type: 'server',
    collection,
    instanceBaseUrl,
    coreBaseUrl,
    searchBaseUrl: coreBaseUrl,
    identityBaseUrl: coreBaseUrl,
    analyticsBaseUrl: coreBaseUrl,
    projectFromUrl: serverInfo.projectFromUrl,
  };
}

export function isAzureDevOpsServicesUrl(serverUrl: string): boolean {
  try {
    const url = new URL(serverUrl);
    return isServicesHost(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Format an Azure DevOps organization URL safely for logs:
 * host + pathname only, stripping any embedded userinfo credentials, query string, or hash.
 */
export function formatOrgUrlForLog(organizationUrl: string): string {
  if (!organizationUrl) {
    return '(not set)';
  }
  try {
    const url = new URL(organizationUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return '(invalid org URL)';
    }
    const pathname = url.pathname.replace(/\/+$/, '');
    return `${url.host}${pathname}` || url.host;
  } catch {
    return '(invalid org URL)';
  }
}

/**
 * Extract the organization (Services) or collection (Server) name from an
 * Azure DevOps URL, returning undefined when extraction fails.
 */
export function getOrgNameFromUrl(url?: string): string | undefined {
  if (!url) {
    return undefined;
  }

  try {
    const resolved = resolveAzureDevOpsBaseUrls(url);
    return resolved.organization ?? resolved.collection;
  } catch {
    return undefined;
  }
}

function parseUrl(input: string): URL {
  try {
    const url = new URL(input);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new AzureDevOpsValidationError(
        'Organization URL must start with http:// or https://',
      );
    }
    return url;
  } catch (error) {
    if (error instanceof AzureDevOpsValidationError) {
      throw error;
    }
    throw new AzureDevOpsValidationError(
      'Organization URL must include a valid http or https scheme',
    );
  }
}

function isServicesHost(hostname: string): boolean {
  return hostname === DEV_AZURE_HOST || hostname.endsWith(VSTS_HOST_SUFFIX);
}

function extractServicesOrganization(url: URL): string {
  if (url.hostname.toLowerCase() === DEV_AZURE_HOST) {
    const segments = getPathSegments(url);
    return segments[0] ?? '';
  }

  const hostParts = url.hostname.split('.');
  return hostParts[0] ?? '';
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new AzureDevOpsValidationError(
      `Organization URL contains malformed percent-encoding in segment '${segment}'`,
    );
  }
}

function getPathSegments(url: URL): string[] {
  return url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => safeDecodeSegment(segment));
}

function extractServerInfo(
  url: URL,
  projectId?: string,
): {
  instanceSegments: string[];
  collection?: string | undefined;
  projectFromUrl?: string | undefined;
} {
  const segments = getPathSegments(url);
  const normalizedProject = projectId?.toLowerCase();

  if (segments.length === 0) {
    return { instanceSegments: [] };
  }

  if (segments.length === 1) {
    const [segment] = segments;
    if (segment === undefined) {
      return { instanceSegments: [] };
    }
    if (segment.toLowerCase() === 'tfs') {
      return { instanceSegments: [segment] };
    }
    return { instanceSegments: [], collection: segment };
  }

  const lastSegment = segments[segments.length - 1];
  if (lastSegment === undefined) {
    return { instanceSegments: [] };
  }
  if (normalizedProject && lastSegment.toLowerCase() === normalizedProject) {
    const collection = segments[segments.length - 2];
    const instanceSegments = segments.slice(0, -2);
    return {
      instanceSegments,
      collection,
      projectFromUrl: lastSegment,
    };
  }

  return {
    instanceSegments: segments.slice(0, -1),
    collection: lastSegment,
  };
}

function buildBaseUrl(origin: string, segments: string[]): string {
  const normalizedOrigin = origin.replace(/\/+$/, '');
  if (segments.length === 0) {
    return normalizedOrigin;
  }

  const encodedPath = segments.map((s) => encodeURIComponent(s)).join('/');
  return `${normalizedOrigin}/${encodedPath}`;
}

function joinUrl(base: string, segment: string): string {
  return `${base.replace(/\/+$/, '')}/${encodeURIComponent(segment)}`;
}
