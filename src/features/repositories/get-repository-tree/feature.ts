import type { WebApi } from 'azure-devops-node-api';
import {
  GitVersionType,
  VersionControlRecursionType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import type {
  GetRepositoryTreeOptions,
  RepositoryTreeResponse,
} from '../types.ts';
import {
  buildRepositoryTree,
  normalizeScopePath,
  stripBranchRefPrefix,
} from './tree-builder.ts';

/**
 * Get tree view of files/directories in a repository starting at an optional path
 */
export async function getRepositoryTree(
  connection: WebApi,
  options: GetRepositoryTreeOptions,
): Promise<RepositoryTreeResponse> {
  try {
    const gitApi = await connection.getGitApi();

    const repository = await gitApi.getRepository(
      options.repositoryId,
      options.projectId,
    );
    if (!repository || !repository.id) {
      throw new AzureDevOpsResourceNotFoundError(
        `Repository '${options.repositoryId}' not found in project '${options.projectId}'`,
      );
    }

    const defaultBranch = repository.defaultBranch;
    if (!defaultBranch) {
      throw new AzureDevOpsError('Default branch not found');
    }
    const branchRef = stripBranchRefPrefix(defaultBranch);

    const rootPath = normalizeScopePath(options.path);
    const recursionLevel =
      options.depth === 1
        ? VersionControlRecursionType.OneLevel
        : VersionControlRecursionType.Full;
    const items = await gitApi.getItems(
      repository.id,
      options.projectId,
      rootPath,
      recursionLevel,
      true,
      false,
      false,
      false,
      {
        version: branchRef,
        versionType: GitVersionType.Branch,
      },
    );
    if (!items) {
      throw new AzureDevOpsResourceNotFoundError(
        `Path '${rootPath}' or branch '${branchRef}' not found in repository '${options.repositoryId}'`,
      );
    }

    return buildRepositoryTree({
      repositoryName: repository.name || options.repositoryId,
      rootPath,
      items,
      depth: options.depth,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to get repository tree: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
