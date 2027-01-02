import type { BuildDefinition } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { normalizeAdoFolderPath } from '../../shared/domain/ado-identifiers.ts';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';

export const PIPELINE_REPOSITORY_TYPES = [
  'azureReposGit',
  'gitHub',
  'gitHubEnterprise',
  'bitbucket',
] as const;
export type PipelineRepositoryType = (typeof PIPELINE_REPOSITORY_TYPES)[number];

const FORBIDDEN_NAME_CHAR_RE = /[/\\:*?"<>|]/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Return true if the trimmed value matches a canonical UUID string.
 */
export function isUuidString(value: string): boolean {
  return UUID_RE.test(value.trim());
}

/**
 * Validate a pipeline or build definition name (non-empty, no control or path characters).
 */
export function validatePipelineName(raw: string, fieldName = 'name'): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AzureDevOpsValidationError(`${fieldName} must be non-empty`);
  }
  if (hasControlChar(trimmed)) {
    throw new AzureDevOpsValidationError(
      `${fieldName} must not contain control characters`,
    );
  }
  if (FORBIDDEN_NAME_CHAR_RE.test(trimmed)) {
    throw new AzureDevOpsValidationError(
      `${fieldName} must not contain forbidden characters (/ \\ : * ? " < > |)`,
    );
  }
  return trimmed;
}

/**
 * Normalize an Azure DevOps pipeline folder path to always start with `\`.
 * Rejects control characters and `..` traversal segments.
 */
export function normalizePipelineFolder(raw?: string): string {
  if (raw === undefined) {
    return '\\';
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '\\';
  }
  if (hasControlChar(trimmed)) {
    throw new AzureDevOpsValidationError(
      'folder must not contain control characters',
    );
  }

  const unified = trimmed.replaceAll('/', '\\');
  const rawSegments = unified.split('\\').filter((seg) => seg.length > 0);
  if (rawSegments.length === 0) {
    return '\\';
  }

  for (const segment of rawSegments) {
    if (segment === '.' || segment === '..') {
      throw new AzureDevOpsValidationError(
        'folder must not contain relative path segments (. or ..)',
      );
    }
    if (FORBIDDEN_NAME_CHAR_RE.test(segment)) {
      throw new AzureDevOpsValidationError(
        `folder segment "${segment}" contains forbidden characters`,
      );
    }
  }

  return normalizeAdoFolderPath(trimmed);
}

/**
 * Validate a YAML pipeline file path (non-empty, trimmed, no control chars or `..` traversal).
 */
export function normalizeYamlPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AzureDevOpsValidationError('yamlPath must be non-empty');
  }
  if (hasControlChar(trimmed)) {
    throw new AzureDevOpsValidationError(
      'yamlPath must not contain control characters',
    );
  }

  const segments = trimmed.replaceAll('\\', '/').split('/');
  for (const segment of segments) {
    if (segment === '..') {
      throw new AzureDevOpsValidationError(
        'yamlPath must not contain ".." path traversal segments',
      );
    }
  }

  return trimmed;
}

export interface CreatePipelineInput {
  readonly name: string;
  readonly folder?: string | undefined;
  readonly yamlPath: string;
  readonly repositoryType?: PipelineRepositoryType | undefined;
  readonly repositoryId: string;
  readonly repositoryName?: string | undefined;
  readonly serviceConnectionId?: string | undefined;
}

export interface CreatePipelineRequestBody {
  readonly name: string;
  readonly folder: string;
  readonly configuration: {
    readonly type: 'yaml';
    readonly path: string;
    readonly repository:
      | {
          readonly id: string;
          readonly name?: string;
          readonly type: 'azureReposGit';
        }
      | {
          readonly fullName: string;
          readonly connection: { readonly id: string };
          readonly type: 'gitHub' | 'gitHubEnterprise' | 'bitbucket';
        };
  };
}

/**
 * Validate `create_pipeline` arguments and build the REST request body for
 * `POST {coreBaseUrl}/{project}/_apis/pipelines`.
 */
