import type { WebApi } from 'azure-devops-node-api';
import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type {
  GitVersionDescriptor,
  GitItem,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  GitObjectType,
  GitVersionType,
  VersionControlRecursionType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  normalizeGitBranchName,
  parseGitRepoPath,
} from '../../../shared/domain/ado-identifiers.ts';
import type { ApiErrorResponse } from '../../../shared/errors/index.ts';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
  extractErrorStatusCode,
  isNotFoundError,
} from '../../../shared/errors/index.ts';
import { streamToString } from '../../../shared/utils/stream.ts';

/**
 * Response format for file content
 */
export interface FileContentResponse {
  content: string;
  isDirectory: boolean;
}

const MAX_ERROR_BODY_BYTES = 64 * 1024;
const MAX_RAW_ERROR_SNIPPET_LENGTH = 500;

type HttpResponseStream = NodeJS.ReadableStream & {
  statusCode?: number;
  statusMessage?: string;
  headers?: Record<string, string | string[] | undefined>;
  destroy?: () => void;
  resume?: () => void;
};

interface HttpErrorBody {
  parsedBody: ApiErrorResponse | undefined;
  upstreamMessage: string | undefined;
}

function discardStream(stream: HttpResponseStream): void {
  if (typeof stream.destroy === 'function') {
    stream.destroy();
  } else if (typeof stream.resume === 'function') {
    stream.resume();
  }
}

function getContentTypeHeader(stream: HttpResponseStream): string | undefined {
  const headers = stream.headers;
  if (!headers) {
    return undefined;
  }

  const direct = headers['content-type'];
  if (typeof direct === 'string') {
    return direct;
  }
  if (Array.isArray(direct)) {
    return direct[0];
  }

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'content-type') {
      return Array.isArray(value) ? value[0] : value;
    }
  }

  return undefined;
}

function getMediaType(contentType: string | undefined): string | undefined {
  if (!contentType) {
    return undefined;
  }
  return contentType.split(';', 1)[0]?.trim().toLowerCase();
}

function isJsonContentType(contentType: string | undefined): boolean {
  return getMediaType(contentType) === 'application/json';
}

function isHtmlContentType(contentType: string | undefined): boolean {
  const mediaType = getMediaType(contentType);
  return mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
}

function getNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toApiErrorResponse(value: unknown): ApiErrorResponse | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const record: ApiErrorResponse = {};
  for (const [key, entry] of Object.entries(value)) {
    record[key] = entry;
  }
  return record;
}

function extractUpstreamErrorMessage(
  parsedBody: ApiErrorResponse | undefined,
  rawBody: string,
  contentType: string | undefined,
): string | undefined {
  if (parsedBody) {
    const directMessage =
      getNonEmptyString(parsedBody.message) ??
      getNonEmptyString(parsedBody.Message);
    if (directMessage) {
      return directMessage;
    }

    if (isRecord(parsedBody.value)) {
      const nestedValueMessage =
        getNonEmptyString(parsedBody.value.Message) ??
        getNonEmptyString(parsedBody.value.message);
      if (nestedValueMessage) {
        return nestedValueMessage;
      }
    }

    if (isRecord(parsedBody.error)) {
      const nestedErrorMessage =
        getNonEmptyString(parsedBody.error.message) ??
        getNonEmptyString(parsedBody.error.Message);
      if (nestedErrorMessage) {
        return nestedErrorMessage;
      }
    }

    return rawBody.slice(0, MAX_RAW_ERROR_SNIPPET_LENGTH);
  }

  if (!isHtmlContentType(contentType) && rawBody.length > 0) {
    return rawBody.slice(0, MAX_RAW_ERROR_SNIPPET_LENGTH);
  }

  return undefined;
}

async function readHttpErrorBody(
  stream: HttpResponseStream,
): Promise<HttpErrorBody> {
  let rawBody: string;
  try {
    rawBody = await streamToString(stream, MAX_ERROR_BODY_BYTES);
  } catch {
    discardStream(stream);
    return {
      parsedBody: undefined,
      upstreamMessage: undefined,
    };
  }

  const trimmed = rawBody.trim();
  if (!trimmed) {
    return {
      parsedBody: undefined,
      upstreamMessage: undefined,
    };
  }

  let parsedBody: ApiErrorResponse | undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    parsedBody = toApiErrorResponse(parsed);
  } catch {
    // Non-JSON response body
  }

  return {
    parsedBody,
    upstreamMessage: extractUpstreamErrorMessage(
      parsedBody,
      trimmed,
      getContentTypeHeader(stream),
    ),
  };
}

