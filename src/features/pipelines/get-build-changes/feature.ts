import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import {
  normalizeBuildChanges,
  validateBuildChangesInput,
} from '../build-changes-core.ts';
import type { GetBuildChangesResult } from '../build-changes-core.ts';

export interface GetBuildChangesOptions {
  readonly projectId: string;
  readonly buildId: number;
  readonly top?: number | undefined;
  readonly continuationToken?: string | undefined;
  readonly includeSourceChange?: boolean | undefined;
}

/**
 * List commits or source changes associated with a build (`buildApi.getBuildChanges`).
 * Compatible with Azure DevOps Services and Azure DevOps Server 2019–2022.
 */
export async function getBuildChanges(
  connection: WebApi,
  options: GetBuildChangesOptions,
): Promise<GetBuildChangesResult> {
  try {
    const validated = validateBuildChangesInput({
      buildId: options.buildId,
      top: options.top,
      continuationToken: options.continuationToken,
      includeSourceChange: options.includeSourceChange,
    });

    const buildApi = await connection.getBuildApi();
    const rawChanges = await buildApi.getBuildChanges(
      options.projectId,
      validated.buildId,
      validated.continuationToken,
      validated.top,
      validated.includeSourceChange,
    );
    if (!rawChanges) {
      throw new AzureDevOpsResourceNotFoundError(
        `Build ${validated.buildId} not found in project '${options.projectId}'`,
      );
    }

    const continuationToken =
      rawChanges && 'continuationToken' in rawChanges
        ? (rawChanges as { continuationToken?: string }).continuationToken
        : undefined;

    return normalizeBuildChanges(rawChanges, {
      projectId: options.projectId,
      buildId: validated.buildId,
      continuationToken,
    });
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to get build changes for build ${options.buildId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
