import type { GitItem } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type { RepositoryTreeItem, RepositoryTreeResponse } from '../types.ts';

const GIT_OBJECT_TYPE_BAD = 0;

export interface BuildRepositoryTreeParams {
  repositoryName: string;
  rootPath: string;
  items: readonly GitItem[] | null | undefined;
  depth?: number;
}

/**
 * Normalize a repository scope path to Azure DevOps canonical form:
 * single leading `/`, forward slashes only, no repeated slashes, and no
 * trailing slash unless the path is root `/`.
 */
export function normalizeScopePath(path?: string): string {
  const collapsed = (path ?? '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/\/+/g, '/');
  const stripped = collapsed.replace(/\/+$/, '');
  if (stripped === '') {
    return '/';
  }
  return stripped.startsWith('/') ? stripped : `/${stripped}`;
}

/**
 * Strip a leading `refs/heads/` prefix from a Git branch ref name.
 */
export function stripBranchRefPrefix(refName: string): string {
  return refName.replace(/^refs\/heads\//, '');
}

/**
 * Build a repository tree response from Azure DevOps `GitItem` records
 * scoped to `rootPath` and filtered to `depth` (0 or undefined = unlimited).
 */
export function buildRepositoryTree(
  params: BuildRepositoryTreeParams,
): RepositoryTreeResponse {
  const normalizedRoot = normalizeScopePath(params.rootPath);
  const requiredPrefix = normalizedRoot === '/' ? '/' : `${normalizedRoot}/`;
  const maxDepth =
    params.depth !== undefined && params.depth > 0 ? params.depth : 0;

  const tree: RepositoryTreeItem[] = [];
  const stats = { directories: 0, files: 0 };

  for (const item of params.items ?? []) {
    const itemPath = item.path;
    if (
      !itemPath ||
      (item.gitObjectType as number | undefined) === GIT_OBJECT_TYPE_BAD ||
      itemPath === normalizedRoot ||
      !itemPath.startsWith(requiredPrefix)
    ) {
      continue;
    }

    const relative = itemPath.slice(requiredPrefix.length);
    if (relative.length === 0) {
      continue;
    }

    const segments = relative.split('/');
    const level = segments.length;
    if (maxDepth > 0 && level > maxDepth) {
      continue;
    }

    const isFolder = Boolean(item.isFolder);
    tree.push({
      name: segments[segments.length - 1],
      path: itemPath,
      isFolder,
      level,
    });

    if (isFolder) {
      stats.directories += 1;
    } else {
      stats.files += 1;
    }
  }

  return {
    name: params.repositoryName,
    tree,
    stats,
  };
}