function isFolderGitItem(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.isFolder === true ||
    value.gitObjectType === GitObjectType.Tree ||
    (typeof value.gitObjectType === 'string' &&
      value.gitObjectType.toLowerCase() === 'tree')
  );
}

function isFolderGitItemMetadata(
  value: unknown,
  normalizedPath: string,
): boolean {
  if (!isRecord(value) || !isFolderGitItem(value)) {
    return false;
  }
  if (typeof value.path !== 'string' || value.path.trim().length === 0) {
    return false;
  }
  return parseGitRepoPath(value.path).path === normalizedPath;
}

function isChildItemPath(
  itemPath: string | undefined,
  normalizedPath: string,
): boolean {
  if (!itemPath) {
    return false;
  }
  const normalizedItemPath = parseGitRepoPath(itemPath).path;
  const dirPrefix = normalizedPath === '/' ? '/' : `${normalizedPath}/`;
  return (
    normalizedItemPath !== normalizedPath &&
    normalizedItemPath.startsWith(dirPrefix)
  );
}

function isDirectoryListing(
  items: GitItem[] | null | undefined,
  normalizedPath: string,
): items is GitItem[] {
  return (
    Array.isArray(items) &&
    (items.length > 1 ||
      items.some(isFolderGitItem) ||
      items.some((item) => isChildItemPath(item.path, normalizedPath)))
  );
}

function isFolderMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    /\b(folder|directory|not a file|not a blob|is a tree)\b/.test(lower) ||
    lower.includes('cannot be downloaded')
  );
}

function isInvalidVersionOrBranchMessage(message: string | undefined): boolean {
  if (!message || isFolderMessage(message)) {
    return false;
  }
  const lower = message.toLowerCase();
  return (
    lower.includes('tf401175') ||
    lower.includes('version descriptor') ||
    lower.includes('could not be resolved to a version') ||
    /\b(invalid|unknown|missing)\s+(branch|commit|tag|version)\b/.test(lower)
  );
}

function isNotFoundErrorOrMessage(error: unknown): boolean {
  if (isNotFoundError(error)) {
    return true;
  }
  if (error instanceof Error) {
    const lower = error.message.toLowerCase();
    return lower.includes('not found') || lower.includes('does not exist');
  }
  return false;
}

function isFolderError(error: unknown): boolean {
  const statusCode = extractErrorStatusCode(error);
  const message = error instanceof Error ? error.message : undefined;
  if (statusCode === 400 && isInvalidVersionOrBranchMessage(message)) {
    return false;
  }
  if (statusCode === 400 || statusCode === 406) {
    return true;
  }
  return message !== undefined && isFolderMessage(message);
}

function formatDetailSuffix(
  statusMessage: string | undefined,
  upstreamMessage: string | undefined,
): string {
  const detail = getNonEmptyString(upstreamMessage);
  if (!detail) {
    return '';
  }
  if (
    statusMessage &&
    detail.toLowerCase() === statusMessage.trim().toLowerCase()
  ) {
    return '';
  }
  return `: ${detail}`;
}

function createNotFoundError(
  normalizedPath: string,
  repositoryId: string,
  projectId: string,
  upstreamMessage?: string,
): AzureDevOpsResourceNotFoundError {
  const detail = getNonEmptyString(upstreamMessage);
  return new AzureDevOpsResourceNotFoundError(
    `Path '${normalizedPath}' not found in repository '${repositoryId}' of project '${projectId}'${detail ? `: ${detail}` : ''}`,
  );
}

