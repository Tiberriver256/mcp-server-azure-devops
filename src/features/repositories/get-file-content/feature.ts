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
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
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

type HttpResponseStream = NodeJS.ReadableStream & {
  statusCode?: number;
  statusMessage?: string;
  headers?: Record<string, string | string[] | undefined>;
  destroy?: () => void;
  resume?: () => void;
};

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

function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

function isFolderGitItem(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const item = value as {
    isFolder?: unknown;
    gitObjectType?: unknown;
  };
  return (
    item.isFolder === true ||
    item.gitObjectType === GitObjectType.Tree ||
    (typeof item.gitObjectType === 'string' &&
      item.gitObjectType.toLowerCase() === 'tree')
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
  if (statusCode === 400 || statusCode === 406) {
    return true;
  }
  if (error instanceof Error) {
    const lower = error.message.toLowerCase();
    return (
      /\b(folder|directory|not a file|not a blob|is a tree)\b/.test(lower) ||
      lower.includes('cannot be downloaded')
    );
  }
  return false;
}

function createNotFoundError(
  normalizedPath: string,
  repositoryId: string,
  projectId: string,
): AzureDevOpsResourceNotFoundError {
  return new AzureDevOpsResourceNotFoundError(
    `Path '${normalizedPath}' not found in repository '${repositoryId}' of project '${projectId}'`,
  );
}

function createHttpStatusError(
  statusCode: number,
  statusMessage: string | undefined,
  normalizedPath: string,
  repositoryId: string,
  projectId: string,
): AzureDevOpsError {
  const statusSuffix = statusMessage ? ` ${statusMessage}` : '';
  if (statusCode === 404) {
    return createNotFoundError(normalizedPath, repositoryId, projectId);
  }
  if (statusCode === 401) {
    return new AzureDevOpsAuthenticationError(
      `Authentication failed (HTTP 401${statusSuffix}) while fetching path '${normalizedPath}' in repository '${repositoryId}' of project '${projectId}'`,
    );
  }
  if (statusCode === 403) {
    return new AzureDevOpsPermissionError(
      `Permission denied (HTTP 403${statusSuffix}) while fetching path '${normalizedPath}' in repository '${repositoryId}' of project '${projectId}'`,
    );
  }
  return new AzureDevOpsError(
    `Failed to get content for path '${normalizedPath}' in repository '${repositoryId}' of project '${projectId}': HTTP ${statusCode}${statusSuffix}`,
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

async function fetchDirectoryFallback(
  gitApi: IGitApi,
  repositoryId: string,
  projectId: string,
  normalizedPath: string,
  gitVersionDescriptor: GitVersionDescriptor | undefined,
): Promise<FileContentResponse> {
  const items = await fetchDirectoryItems(
    gitApi,
    repositoryId,
    projectId,
    normalizedPath,
    gitVersionDescriptor,
  );

  if (
    Array.isArray(items) &&
    (items.length > 1 || items.some(isFolderGitItem))
  ) {
    return {
      content: JSON.stringify(items, null, 2),
      isDirectory: true,
    };
  }

  throw createNotFoundError(normalizedPath, repositoryId, projectId);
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

          if (isFolderGitItem(parsed)) {
            return await fetchDirectoryFallback(
              gitApi,
              repositoryId,
              projectId,
              normalizedPath,
              gitVersionDescriptor,
            );
          }
        }

        return {
          content,
          isDirectory: false,
        };
      }

      discardStream(contentStream);

      if (statusCode === 404) {
        throw createNotFoundError(normalizedPath, repositoryId, projectId);
      }

      if (statusCode === 400 || statusCode === 406) {
        return await fetchDirectoryFallback(
          gitApi,
          repositoryId,
          projectId,
          normalizedPath,
          gitVersionDescriptor,
        );
      }

      throw createHttpStatusError(
        statusCode,
        contentStream.statusMessage,
        normalizedPath,
        repositoryId,
        projectId,
      );
    } catch (error) {
      if (error instanceof AzureDevOpsError) {
        throw error;
      }

      if (isNotFoundErrorOrMessage(error)) {
        throw createNotFoundError(normalizedPath, repositoryId, projectId);
      }

      if (isFolderError(error)) {
        return await fetchDirectoryFallback(
          gitApi,
          repositoryId,
          projectId,
          normalizedPath,
          gitVersionDescriptor,
        );
      }

      const statusCode = extractErrorStatusCode(error);
      if (statusCode !== undefined) {
        throw createHttpStatusError(
          statusCode,
          error instanceof Error ? error.message : undefined,
          normalizedPath,
          repositoryId,
          projectId,
        );
      }

      throw error;
    }
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

    if (isNotFoundErrorOrMessage(error)) {
      throw createNotFoundError(normalizedPath, repositoryId, projectId);
    }

    throw new AzureDevOpsError(
      `Failed to get content for path '${normalizedPath}': ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
