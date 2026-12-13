import { redactSecrets } from '../errors/azure-devops-errors.ts';
import { extractOrganizationFromUrl } from '../events/event-uri.ts';
import {
  buildAdoEventResourceUri,
  buildAdoResourceUri,
  getMimeType,
  parseAdoEventResourceUri,
  parseAdoResourceUri,
} from './ado-resource-uri.ts';
import type {
  AdoResourceRef,
  ParsedAdoEventResourceUri,
  ParsedAdoResourceUri,
} from './ado-resource-uri.ts';

export interface ToolResourceLink {
  readonly type: 'resource_link';
  readonly uri: string;
  readonly name: string;
  readonly mimeType: string;
}

export interface DeriveToolResourceLinksInput {
  readonly toolName: string;
  readonly rawArgs: unknown;
  readonly resultText: string;
  readonly structuredContent?: Record<string, unknown>;
  readonly organization?: string;
  readonly defaultProject?: string;
  readonly eventsEnabled?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asPositiveSafeInt(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
    }
  }
  return undefined;
}

function sanitizeIdentifier(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return undefined;
    }
  }
  if (trimmed.includes('@') || trimmed.includes('://')) {
    return undefined;
  }
  return trimmed;
}

export function sanitizeLinkName(raw: string): string {
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      cleaned += ' ';
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }
    cleaned += raw[i];
  }
  return redactSecrets(cleaned.replace(/\s+/g, ' ').trim());
}