function createHttpStatusError(
  statusCode: number,
  statusMessage: string | undefined,
  normalizedPath: string,
  repositoryId: string,
  projectId: string,
  upstreamMessage?: string,
  parsedBody?: ApiErrorResponse,
): AzureDevOpsError {
  const statusSuffix = statusMessage ? ` ${statusMessage}` : '';
  const detailSuffix = formatDetailSuffix(statusMessage, upstreamMessage);
  if (statusCode === 404) {
    return createNotFoundError(
      normalizedPath,
      repositoryId,
      projectId,
      upstreamMessage,
    );
  }
  if (statusCode === 400 || statusCode === 412) {
    return new AzureDevOpsValidationError(
      `Invalid request (HTTP ${statusCode}${statusSuffix}) while fetching path '${normalizedPath}' in repository '${repositoryId}' of project '${projectId}'${detailSuffix}`,
      parsedBody,
    );
  }
  if (statusCode === 401 || statusCode === 203) {
    return new AzureDevOpsAuthenticationError(
      `Authentication failed (HTTP ${statusCode}${statusSuffix}) while fetching path '${normalizedPath}' in repository '${repositoryId}' of project '${projectId}'${detailSuffix}`,
    );
  }
  if (statusCode === 403) {
    return new AzureDevOpsPermissionError(
      `Permission denied (HTTP 403${statusSuffix}) while fetching path '${normalizedPath}' in repository '${repositoryId}' of project '${projectId}'${detailSuffix}`,
    );
  }
  return new AzureDevOpsError(
    `Failed to get content for path '${normalizedPath}' in repository '${repositoryId}' of project '${projectId}': HTTP ${statusCode}${statusSuffix}${detailSuffix}`,
  );
}

async function fetchDirectoryItems(
  gitApi: IGitApi,
  repositoryId: string,
  projectId: string,
  normalizedPath: string,
  gitVersionDescriptor: GitVersionDescriptor | undefined,
): Promise<GitItem[]> {
  return await gitApi.getItems(
    repositoryId,
    projectId,
    normalizedPath,
    VersionControlRecursionType.OneLevel,
    undefined,
    undefined,
    undefined,
    undefined,
    gitVersionDescriptor,
  );
}

async function tryDirectoryFallback(
  gitApi: IGitApi,
  repositoryId: string,
  projectId: string,
  normalizedPath: string,
  gitVersionDescriptor: GitVersionDescriptor | undefined,
): Promise<FileContentResponse | undefined> {
  const items = await fetchDirectoryItems(
    gitApi,
    repositoryId,
    projectId,
    normalizedPath,
    gitVersionDescriptor,
  );

  if (isDirectoryListing(items, normalizedPath)) {
    return {
      content: JSON.stringify(items, null, 2),
      isDirectory: true,
    };
  }

  return undefined;
}

/**
 * Get content of a file or directory from a repository
 *
 * @param connection - Azure DevOps WebApi connection
 * @param projectId - Project ID or name
 * @param repositoryId - Repository ID or name
 * @param path - Path to file or directory
 * @param versionDescriptor - Optional version descriptor for retrieving file at specific commit/branch/tag
 * @returns Content of the file or list of items if path is a directory
 */
