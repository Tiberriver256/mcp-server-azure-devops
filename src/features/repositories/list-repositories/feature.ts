import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import type { ListRepositoriesOptions, GitRepository } from '../types.ts';

/**
 * List repositories in a project
 *
 * @param connection The Azure DevOps WebApi connection
 * @param options Parameters for listing repositories
 * @returns Array of repositories
 */
export async function listRepositories(
  connection: WebApi,
  options: ListRepositoriesOptions,
): Promise<GitRepository[]> {
  try {
    const gitApi = await connection.getGitApi();
    const repositories = await gitApi.getRepositories(
      options.projectId,
      options.includeLinks,
    );
    if (!repositories) {
      throw new AzureDevOpsResourceNotFoundError(
        `Project '${options.projectId}' not found`,
      );
    }

    return repositories;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to list repositories: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
