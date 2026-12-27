import type { WebApi } from 'azure-devops-node-api';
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
  AzureDevOpsValidationError,
  extractErrorStatusCode,
} from '../../../shared/errors/index.ts';
import { readHttpStreamToString } from '../../../shared/utils/stream.ts';

/**
 * Response format for file content
 */
export interface FileContentResponse {
  content: string;
  isDirectory: boolean;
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

    // First, try to get items using the path to determine if it's a directory
    let isDirectory = false;
    let items: GitItem[] = [];

    try {
      items = await gitApi.getItems(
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

      // A path is a directory if it is the repository root, multiple items are
      // returned, the raw path ended with / or \, or the single returned item
      // is explicitly marked as a folder/tree.
      const firstItem = items[0];
      const rawObjectType: unknown = firstItem?.gitObjectType;
      isDirectory =
        normalizedPath === '/' ||
        items.length > 1 ||
        parsedPath.hasTrailingSlash ||
        firstItem?.isFolder === true ||
        rawObjectType === GitObjectType.Tree ||
        (typeof rawObjectType === 'string' &&
          rawObjectType.toLowerCase() === 'tree');
    } catch (err) {
      const status = extractErrorStatusCode(err);
      if (
        status !== undefined &&
        (status === 400 || status === 401 || status === 403 || status >= 500)
      ) {
        throw err;
      }
      // If getItems fails with 404 or an untyped error, try to get file content directly
      isDirectory = false;
    }

    if (isDirectory) {
      // For directories, return a formatted list of the items
      return {
        content: JSON.stringify(items, null, 2),
        isDirectory: true,
      };
    } else {
      // For files, get the actual content
      try {
        // Get file content using the Git API
        const contentStream = await gitApi.getItemContent(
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
        );

        // Convert the stream to a string
        if (contentStream) {
          const content = await readHttpStreamToString(contentStream);
          return {
            content,
            isDirectory: false,
          };
        }

        throw new Error('No content returned from API');
      } catch (error) {
        // If it's a 404 or untyped not-found error, throw a ResourceNotFoundError
        const status = extractErrorStatusCode(error);
        if (
          status === 404 ||
          (status === undefined &&
            error instanceof Error &&
            (error.message.includes('not found') ||
              error.message.includes('does not exist')))
        ) {
          throw new AzureDevOpsResourceNotFoundError(
            `Path '${normalizedPath}' not found in repository '${repositoryId}' of project '${projectId}'`,
          );
        }
        throw error;
      }
    }
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }

    const message = error instanceof Error ? error.message : String(error);
    const status = extractErrorStatusCode(error);
    if (status === 400) {
      throw new AzureDevOpsValidationError(
        `Invalid request for path '${normalizedPath}' in repository '${repositoryId}': ${message}`,
      );
    }
    if (status === 401) {
      throw new AzureDevOpsAuthenticationError(
        `Authentication failed while getting content for path '${normalizedPath}': ${message}`,
      );
    }
    if (status === 403) {
      throw new AzureDevOpsPermissionError(
        `Permission denied while getting content for path '${normalizedPath}': ${message}`,
      );
    }
    if (status === 404) {
      throw new AzureDevOpsResourceNotFoundError(
        `Path '${normalizedPath}' not found in repository '${repositoryId}' of project '${projectId}'`,
      );
    }
    if (status !== undefined) {
      throw new AzureDevOpsError(
        `Failed to get content for path '${normalizedPath}': ${message}`,
      );
    }

    // Preserve legacy ResourceNotFoundError mapping for untyped errors without an HTTP status
    throw new AzureDevOpsResourceNotFoundError(
      `Failed to get content for path '${normalizedPath}': ${message}`,
    );
  }
}
