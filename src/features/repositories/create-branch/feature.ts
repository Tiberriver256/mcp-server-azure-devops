import type { WebApi } from 'azure-devops-node-api';
import type { GitRefUpdate } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { normalizeGitBranchName } from '../../../shared/domain/ado-identifiers.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import type { CreateBranchOptions } from '../types.ts';

/**
 * Create a new branch from an existing one
 */
export async function createBranch(
  connection: WebApi,
  options: CreateBranchOptions,
): Promise<void> {
  try {
    const gitApi = await connection.getGitApi();
    const sourceBranch = normalizeGitBranchName(options.sourceBranch);
    const newBranch = normalizeGitBranchName(options.newBranch);
    const source = await gitApi.getBranch(
      options.repositoryId,
      sourceBranch,
      options.projectId,
    );
    const commitId = source?.commit?.commitId;
    if (!commitId) {
      throw new AzureDevOpsError(`Source branch '${sourceBranch}' not found`);
    }

    const refUpdate: GitRefUpdate = {
      name: `refs/heads/${newBranch}`,
      oldObjectId: '0000000000000000000000000000000000000000',
      newObjectId: commitId,
    };

    const result = await gitApi.updateRefs(
      [refUpdate],
      options.repositoryId,
      options.projectId,
    );
    if (
      !Array.isArray(result) ||
      result.length === 0 ||
      !result.every((r) => r.success)
    ) {
      throw new AzureDevOpsError('Failed to create new branch');
    }
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to create branch: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