export function buildCreatePipelinePayload(
  input: CreatePipelineInput,
): CreatePipelineRequestBody {
  const name = validatePipelineName(input.name, 'name');
  const folder = normalizePipelineFolder(input.folder);
  const yamlPath = normalizeYamlPath(input.yamlPath);
  const repositoryType: PipelineRepositoryType =
    input.repositoryType ?? 'azureReposGit';
  const repositoryId = input.repositoryId.trim();

  if (repositoryId.length === 0) {
    throw new AzureDevOpsValidationError('repositoryId must be non-empty');
  }
  if (hasControlChar(repositoryId)) {
    throw new AzureDevOpsValidationError(
      'repositoryId must not contain control characters',
    );
  }

  if (repositoryType === 'azureReposGit') {
    const trimmedName = input.repositoryName?.trim();
    return {
      name,
      folder,
      configuration: {
        type: 'yaml',
        path: yamlPath,
        repository: {
          id: repositoryId,
          ...(trimmedName ? { name: trimmedName } : {}),
          type: 'azureReposGit',
        },
      },
    };
  }

  const connectionId = input.serviceConnectionId?.trim() ?? '';
  if (!isUuidString(connectionId)) {
    throw new AzureDevOpsValidationError(
      `serviceConnectionId must be a valid UUID when repositoryType is "${repositoryType}"`,
    );
  }

  return {
    name,
    folder,
    configuration: {
      type: 'yaml',
      path: yamlPath,
      repository: {
        fullName: repositoryId,
        connection: { id: connectionId },
        type: repositoryType,
      },
    },
  };
}

/**
 * Build the `POST {coreBaseUrl}/{project}/_apis/pipelines?api-version=...` URL.
 */
export function buildCreatePipelineUrl(params: {
  readonly coreBaseUrl: string;
  readonly projectId: string;
  readonly apiVersion: string;
}): string {
  const base = params.coreBaseUrl.replace(/\/+$/, '');
  return `${base}/${encodeURIComponent(params.projectId)}/_apis/pipelines?api-version=${encodeURIComponent(params.apiVersion)}`;
}

export interface CreatePipelineResult {
  readonly projectId: string;
  readonly id: number;
  readonly name: string;
  readonly folder: string;
  readonly revision?: number;
  readonly url?: string;
  readonly webUrl?: string;
  readonly yamlPath: string;
  readonly repositoryType: PipelineRepositoryType;
  readonly repositoryId: string;
  readonly repositoryName?: string;
}

interface RawCreatedPipeline {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly folder?: unknown;
  readonly revision?: unknown;
  readonly url?: unknown;
  readonly _links?: { readonly web?: { readonly href?: unknown } };
}

/**
 * Normalize the response from `POST _apis/pipelines`.
 */
export function normalizeCreatePipelineResult(
  raw: unknown,
  context: {
    readonly projectId: string;
    readonly fallbackName: string;
    readonly fallbackFolder: string;
    readonly yamlPath: string;
    readonly repositoryType: PipelineRepositoryType;
    readonly repositoryId: string;
    readonly repositoryName?: string | undefined;
  },
): CreatePipelineResult {
  const record = (
    typeof raw === 'object' && raw !== null ? raw : {}
  ) as RawCreatedPipeline;

  if (
    typeof record.id !== 'number' ||
    !Number.isInteger(record.id) ||
    record.id <= 0
  ) {
    throw new AzureDevOpsValidationError(
      'Azure DevOps returned an invalid pipeline response without a positive numeric id',
    );
  }

  const name =
    typeof record.name === 'string' && record.name.trim().length > 0
      ? record.name
      : context.fallbackName;
  const folder =
    typeof record.folder === 'string' && record.folder.trim().length > 0
      ? normalizePipelineFolder(record.folder)
      : context.fallbackFolder;
  const revision =
    typeof record.revision === 'number' && Number.isInteger(record.revision)
      ? record.revision
      : undefined;
  const url =
    typeof record.url === 'string' && record.url.trim().length > 0
      ? record.url
      : undefined;
  const webUrl =
    typeof record._links?.web?.href === 'string' &&
    record._links.web.href.trim().length > 0
      ? record._links.web.href
      : undefined;

  return {
    projectId: context.projectId,
    id: record.id,
    name,
    folder,
    ...(revision !== undefined ? { revision } : {}),
    ...(url ? { url } : {}),
    ...(webUrl ? { webUrl } : {}),
    yamlPath: context.yamlPath,
    repositoryType: context.repositoryType,
    repositoryId: context.repositoryId,
    ...(context.repositoryName
      ? { repositoryName: context.repositoryName }
      : {}),
  };
}