function normalizePath(rawPath: string | undefined): string {
  const trimmed = rawPath?.trim() ?? '';
  if (trimmed.length === 0) {
    return '/';
  }
  const segments = trimmed.split('/').filter(Boolean);
  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

function parseResultJson(
  resultText: string,
): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(resultText);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function resolveOrganization(
  args: Record<string, unknown>,
  fallbackOrg: string | undefined,
  resultJson: Record<string, unknown> | undefined,
  projectHint: string | undefined,
): string | undefined {
  const explicit = sanitizeIdentifier(asNonEmptyString(args.organizationId));
  if (explicit) {
    return explicit;
  }
  const configured = sanitizeIdentifier(fallbackOrg);
  if (configured) {
    return configured;
  }
  const urlFromResult = asNonEmptyString(resultJson?.url);
  if (urlFromResult) {
    return sanitizeIdentifier(
      extractOrganizationFromUrl(urlFromResult, projectHint),
    );
  }
  return undefined;
}

function resolveProject(
  explicitProject: unknown,
  defaultProject: string | undefined,
): string | undefined {
  const explicit = sanitizeIdentifier(asNonEmptyString(explicitProject));
  if (explicit && explicit !== 'no default project') {
    return explicit;
  }
  const fallback = sanitizeIdentifier(defaultProject);
  return fallback && fallback !== 'no default project' ? fallback : undefined;
}

function buildVerifiedRepoLink(
  spec: ParsedAdoResourceUri,
  name: string,
  mimeType: string,
): ToolResourceLink | undefined {
  try {
    const uri = buildAdoResourceUri(spec);
    parseAdoResourceUri(uri);
    const safeName = sanitizeLinkName(name);
    return {
      type: 'resource_link',
      uri,
      name: safeName,
      mimeType,
    };
  } catch {
    return undefined;
  }
}

function buildVerifiedEventLink(
  spec: ParsedAdoEventResourceUri,
  name: string,
): ToolResourceLink | undefined {
  try {
    const uri = buildAdoEventResourceUri(spec);
    parseAdoEventResourceUri(uri);
    const safeName = sanitizeLinkName(name);
    return {
      type: 'resource_link',
      uri,
      name: safeName,
      mimeType: 'application/json',
    };
  } catch {
    return undefined;
  }
}

function resolveFileRef(args: Record<string, unknown>): AdoResourceRef {
  const version = sanitizeIdentifier(asNonEmptyString(args.version));
  const versionType = asNonEmptyString(args.versionType)?.toLowerCase();
  if (!version || !versionType) {
    return { kind: 'default' };
  }
  switch (versionType) {
    case 'branch':
      return { kind: 'branch', branch: version };
    case 'commit':
      return { kind: 'commit', commit: version };
    case 'tag':
      return { kind: 'tag', tag: version };
    default:
      return { kind: 'default' };
  }
}

function deriveFileContentLinks(
  args: Record<string, unknown>,
  resultText: string,
  structuredContent: Record<string, unknown> | undefined,
  organization: string | undefined,
  defaultProject: string | undefined,
): ToolResourceLink[] {
  const project = resolveProject(args.projectId, defaultProject);
  const repository = sanitizeIdentifier(asNonEmptyString(args.repositoryId));
  const org = resolveOrganization(args, organization, undefined, project);
  if (!org || !project || !repository) {
    return [];
  }

  const rawPath = asNonEmptyString(args.path);
  const path = normalizePath(rawPath);
  const ref = resolveFileRef(args);
  const resultJson = structuredContent ?? parseResultJson(resultText);
  const isDirectory = resultJson?.isDirectory === true;
  const mimeType = isDirectory ? 'application/json' : getMimeType(path);
  const link = buildVerifiedRepoLink(
    { organization: org, project, repository, path, ref },
    `${repository}${path}`,
    mimeType,
  );
  return link ? [link] : [];
}

function deriveWikiPageLinks(
  args: Record<string, unknown>,
  organization: string | undefined,
  defaultProject: string | undefined,
): ToolResourceLink[] {
  const project = resolveProject(args.projectId, defaultProject);
  const wikiId = sanitizeIdentifier(asNonEmptyString(args.wikiId));
  const rawPagePath = asNonEmptyString(args.pagePath);
  const org = resolveOrganization(args, organization, undefined, project);
  if (!org || !project || !wikiId || !rawPagePath) {
    return [];
  }

  const path = normalizePath(rawPagePath);
  const link = buildVerifiedRepoLink(
    {
      organization: org,
      project,
      repository: wikiId,
      path,
      ref: { kind: 'default' },
    },
    `${wikiId}${path}`,
    'text/markdown',
  );
  return link ? [link] : [];
}

function derivePullRequestLinks(
  args: Record<string, unknown>,
  resultText: string,
  structuredContent: Record<string, unknown> | undefined,
  organization: string | undefined,
  defaultProject: string | undefined,
  eventsEnabled: boolean,
): ToolResourceLink[] {
  const resultJson = structuredContent ?? parseResultJson(resultText);
  const repoObj = isRecord(resultJson?.repository)
    ? resultJson.repository
    : undefined;
  const repoProjectObj = isRecord(repoObj?.project)
    ? repoObj.project
    : undefined;

  const project = resolveProject(
    asNonEmptyString(args.projectId) ??
      asNonEmptyString(repoProjectObj?.name) ??
      asNonEmptyString(repoProjectObj?.id),
    defaultProject,
  );
  const pullRequestId =
    asPositiveSafeInt(resultJson?.pullRequestId) ??
    asPositiveSafeInt(args.pullRequestId);
  const org = resolveOrganization(args, organization, resultJson, project);
  if (!org || !project || pullRequestId === undefined) {
    return [];
  }

  const links: ToolResourceLink[] = [];
  const repository = sanitizeIdentifier(
    asNonEmptyString(repoObj?.name) ?? asNonEmptyString(repoObj?.id),
  );
  if (repository) {
    const repoLink = buildVerifiedRepoLink(
      {
        organization: org,
        project,
        repository,
        path: '/',
        ref: { kind: 'pullrequest', pullRequestId },
      },
      `Pull Request #${pullRequestId}`,
      'application/json',
    );
    if (repoLink) {
      links.push(repoLink);
    }
  }

  if (eventsEnabled) {
    const eventLink = buildVerifiedEventLink(
      {
        organization: org,
        project,
        target: { kind: 'pull-request', pullRequestId },
      },
      `Pull Request #${pullRequestId} Events`,
    );
    if (eventLink) {
      links.push(eventLink);
    }
  }

  return links;
}

function deriveWorkItemLinks(
  args: Record<string, unknown>,
  resultText: string,
  structuredContent: Record<string, unknown> | undefined,
  organization: string | undefined,
  defaultProject: string | undefined,
  eventsEnabled: boolean,
): ToolResourceLink[] {
  if (!eventsEnabled) {
    return [];
  }
  const resultJson = structuredContent ?? parseResultJson(resultText);
  const fieldsObj = isRecord(resultJson?.fields)
    ? resultJson.fields
    : undefined;
  const project = resolveProject(
    asNonEmptyString(fieldsObj?.['System.TeamProject']) ??
      asNonEmptyString(args.projectId),
    defaultProject,
  );
  const workItemId =
    asPositiveSafeInt(resultJson?.id) ?? asPositiveSafeInt(args.workItemId);
  const org = resolveOrganization(args, organization, resultJson, project);
  if (!org || !project || workItemId === undefined) {
    return [];
  }

  const link = buildVerifiedEventLink(
    {
      organization: org,
      project,
      target: { kind: 'work-item', workItemId },
    },
    `Work Item #${workItemId} Events`,
  );
  return link ? [link] : [];
}

function derivePipelineRunLinks(
  args: Record<string, unknown>,
  resultText: string,
  structuredContent: Record<string, unknown> | undefined,
  organization: string | undefined,
  defaultProject: string | undefined,
  eventsEnabled: boolean,
): ToolResourceLink[] {
  if (!eventsEnabled) {
    return [];
  }
  const resultJson = structuredContent ?? parseResultJson(resultText);
  const project = resolveProject(args.projectId, defaultProject);
  const runId =
    asPositiveSafeInt(resultJson?.id) ?? asPositiveSafeInt(args.runId);
  const org = resolveOrganization(args, organization, resultJson, project);
  if (!org || !project || runId === undefined) {
    return [];
  }

  const link = buildVerifiedEventLink(
    {
      organization: org,
      project,
      target: { kind: 'pipeline', runId },
    },
    `Pipeline Run #${runId} Events`,
  );
  return link ? [link] : [];
}

/**
 * Derive canonical `ado://` MCP `resource_link` content blocks for successful
 * resource-backed tool calls. Omits links gracefully whenever required
 * identifiers are missing, invalid, or event resources are disabled.
 */
export function deriveToolResourceLinks(
  input: DeriveToolResourceLinksInput,
): ToolResourceLink[] {
  const args = isRecord(input.rawArgs) ? input.rawArgs : {};
  const eventsEnabled = input.eventsEnabled ?? true;

  switch (input.toolName) {
    case 'get_file_content':
      return deriveFileContentLinks(
        args,
        input.resultText,
        input.structuredContent,
        input.organization,
        input.defaultProject,
      );
    case 'get_wiki_page':
      return deriveWikiPageLinks(
        args,
        input.organization,
        input.defaultProject,
      );
    case 'get_pull_request':
      return derivePullRequestLinks(
        args,
        input.resultText,
        input.structuredContent,
        input.organization,
        input.defaultProject,
        eventsEnabled,
      );
    case 'get_work_item':
      return deriveWorkItemLinks(
        args,
        input.resultText,
        input.structuredContent,
        input.organization,
        input.defaultProject,
        eventsEnabled,
      );
    case 'get_pipeline_run':
      return derivePipelineRunLinks(
        args,
        input.resultText,
        input.structuredContent,
        input.organization,
        input.defaultProject,
        eventsEnabled,
      );
    default:
      return [];
  }
}
