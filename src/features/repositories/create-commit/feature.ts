import type { WebApi } from 'azure-devops-node-api';
import type {
  GitRefUpdate,
  GitChange,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  GitVersionType,
  VersionControlChangeType,
  ItemContentType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { normalizeGitBranchName } from '../../../shared/domain/ado-identifiers.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { streamToString } from '../../../shared/utils/stream.ts';
import type { CreateCommitOptions } from '../types.ts';
import {
  applyLiteralSearchReplace,
  applyStagedChange,
  finalizeStagedChanges,
  getRequiredHeadFetch,
  normalizeGitDiffPath,
  normalizeRepoPathKey,
  parseCommitChange,
  validateAndParseSinglePatch,
} from './commit-staging.ts';
import type {
  HeadFileSnapshot,
  ParsedSingleFilePatch,
  StagedFileState,
} from './commit-staging.ts';

export {
  applyLiteralSearchReplace,
  normalizeGitDiffPath,
  normalizeRepoPathKey,
  validateAndParseSinglePatch,
};
export type { ParsedSingleFilePatch };

/**
 * Create a commit with multiple file changes.
 */
export async function createCommit(
  connection: WebApi,
  options: CreateCommitOptions,
): Promise<void> {
  try {
    const gitApi = await connection.getGitApi();
    const branchName = normalizeGitBranchName(options.branchName);
    const branch = await gitApi.getBranch(
      options.repositoryId,
      branchName,
      options.projectId,
    );
    const baseCommit = branch?.commit?.commitId;
    if (!baseCommit) {
      throw new AzureDevOpsError(`Branch '${branchName}' not found`);
    }

    const readHeadFile = async (
      pathToFetch: string,
      allowMissing: boolean,
    ): Promise<HeadFileSnapshot> => {
      try {
        const stream = await gitApi.getItemContent(
          options.repositoryId,
          pathToFetch,
          options.projectId,
          undefined,
          undefined,
          undefined,
          undefined,
          false,
          { version: branchName, versionType: GitVersionType.Branch },
          true,
        );
        return {
          content: stream ? await streamToString(stream) : '',
          exists: true,
        };
      } catch (err) {
        if (allowMissing) {
          return { content: '', exists: false };
        }
        throw err;
      }
    };

    let stagedFiles: ReadonlyMap<string, StagedFileState> = new Map();

    for (const file of options.changes) {
      const parsedChange = parseCommitChange(file);
      const fetchReq = getRequiredHeadFetch(stagedFiles, parsedChange);
      const headFile = fetchReq
        ? await readHeadFile(fetchReq.path, fetchReq.allowMissing)
        : undefined;
      stagedFiles = applyStagedChange(stagedFiles, parsedChange, headFile);
    }

    const plannedChanges = finalizeStagedChanges(stagedFiles);
    const changes: GitChange[] = plannedChanges.map((entry) =>
      entry.kind === 'delete'
        ? {
            changeType: VersionControlChangeType.Delete,
            item: { path: entry.path },
          }
        : {
            changeType:
              entry.kind === 'edit'
                ? VersionControlChangeType.Edit
                : VersionControlChangeType.Add,
            item: { path: entry.path },
            newContent: {
              content: entry.content,
              contentType: ItemContentType.RawText,
            },
          },
    );

    const commit = {
      comment: options.commitMessage,
      changes,
    };

    const refUpdate: GitRefUpdate = {
      name: `refs/heads/${branchName}`,
      oldObjectId: baseCommit,
    };

    await gitApi.createPush(
      { commits: [commit], refUpdates: [refUpdate] },
      options.repositoryId,
      options.projectId,
    );
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to create commit: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
