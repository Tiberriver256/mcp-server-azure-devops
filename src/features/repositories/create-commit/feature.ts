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
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  extractErrorStatusCode,
  isNotFoundError,
} from '../../../shared/errors/index.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import { readHttpStreamToString } from '../../../shared/utils/stream.ts';
import type { CreateCommitOptions } from '../types.ts';
import {
  applyLiteralSearchReplace,
  applyStagedChange,
  finalizeStagedChanges,
  normalizeGitDiffPath,
  normalizeRepoPathKey,
  planCommitHeadFetches,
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

export const HEAD_FETCH_CONCURRENCY = 6;

function isDestroyableStream(value: unknown): value is { destroy: () => void } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'destroy' in value &&
    typeof value.destroy === 'function'
  );
}

function discardReadableStream(stream: NodeJS.ReadableStream): void {
  if (isDestroyableStream(stream)) {
    stream.destroy();
    return;
  }
  if (typeof stream.resume === 'function') {
    stream.resume();
  }
}

function isMissingHeadItemError(err: unknown): boolean {
  if (err instanceof AzureDevOpsResourceNotFoundError) {
    return true;
  }
  if (isNotFoundError(err)) {
    return true;
  }
  const status = extractErrorStatusCode(err);
  if (status !== undefined) {
    return status === 404;
  }
  if (err instanceof Error && !(err instanceof AzureDevOpsError)) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('tf401174') ||
      msg.includes('not found') ||
      msg.includes('does not exist')
    );
  }
  return false;
}

/**
 * Create a commit with multiple file changes.
 */
export async function createCommit(
  connection: WebApi,
  options: CreateCommitOptions,
  execution?: ToolExecutionOptions,
): Promise<void> {
  try {
    throwIfAborted(execution?.signal);
    const { parsedChanges, requiredHeadFetches } = planCommitHeadFetches(
      options.changes,
    );

    const gitApi = await connection.getGitApi();
    throwIfAborted(execution?.signal);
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
      throwIfAborted(execution?.signal);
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
        if (execution?.signal?.aborted) {
          if (stream) {
            discardReadableStream(stream);
          }
          throwIfAborted(execution.signal);
        }
        return {
          content: stream ? await readHttpStreamToString(stream) : '',
          exists: true,
        };
      } catch (err) {
        if (execution?.signal?.aborted) {
          throwIfAborted(execution.signal);
        }
        if (allowMissing && isMissingHeadItemError(err)) {
          return { content: '', exists: false };
        }
        throw err;
      }
    };

    const fetchedSnapshots = await mapWithConcurrency(
      requiredHeadFetches,
      HEAD_FETCH_CONCURRENCY,
      async (fetchReq) =>
        [
          fetchReq.key,
          await readHeadFile(fetchReq.path, fetchReq.allowMissing),
        ] as const,
    );
    throwIfAborted(execution?.signal);
    const headFiles = new Map<string, HeadFileSnapshot>(fetchedSnapshots);

    let stagedFiles: ReadonlyMap<string, StagedFileState> = new Map();

    for (const parsedChange of parsedChanges) {
      const headFile = stagedFiles.has(parsedChange.key)
        ? undefined
        : headFiles.get(parsedChange.key);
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
