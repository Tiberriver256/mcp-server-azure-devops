import type { WebApi } from 'azure-devops-node-api';
import { GitVersionType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { normalizeGitBranchName } from '../../../shared/domain/ado-identifiers.ts';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsError,
} from '../../../shared/errors/index.ts';
import type {
  GetRepositoryDetailsOptions,
  RepositoryDetails,
} from '../types.ts';

/**
 * Get detailed information about a repository
 *
 * @param connection The Azure DevOps WebApi connection
 * @param options Options for getting repository details
 * @returns The repository details including optional statistics and refs
 * @throws {AzureDevOpsResourceNotFoundError} If the repository is not found
 */
export async function getRepositoryDetails(
  connection: WebApi,
  options: GetRepositoryDetailsOptions,
): Promise<RepositoryDetails> {
  try {
    const gitApi = await connection.getGitApi();

    // Get the basic repository information
    const repository = await gitApi.getRepository(
      options.repositoryId,
      options.projectId,
    );

    if (!repository) {
      throw new AzureDevOpsResourceNotFoundError(
        `Repository '${options.repositoryId}' not found in project '${options.projectId}'`,
      );
    }

    // Initialize the response object
    const response: RepositoryDetails = {
      repository,
    };

    const repositoryId = repository.id || '';

    // Dispatch optional branch statistics and refs requests concurrently
    const branchesPromise = options.includeStatistics
      ? (() => {
          let baseVersionDescriptor = undefined;
          if (options.branchName) {
            const normalizedBranch = normalizeGitBranchName(options.branchName);
            if (normalizedBranch) {
              baseVersionDescriptor = {
                version: normalizedBranch,
                versionType: GitVersionType.Branch,
              };
            }
          }
          return gitApi.getBranches(
            repositoryId,
            options.projectId,
            baseVersionDescriptor,
          );
        })()
      : Promise.resolve(undefined);

    const refsPromise = options.includeRefs
      ? gitApi.getRefs(
          repositoryId,
          options.projectId,
          options.refFilter || undefined,
        )
      : Promise.resolve(undefined);

    const [branchStats, refs] = await Promise.all([
      branchesPromise,
      refsPromise,
    ]);

    if (options.includeStatistics) {
      response.statistics = {
        branches: branchStats || [],
      };
    }

    if (options.includeRefs) {
      response.refs = {
        value: refs || [],
        count: refs ? refs.length : 0,
      };
    }

    return response;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to get repository details: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
