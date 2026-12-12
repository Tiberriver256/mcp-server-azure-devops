import { resolveAzureDevOpsBaseUrls } from '../azure-devops-url.ts';

export interface WorkspaceRootInput {
  readonly uri: string;
  readonly name?: string;
}

export interface DetectedWorkspaceRemote {
  readonly path: string;
  readonly orgUrl: string;
  readonly project?: string;
  readonly repository?: string;
  readonly isCloud: boolean;
}

export interface WorkspaceHint {
  readonly path: string;
  readonly orgUrl: string;
  readonly project: string;
  readonly repository?: string;
}

function hasControlBytes(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

/**
 * Convert a single MCP `file://` root URI into a safe local filesystem path.
 *
 * Supports POSIX paths (`file:///home/user/repo`), Windows drive URIs
 * (`file:///C:/repo`), `localhost` authority, and percent-encoded characters
 * such as spaces (`%20`). Rejects non-`file:` schemes, remote/UNC hosts,
 * query/fragment suffixes, encoded path separators (`%2F`/`%5C`), and NUL or
 * control bytes.
 */
export function parseFileRootUri(rawUri: string): string | undefined {
  if (hasControlBytes(rawUri)) {
    return undefined;
  }
  const trimmed = rawUri.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (parsed.protocol !== 'file:') {
    return undefined;
  }

  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return undefined;
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== '' && host !== 'localhost') {
    return undefined;
  }

  if (/%2f/i.test(parsed.pathname) || /%5c/i.test(parsed.pathname)) {
    return undefined;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(parsed.pathname);
  } catch {
    return undefined;
  }

  if (
    decoded.length === 0 ||
    decoded.startsWith('//') ||
    hasControlBytes(decoded)
  ) {
    return undefined;
  }

  const winDrive = /^\/([A-Za-z]):(\/.*)?$/.exec(decoded);
  if (winDrive) {
    const drive = winDrive[1];
    const rest = (winDrive[2] ?? '/').replace(/\/+$/, '') || '/';
    return `${drive}:${rest}`;
  }

  return decoded.replace(/\/+$/, '') || '/';
}

/**
 * Convert an ordered list of MCP client `roots/list` entries into deduplicated,
 * safe local filesystem paths while preserving client root order.
 */
export function parseFileRootUris(
  roots: readonly WorkspaceRootInput[],
): readonly string[] {
  const seen = new Set<string>();
  const localPaths: string[] = [];
  for (const root of roots) {
    const localPath = parseFileRootUri(root.uri);
    if (localPath !== undefined && !seen.has(localPath)) {
      seen.add(localPath);
      localPaths.push(localPath);
    }
  }
  return localPaths;
}

function normalizeComparableOrgUrl(orgUrl: string): string | undefined {
  const trimmed = orgUrl.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  try {
    return resolveAzureDevOpsBaseUrls(trimmed)
      .coreBaseUrl.replace(/\/+$/, '')
      .toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * Pick the first detected Azure DevOps Git remote whose normalized organization
 * or Server collection URL matches the configured server organization URL and
 * carries a non-empty project name.
 */
export function selectMatchingWorkspaceHint(
  configuredOrgUrl: string,
  candidates: readonly DetectedWorkspaceRemote[],
): WorkspaceHint | undefined {
  const expectedOrg = normalizeComparableOrgUrl(configuredOrgUrl);
  if (!expectedOrg) {
    return undefined;
  }

  for (const candidate of candidates) {
    const project = candidate.project?.trim();
    if (!project) {
      continue;
    }
    const candidateOrg = normalizeComparableOrgUrl(candidate.orgUrl);
    if (candidateOrg !== expectedOrg) {
      continue;
    }
    const repository = candidate.repository?.trim();
    return {
      path: candidate.path,
      orgUrl: candidate.orgUrl,
      project,
      ...(repository ? { repository } : {}),
    };
  }

  return undefined;
}
