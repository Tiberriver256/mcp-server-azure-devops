import { AzureDevOpsResourceNotFoundError } from '../errors/azure-devops-errors.ts';
import { ADO_EVENT_RESOURCE_TEMPLATES } from '../events/event-uri.ts';

export { ADO_EVENT_RESOURCE_TEMPLATES };

export type AdoResourceRef =
  | { kind: 'default' }
  | { kind: 'branch'; branch: string }
  | { kind: 'commit'; commit: string }
  | { kind: 'tag'; tag: string }
  | { kind: 'pullrequest'; pullRequestId: number };

export interface ParsedAdoResourceUri {
  readonly organization: string;
  readonly project: string;
  readonly repository: string;
  readonly path: string;
  readonly ref: AdoResourceRef;
}

export interface AdoResourceTemplate {
  readonly uriTemplate: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType?: string;
}

export type AdoEventResourceRef =
  | { kind: 'pull-request'; pullRequestId: number }
  | { kind: 'pipeline'; runId: number }
  | { kind: 'work-item'; workItemId: number }
  | { kind: 'feed' };

export interface ParsedAdoEventResourceUri {
  readonly organization: string;
  readonly project: string;
  readonly target: AdoEventResourceRef;
}

export interface ParsedAdoWorkItemTypeResourceUri {
  readonly organization: string;
  readonly project: string;
  readonly workItemType: string;
}

export const ADO_RESOURCE_TEMPLATES: readonly AdoResourceTemplate[] = [
  {
    uriTemplate: 'ado://{organization}/{project}/{repo}/contents{/path*}',
    name: 'Repository Content',
    description: 'Content from the default branch of a repository',
  },
  {
    uriTemplate:
      'ado://{organization}/{project}/{repo}/branches/{branch}/contents{/path*}',
    name: 'Branch Content',
    description: 'Content from a specific branch of a repository',
  },
  {
    uriTemplate:
      'ado://{organization}/{project}/{repo}/commits/{commit}/contents{/path*}',
    name: 'Commit Content',
    description: 'Content from a specific commit in a repository',
  },
  {
    uriTemplate:
      'ado://{organization}/{project}/{repo}/tags/{tag}/contents{/path*}',
    name: 'Tag Content',
    description: 'Content from a specific tag in a repository',
  },
  {
    uriTemplate:
      'ado://{organization}/{project}/{repo}/pullrequests/{prId}/contents{/path*}',
    name: 'Pull Request Content',
    description: 'Content from a specific pull request in a repository',
  },
  {
    uriTemplate: 'ado://{organization}/{project}/work-item-types/{type}',
    name: 'Work Item Type',
    description:
      'Work item type form layout and field metadata (visible, required, and hidden fields)',
    mimeType: 'application/json',
  },
  ...ADO_EVENT_RESOURCE_TEMPLATES,
];

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid percent-encoding in resource URI segment '${segment}'`,
    );
  }
}

function encodePathSegment(segment: string, escapeContents = false): string {
  if (segment === '.') {
    return '%2E';
  }
  if (segment === '..') {
    return '%2E%2E';
  }
  if (escapeContents && segment === 'contents') {
    return '%63ontents';
  }
  return encodeURIComponent(segment);
}

function extractRawAdoSegments(uriString: string): string[] {
  const withoutScheme = uriString.replace(/^ado:\/\//i, '');
  const endIdx = withoutScheme.search(/[?#]/);
  const authorityAndPath =
    endIdx === -1 ? withoutScheme : withoutScheme.slice(0, endIdx);
  return authorityAndPath.split('/').filter(Boolean);
}

/**
 * Parse an `ado://` MCP resource URI into structured components.
 *
 * Correctly extracts `organization` from `uri.host` (and handles `ado:///org/...`
 * triple-slash URIs gracefully) so `{project}` and `{repo}` align with the
 * advertised URI templates. Also supports branch/tag names containing slashes
 * (everything between `branches/` or `tags/` and `/contents`).
 */
