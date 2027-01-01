import type { WebApi } from 'azure-devops-node-api';
import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type { GitItem } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  GitVersionType,
  VersionControlRecursionType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { logError } from '../../../shared/logging.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolExecutionOptions } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import { compileGlobMatcher } from '../../../shared/utils/glob.ts';
import type {
  GetAllRepositoriesTreeOptions,
  AllRepositoriesTreeResponse,
  RepositoryTreeResponse,
  RepositoryTreeItem,
  GitRepository,
} from '../types.ts';
import {
  buildFullRepositoryTree,
  formatRepositoryTree,
  processTreeLevel,
} from './tree-builder.ts';

export { formatRepositoryTree };

export const REPO_FANOUT_CONCURRENCY = 5;
export const MAX_CONCURRENT_GIT_REQUESTS = 8;
const FOLDER_TRAVERSAL_CONCURRENCY = 6;

type GitRequestRunner = <T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

/**
 * Create a per-invocation async concurrency limiter that caps concurrent Git API
 * requests across outer repository fan-out and inner recursive folder expansion.
 */
function createConcurrencyLimiter(maxConcurrent: number): GitRequestRunner {
  const limit = Math.max(
    1,
    Number.isFinite(maxConcurrent) ? Math.floor(maxConcurrent) : 1,
  );
  let active = 0;
  const queue: Array<() => void> = [];

  const release = (): void => {
    const next = queue.shift();
    if (next) {
      next();
    } else {
      active -= 1;
    }
  };

  const waitForSlot = (signal?: AbortSignal): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = queue.indexOf(onGrant);
        if (index !== -1) {
          queue.splice(index, 1);
        }
        try {
          throwIfAborted(signal);
        } catch (error) {
          reject(error);
        }
      };

      const onGrant = (): void => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(onGrant);
    });

  return async <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    throwIfAborted(signal);
    if (active < limit) {
      active += 1;
    } else {
      await waitForSlot(signal);
    }

    try {
      throwIfAborted(signal);
      const result = await fn();
      throwIfAborted(signal);
      return result;
    } finally {
      release();
    }
  };
}

/**
 * Get tree view of files/directories across multiple repositories.
 */