export async function getFileContent(
  connection: WebApi,
  projectId: string,
  repositoryId: string,
  path: string = '/',
  versionDescriptor?: { versionType: GitVersionType; version: string },
): Promise<FileContentResponse> {
  const parsedPath = parseGitRepoPath(path);
  const normalizedPath = parsedPath.path;

  try {
    const gitApi = await connection.getGitApi();

    // Create version descriptor for API requests
    const gitVersionDescriptor: GitVersionDescriptor | undefined =
      versionDescriptor
        ? {
            version:
              versionDescriptor.versionType === GitVersionType.Branch
                ? normalizeGitBranchName(versionDescriptor.version)
                : versionDescriptor.version,
            versionType: versionDescriptor.versionType,
            versionOptions: undefined,
          }
        : undefined;

    // Fast-path explicit directory paths (root '/' or trailing '/' or '\')
    if (normalizedPath === '/' || parsedPath.hasTrailingSlash) {
      const items = await fetchDirectoryItems(
        gitApi,
        repositoryId,
        projectId,
        normalizedPath,
        gitVersionDescriptor,
      );

      return {
        content: JSON.stringify(items, null, 2),
        isDirectory: true,
      };
    }

    // For all other paths, fetch file content first and fall back to getItems only for folders
    try {
      const contentStream = (await gitApi.getItemContent(
        repositoryId,
        normalizedPath,
        projectId,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        gitVersionDescriptor,
        true,
      )) as HttpResponseStream | null | undefined;

      if (!contentStream) {
        throw new Error('No content returned from API');
      }

      const statusCode =
        typeof contentStream.statusCode === 'number'
          ? contentStream.statusCode
          : undefined;

      if (statusCode === undefined || (statusCode >= 200 && statusCode < 300)) {
        const content = await streamToString(contentStream);
        const contentType = getContentTypeHeader(contentStream);

        if (statusCode === 200 && isJsonContentType(contentType)) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(content);
          } catch {
            parsed = undefined;
          }

          if (isFolderGitItemMetadata(parsed, normalizedPath)) {
            try {
              const directoryResult = await tryDirectoryFallback(
                gitApi,
                repositoryId,
                projectId,
                normalizedPath,
                gitVersionDescriptor,
              );
              if (directoryResult) {
                return directoryResult;
              }
            } catch {
              // We already received an HTTP 200 file body; preserve it if getItems fails
            }
          }
        }

        return {
          content,
          isDirectory: false,
        };
      }

      const { parsedBody, upstreamMessage } =
        await readHttpErrorBody(contentStream);

      if (statusCode === 404) {
        throw createNotFoundError(
          normalizedPath,
          repositoryId,
          projectId,
          upstreamMessage,
        );
      }

      if (
        (statusCode === 400 &&
          !isInvalidVersionOrBranchMessage(upstreamMessage)) ||
        statusCode === 406
      ) {
        const originalHttpError = createHttpStatusError(
          statusCode,
          contentStream.statusMessage,
          normalizedPath,
          repositoryId,
          projectId,
          upstreamMessage,
          parsedBody,
        );

        let directoryResult: FileContentResponse | undefined;
        try {
          directoryResult = await tryDirectoryFallback(
            gitApi,
            repositoryId,
            projectId,
            normalizedPath,
            gitVersionDescriptor,
          );
        } catch {
          throw originalHttpError;
        }

        if (directoryResult) {
          return directoryResult;
        }

        throw originalHttpError;
      }

      throw createHttpStatusError(
        statusCode,
        contentStream.statusMessage,
        normalizedPath,
        repositoryId,
        projectId,
        upstreamMessage,
        parsedBody,
      );
    } catch (error) {
      if (error instanceof AzureDevOpsError) {
        throw error;
      }

      const statusCode = extractErrorStatusCode(error);
      const errorMessage = error instanceof Error ? error.message : undefined;

      if (statusCode === 404) {
        throw createNotFoundError(
          normalizedPath,
          repositoryId,
          projectId,
          errorMessage,
        );
      }

      if (isFolderError(error)) {
        const fallbackError =
          statusCode !== undefined
            ? createHttpStatusError(
                statusCode,
                undefined,
                normalizedPath,
                repositoryId,
                projectId,
                errorMessage,
              )
            : createNotFoundError(
                normalizedPath,
                repositoryId,
                projectId,
                errorMessage,
              );

        let directoryResult: FileContentResponse | undefined;
        try {
          directoryResult = await tryDirectoryFallback(
            gitApi,
            repositoryId,
            projectId,
            normalizedPath,
            gitVersionDescriptor,
          );
        } catch {
          throw fallbackError;
        }

        if (directoryResult) {
          return directoryResult;
        }

        throw fallbackError;
      }

      if (statusCode !== undefined) {
        throw createHttpStatusError(
          statusCode,
          undefined,
          normalizedPath,
          repositoryId,
          projectId,
          errorMessage,
        );
      }

      if (isNotFoundErrorOrMessage(error)) {
        throw createNotFoundError(
          normalizedPath,
          repositoryId,
          projectId,
          errorMessage,
        );
      }

      throw error;
    }
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

    const statusCode = extractErrorStatusCode(error);
    if (statusCode !== undefined) {
      throw createHttpStatusError(
        statusCode,
        undefined,
        normalizedPath,
        repositoryId,
        projectId,
        error instanceof Error ? error.message : undefined,
      );
    }

    if (isNotFoundErrorOrMessage(error)) {
      throw createNotFoundError(
        normalizedPath,
        repositoryId,
        projectId,
        error instanceof Error ? error.message : undefined,
      );
    }

    throw new AzureDevOpsError(
      `Failed to get content for path '${normalizedPath}': ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