export function parseAdoResourceUri(uriString: string): ParsedAdoResourceUri {
  let uri: URL;
  try {
    uri = new URL(uriString);
  } catch {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid resource URI: ${uriString}`,
    );
  }

  if (uri.protocol !== 'ado:') {
    throw new AzureDevOpsResourceNotFoundError(
      `Unsupported protocol: ${uri.protocol}`,
    );
  }

  const rawAllSegments = extractRawAdoSegments(uriString);

  const [rawOrg, rawProject, rawRepo, ...rawRest] = rawAllSegments;
  if (
    rawOrg === undefined ||
    rawProject === undefined ||
    rawRepo === undefined
  ) {
    throw new AzureDevOpsResourceNotFoundError(
      `Resource URI must include organization, project, and repository: ${uriString}`,
    );
  }

  const organization = safeDecode(rawOrg);
  const project = safeDecode(rawProject);
  const repository = safeDecode(rawRepo);

  const [rawSelector] = rawRest;
  if (rawSelector === undefined) {
    return {
      organization,
      project,
      repository,
      path: '/',
      ref: { kind: 'default' },
    };
  }

  const selector = safeDecode(rawSelector);
  if (selector === 'contents') {
    const fileSegments = rawRest.slice(1).map((s) => safeDecode(s));
    const filePath =
      fileSegments.length > 0 ? `/${fileSegments.join('/')}` : '/';
    return {
      organization,
      project,
      repository,
      path: filePath,
      ref: { kind: 'default' },
    };
  }

  if (
    selector === 'branches' ||
    selector === 'commits' ||
    selector === 'tags' ||
    selector === 'pullrequests'
  ) {
    const rawAfterSelector = rawRest.slice(1);
    if (rawAfterSelector.length === 0) {
      throw new AzureDevOpsResourceNotFoundError(
        `Missing identifier after '${selector}' in resource URI: ${uriString}`,
      );
    }

    // Match literal unencoded `contents` delimiter first so `%63ontents` in ref names round-trips cleanly.
    const contentsIndex = rawAfterSelector.indexOf('contents');
    const rawRefSegments =
      contentsIndex === -1
        ? rawAfterSelector
        : rawAfterSelector.slice(0, contentsIndex);
    const rawFileSegments =
      contentsIndex === -1 ? [] : rawAfterSelector.slice(contentsIndex + 1);

    if (rawRefSegments.length === 0) {
      throw new AzureDevOpsResourceNotFoundError(
        `Missing identifier after '${selector}' in resource URI: ${uriString}`,
      );
    }

    const refValue = rawRefSegments.map((s) => safeDecode(s)).join('/');
    const fileSegments = rawFileSegments.map((s) => safeDecode(s));
    const filePath =
      fileSegments.length > 0 ? `/${fileSegments.join('/')}` : '/';

    switch (selector) {
      case 'branches':
        return {
          organization,
          project,
          repository,
          path: filePath,
          ref: { kind: 'branch', branch: refValue },
        };
      case 'commits':
        return {
          organization,
          project,
          repository,
          path: filePath,
          ref: { kind: 'commit', commit: refValue },
        };
      case 'tags':
        return {
          organization,
          project,
          repository,
          path: filePath,
          ref: { kind: 'tag', tag: refValue },
        };
      case 'pullrequests': {
        if (!/^\d+$/.test(refValue)) {
          throw new AzureDevOpsResourceNotFoundError(
            `Invalid pull request ID '${refValue}' in resource URI: ${uriString}`,
          );
        }
        const prId = Number.parseInt(refValue, 10);
        if (!Number.isSafeInteger(prId) || prId <= 0) {
          throw new AzureDevOpsResourceNotFoundError(
            `Invalid pull request ID '${refValue}' in resource URI: ${uriString}`,
          );
        }
        return {
          organization,
          project,
          repository,
          path: filePath,
          ref: { kind: 'pullrequest', pullRequestId: prId },
        };
      }
    }
  }

  throw new AzureDevOpsResourceNotFoundError(
    `Unsupported resource path segment '${selector}' in URI: ${uriString}`,
  );
}

/**
 * Construct a canonical `ado://` resource URI from parsed components.
 */
export function buildAdoResourceUri(parsed: ParsedAdoResourceUri): string {
  const org = encodePathSegment(parsed.organization);
  const project = encodePathSegment(parsed.project);
  const repo = encodePathSegment(parsed.repository);
  const normalizedPath = parsed.path
    .split('/')
    .filter(Boolean)
    .map((s) => encodePathSegment(s))
    .join('/');
  const contentsSuffix = normalizedPath
    ? `contents/${normalizedPath}`
    : 'contents';

  switch (parsed.ref.kind) {
    case 'default':
      return `ado://${org}/${project}/${repo}/${contentsSuffix}`;
    case 'branch': {
      const encodedBranch = parsed.ref.branch
        .split('/')
        .map((s) => encodePathSegment(s, true))
        .join('/');
      return `ado://${org}/${project}/${repo}/branches/${encodedBranch}/${contentsSuffix}`;
    }
    case 'commit':
      return `ado://${org}/${project}/${repo}/commits/${encodePathSegment(parsed.ref.commit, true)}/${contentsSuffix}`;
    case 'tag': {
      const encodedTag = parsed.ref.tag
        .split('/')
        .map((s) => encodePathSegment(s, true))
        .join('/');
      return `ado://${org}/${project}/${repo}/tags/${encodedTag}/${contentsSuffix}`;
    }
    case 'pullrequest':
      return `ado://${org}/${project}/${repo}/pullrequests/${parsed.ref.pullRequestId}/${contentsSuffix}`;
  }
}

const MIME_TYPES = new Map<string, string>([
  ['txt', 'text/plain'],
  ['html', 'text/html'],
  ['htm', 'text/html'],
  ['css', 'text/css'],
  ['js', 'application/javascript'],
  ['json', 'application/json'],
  ['xml', 'application/xml'],
  ['md', 'text/markdown'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['svg', 'image/svg+xml'],
  ['pdf', 'application/pdf'],
  ['ts', 'application/typescript'],
  ['tsx', 'application/typescript'],
  ['py', 'text/x-python'],
  ['cs', 'text/x-csharp'],
  ['java', 'text/x-java'],
  ['c', 'text/x-c'],
  ['cpp', 'text/x-c++'],
  ['cc', 'text/x-c++'],
  ['go', 'text/x-go'],
  ['rs', 'text/x-rust'],
  ['rb', 'text/x-ruby'],
  ['sh', 'text/x-sh'],
  ['yaml', 'text/yaml'],
  ['yml', 'text/yaml'],
]);

/**
 * Determine MIME type for a repository file path based on extension.
 */
export function getMimeType(filePath: string): string {
  const lastSegment = filePath.split('/').pop() ?? '';
  const dotIndex = lastSegment.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === lastSegment.length - 1) {
    return 'text/plain';
  }
  const extension = lastSegment.slice(dotIndex + 1).toLowerCase();
  return MIME_TYPES.get(extension) ?? 'text/plain';
}

function parsePositiveIntSegment(
  raw: string,
  label: string,
  uriString: string,
): number {
  if (!/^\d+$/.test(raw)) {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid ${label} '${raw}' in event resource URI: ${uriString}`,
    );
  }
  const num = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid ${label} '${raw}' in event resource URI: ${uriString}`,
    );
  }
  return num;
}

/**
 * Construct a canonical `ado://{organization}/{project}/events/...` MCP resource URI
 * preserving exact organization and project casing.
 */
export function buildAdoEventResourceUri(
  parsed: ParsedAdoEventResourceUri,
): string {
  const org = encodePathSegment(parsed.organization);
  const project = encodePathSegment(parsed.project);
  switch (parsed.target.kind) {
    case 'feed':
      return `ado://${org}/${project}/events/feed`;
    case 'pull-request':
      return `ado://${org}/${project}/events/pull-requests/${parsed.target.pullRequestId}`;
    case 'pipeline':
      return `ado://${org}/${project}/events/pipelines/${parsed.target.runId}`;
    case 'work-item':
      return `ado://${org}/${project}/events/work-items/${parsed.target.workItemId}`;
  }
}

/**
 * Return true iff the URI is a valid `ado://` event resource URI (`/{org}/{project}/events/...`).
 */
export function isAdoEventResourceUri(uriString: string): boolean {
  try {
    parseAdoEventResourceUri(uriString);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse an `ado://{organization}/{project}/events/...` MCP resource URI.
 */
export function parseAdoEventResourceUri(
  uriString: string,
): ParsedAdoEventResourceUri {
  let uri: URL;
  try {
    uri = new URL(uriString);
  } catch {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid event resource URI: ${uriString}`,
    );
  }

  if (uri.protocol !== 'ado:') {
    throw new AzureDevOpsResourceNotFoundError(
      `Unsupported protocol: ${uri.protocol}`,
    );
  }

  const allSegments = extractRawAdoSegments(uriString).map((segment) =>
    safeDecode(segment),
  );

  if (allSegments.length < 4 || allSegments[2] !== 'events') {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid event resource URI '${uriString}'. Expected ado://{org}/{project}/events/(pull-requests/{prId}|pipelines/{runId}|work-items/{workItemId}|feed)`,
    );
  }

  const [organization, project, , kind, rawId, ...extra] = allSegments;
  if (
    organization === undefined ||
    project === undefined ||
    kind === undefined
  ) {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid event resource URI '${uriString}'. Expected ado://{org}/{project}/events/(pull-requests/{prId}|pipelines/{runId}|work-items/{workItemId}|feed)`,
    );
  }
  if (extra.length > 0) {
    throw new AzureDevOpsResourceNotFoundError(
      `Unexpected trailing path segments in event resource URI: ${uriString}`,
    );
  }

  switch (kind) {
    case 'feed':
      if (rawId !== undefined) {
        throw new AzureDevOpsResourceNotFoundError(
          `Unexpected path segment after 'feed' in event resource URI: ${uriString}`,
        );
      }
      return { organization, project, target: { kind: 'feed' } };
    case 'pull-requests':
      if (rawId === undefined) {
        throw new AzureDevOpsResourceNotFoundError(
          `Missing pullRequestId in event resource URI: ${uriString}`,
        );
      }
      return {
        organization,
        project,
        target: {
          kind: 'pull-request',
          pullRequestId: parsePositiveIntSegment(
            rawId,
            'pullRequestId',
            uriString,
          ),
        },
      };
    case 'pipelines':
      if (rawId === undefined) {
        throw new AzureDevOpsResourceNotFoundError(
          `Missing runId in event resource URI: ${uriString}`,
        );
      }
      return {
        organization,
        project,
        target: {
          kind: 'pipeline',
          runId: parsePositiveIntSegment(rawId, 'runId', uriString),
        },
      };
    case 'work-items':
      if (rawId === undefined) {
        throw new AzureDevOpsResourceNotFoundError(
          `Missing workItemId in event resource URI: ${uriString}`,
        );
      }
      return {
        organization,
        project,
        target: {
          kind: 'work-item',
          workItemId: parsePositiveIntSegment(rawId, 'workItemId', uriString),
        },
      };
    default:
      throw new AzureDevOpsResourceNotFoundError(
        `Unsupported event resource type '${kind}' in URI: ${uriString}`,
      );
  }
}

/**
 * Construct a canonical `ado://{organization}/{project}/work-item-types/{type}`
 * MCP resource URI preserving exact organization, project, and type casing.
 */
export function buildAdoWorkItemTypeResourceUri(
  parsed: ParsedAdoWorkItemTypeResourceUri,
): string {
  const org = encodePathSegment(parsed.organization);
  const project = encodePathSegment(parsed.project);
  const workItemType = encodePathSegment(parsed.workItemType);
  return `ado://${org}/${project}/work-item-types/${workItemType}`;
}

/**
 * Parse an `ado://{organization}/{project}/work-item-types/{type}` MCP resource URI.
 */
export function parseAdoWorkItemTypeResourceUri(
  uriString: string,
): ParsedAdoWorkItemTypeResourceUri {
  let uri: URL;
  try {
    uri = new URL(uriString);
  } catch {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid work item type resource URI: ${uriString}`,
    );
  }

  if (uri.protocol !== 'ado:') {
    throw new AzureDevOpsResourceNotFoundError(
      `Unsupported protocol: ${uri.protocol}`,
    );
  }

  const allSegments = extractRawAdoSegments(uriString).map((segment) =>
    safeDecode(segment),
  );

  if (allSegments.length !== 4 || allSegments[2] !== 'work-item-types') {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid work item type resource URI '${uriString}'. Expected ado://{organization}/{project}/work-item-types/{type}`,
    );
  }

  const [organization, project, , workItemType] = allSegments;
  if (
    organization === undefined ||
    project === undefined ||
    workItemType === undefined ||
    organization.trim().length === 0 ||
    project.trim().length === 0 ||
    workItemType.trim().length === 0
  ) {
    throw new AzureDevOpsResourceNotFoundError(
      `Invalid work item type resource URI '${uriString}'. Organization, project, and work item type must be non-empty.`,
    );
  }

  return { organization, project, workItemType };
}

/**
 * Return true iff the URI is a valid `ado://{organization}/{project}/work-item-types/{type}` URI.
 */
export function isAdoWorkItemTypeResourceUri(uriString: string): boolean {
  try {
    parseAdoWorkItemTypeResourceUri(uriString);
    return true;
  } catch {
    return false;
  }
}