export interface RenamePipelineInput {
  readonly pipelineId: number;
  readonly newName: string;
  readonly newFolder?: string | undefined;
  readonly comment?: string | undefined;
}

export interface RenamePipelineResult {
  readonly projectId: string;
  readonly pipelineId: number;
  readonly previousName: string;
  readonly name: string;
  readonly previousFolder: string;
  readonly folder: string;
  readonly revision?: number;
  readonly comment?: string;
  readonly url?: string;
  readonly webUrl?: string;
}

/**
 * Validate `rename_pipeline` arguments and produce the updated `BuildDefinition` payload.
 */
export function buildRenamedDefinitionPayload(
  existing: BuildDefinition,
  input: RenamePipelineInput,
): {
  readonly updated: BuildDefinition;
  readonly previousName: string;
  readonly previousFolder: string;
  readonly nextName: string;
  readonly nextFolder: string;
  readonly comment?: string;
} {
  if (!Number.isInteger(input.pipelineId) || input.pipelineId <= 0) {
    throw new AzureDevOpsValidationError(
      'pipelineId must be a positive integer',
    );
  }

  const nextName = validatePipelineName(input.newName, 'newName');
  const previousName = existing.name ?? '';
  const previousFolder = normalizePipelineFolder(existing.path);
  const nextFolder =
    input.newFolder !== undefined
      ? normalizePipelineFolder(input.newFolder)
      : previousFolder;

  const trimmedComment = input.comment?.trim();
  const comment =
    trimmedComment && trimmedComment.length > 0 ? trimmedComment : undefined;

  const updated: BuildDefinition = {
    ...existing,
    name: nextName,
    path: nextFolder,
    ...(comment ? { comment } : {}),
  };

  return {
    updated,
    previousName,
    previousFolder,
    nextName,
    nextFolder,
    ...(comment ? { comment } : {}),
  };
}

function extractWebHref(links: unknown): string | undefined {
  if (typeof links !== 'object' || links === null) {
    return undefined;
  }
  const web = (links as { readonly web?: unknown }).web;
  if (typeof web !== 'object' || web === null) {
    return undefined;
  }
  const href = (web as { readonly href?: unknown }).href;
  return typeof href === 'string' && href.trim().length > 0 ? href : undefined;
}

/**
 * Normalize the updated `BuildDefinition` returned by `buildApi.updateDefinition`.
 */
export function normalizeRenamePipelineResult(
  updated: BuildDefinition,
  context: {
    readonly projectId: string;
    readonly pipelineId: number;
    readonly previousName: string;
    readonly previousFolder: string;
    readonly fallbackName: string;
    readonly fallbackFolder: string;
    readonly comment?: string | undefined;
  },
): RenamePipelineResult {
  const webUrl = extractWebHref(updated._links);

  return {
    projectId: context.projectId,
    pipelineId: updated.id ?? context.pipelineId,
    previousName: context.previousName,
    name: updated.name ?? context.fallbackName,
    previousFolder: context.previousFolder,
    folder: normalizePipelineFolder(updated.path ?? context.fallbackFolder),
    ...(typeof updated.revision === 'number'
      ? { revision: updated.revision }
      : {}),
    ...(context.comment ? { comment: context.comment } : {}),
    ...(updated.url ? { url: updated.url } : {}),
    ...(webUrl ? { webUrl } : {}),
  };
}