export async function getAllRepositoriesTree(
  connection: WebApi,
  options: GetAllRepositoriesTreeOptions,
  execution?: ToolExecutionOptions,
): Promise<AllRepositoriesTreeResponse> {
  try {
    throwIfAborted(execution?.signal);
    const gitApi = await connection.getGitApi();
    const rawRepositories = await gitApi.getRepositories(options.projectId);
    if (!rawRepositories) {
      throw new AzureDevOpsResourceNotFoundError(
        `Project '${options.projectId}' not found`,
      );
    }
    let repositories: GitRepository[] = rawRepositories;

    throwIfAborted(execution?.signal);

    if (options.repositoryPattern) {
      const repoMatcher = compileGlobMatcher(options.repositoryPattern);
      repositories = repositories.filter((repo) =>
        repoMatcher(repo.name || ''),
      );
    }

    const fileMatcher = options.pattern
      ? compileGlobMatcher(options.pattern)
      : undefined;

    const runGitRequest = createConcurrencyLimiter(MAX_CONCURRENT_GIT_REQUESTS);
    const totalRepositories = repositories.length;
    let completedCount = 0;

    const reportRepoProgress = async (repoName: string): Promise<void> => {
      throwIfAborted(execution?.signal);
      completedCount += 1;
      const currentCount = completedCount;
      await execution?.reportProgress?.(
        currentCount,
        totalRepositories,
        `Processed repository ${currentCount} of ${totalRepositories}: ${repoName}`,
      );
    };

    const results = await mapWithConcurrency(
      repositories,
      REPO_FANOUT_CONCURRENCY,
      async (repo): Promise<RepositoryTreeResponse> => {
        throwIfAborted(execution?.signal);
        const repoName = repo.name || 'Unknown';
        let repoResult: RepositoryTreeResponse;

        try {
          const defaultBranch = repo.defaultBranch;
          if (!defaultBranch) {
            repoResult = {
              name: repoName,
              tree: [],
              stats: { directories: 0, files: 0 },
              error: 'No default branch found',
            };
          } else {
            const branchRef = defaultBranch.replace('refs/heads/', '');
            const depth = options.depth ?? 0;

            if (depth === 0) {
              const allItems = await runGitRequest(
                () =>
                  gitApi.getItems(
                    repo.id || '',
                    options.projectId,
                    '/',
                    VersionControlRecursionType.Full,
                    true,
                    false,
                    false,
                    false,
                    {
                      version: branchRef,
                      versionType: GitVersionType.Branch,
                    },
                  ),
                execution?.signal,
              );

              const built = buildFullRepositoryTree(
                allItems ?? [],
                fileMatcher,
              );
              repoResult = {
                name: repoName,
                tree: built.items,
                stats: built.stats,
              };
            } else {
              const rootItems = await runGitRequest(
                () =>
                  gitApi.getItems(
                    repo.id || '',
                    options.projectId,
                    '/',
                    VersionControlRecursionType.OneLevel,
                    true,
                    false,
                    false,
                    false,
                    {
                      version: branchRef,
                      versionType: GitVersionType.Branch,
                    },
                  ),
                execution?.signal,
              );

              const treeItems: RepositoryTreeItem[] = [];
              const stats = { directories: 0, files: 0 };

              await processItems(
                gitApi,
                repo.id || '',
                options.projectId,
                rootItems ?? [],
                branchRef,
                treeItems,
                stats,
                1,
                depth,
                runGitRequest,
                fileMatcher,
                '/',
                execution?.signal,
              );

              repoResult = {
                name: repoName,
                tree: treeItems,
                stats,
              };
            }
          }
        } catch (repoError) {
          if (execution?.signal?.aborted) {
            throwIfAborted(execution.signal);
          }
          repoResult = {
            name: repoName,
            tree: [],
            stats: { directories: 0, files: 0 },
            error: `Error processing repository: ${repoError instanceof Error ? repoError.message : String(repoError)}`,
          };
        }

        await reportRepoProgress(repoName);
        return repoResult;
      },
    );

    return { repositories: results };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to get repository tree: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Process items recursively up to maxDepth using bounded concurrency for sibling folders.
 */
async function processItems(
  gitApi: IGitApi,
  repoId: string,
  projectId: string,
  items: GitItem[],
  branchRef: string,
  result: RepositoryTreeItem[],
  stats: { directories: number; files: number },
  currentDepth: number,
  maxDepth: number,
  runGitRequest: GitRequestRunner,
  fileMatcher?: (name: string) => boolean,
  excludedPath?: string,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  const level = processTreeLevel(
    items,
    currentDepth,
    maxDepth,
    fileMatcher,
    excludedPath,
  );

  for (const item of level.items) {
    result.push(item);
  }
  stats.directories += level.stats.directories;
  stats.files += level.stats.files;

  if (level.folderPathsToExpand.length === 0) {
    return;
  }

  const foldersToExpand = level.folderPathsToExpand.map((path) => ({
    path,
    children: [] as RepositoryTreeItem[],
  }));

  await mapWithConcurrency(
    foldersToExpand,
    FOLDER_TRAVERSAL_CONCURRENCY,
    async (folder) => {
      throwIfAborted(signal);
      try {
        const childItems = await runGitRequest(
          () =>
            gitApi.getItems(
              repoId,
              projectId,
              folder.path,
              VersionControlRecursionType.OneLevel,
              true,
              false,
              false,
              false,
              {
                version: branchRef,
                versionType: GitVersionType.Branch,
              },
            ),
          signal,
        );

        await processItems(
          gitApi,
          repoId,
          projectId,
          childItems ?? [],
          branchRef,
          folder.children,
          stats,
          currentDepth + 1,
          maxDepth,
          runGitRequest,
          fileMatcher,
          folder.path,
          signal,
        );
      } catch (error) {
        if (signal?.aborted) {
          throwIfAborted(signal);
        }
        logError(
          `Error processing folder ${folder.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  );

  for (const folder of foldersToExpand) {
    for (const child of folder.children) {
      result.push(child);
    }
  }
}
