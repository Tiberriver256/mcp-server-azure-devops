import type { WebApi } from 'azure-devops-node-api';
import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type { GitItem } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  GitVersionType,
  VersionControlRecursionType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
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

const FOLDER_TRAVERSAL_CONCURRENCY = 6;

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
    let repositories: GitRepository[] =
      (await gitApi.getRepositories(options.projectId)) ?? [];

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

    const results: RepositoryTreeResponse[] = [];

    for (let i = 0; i < repositories.length; i += 1) {
      throwIfAborted(execution?.signal);
      const repo = repositories[i];
      try {
        const defaultBranch = repo.defaultBranch;
        if (!defaultBranch) {
          results.push({
            name: repo.name || 'Unknown',
            tree: [],
            stats: { directories: 0, files: 0 },
            error: 'No default branch found',
          });
          await execution?.reportProgress?.(
            i + 1,
            repositories.length,
            `Processed repository ${i + 1} of ${repositories.length}: ${repo.name || 'Unknown'}`,
          );
          continue;
        }

        const branchRef = defaultBranch.replace('refs/heads/', '');
        const depth = options.depth ?? 0;

        if (depth === 0) {
          const allItems = await gitApi.getItems(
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
          );

          const built = buildFullRepositoryTree(allItems ?? [], fileMatcher);
          results.push({
            name: repo.name || 'Unknown',
            tree: built.items,
            stats: built.stats,
          });
        } else {
          const rootItems = await gitApi.getItems(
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
            fileMatcher,
            '/',
            execution?.signal,
          );

          results.push({
            name: repo.name || 'Unknown',
            tree: treeItems,
            stats,
          });
        }
      } catch (repoError) {
        if (execution?.signal?.aborted) {
          throwIfAborted(execution.signal);
        }
        results.push({
          name: repo.name || 'Unknown',
          tree: [],
          stats: { directories: 0, files: 0 },
          error: `Error processing repository: ${repoError instanceof Error ? repoError.message : String(repoError)}`,
        });
      }
      await execution?.reportProgress?.(
        i + 1,
        repositories.length,
        `Processed repository ${i + 1} of ${repositories.length}: ${repo.name || 'Unknown'}`,
      );
    }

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
        const childItems = await gitApi.getItems(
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
