import type { GitItem } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type { RepositoryTreeItem } from '../types.ts';

const GIT_OBJECT_TYPE_BAD = 0;

function isBadGitObjectType(rawType: unknown): boolean {
  if (typeof rawType === 'number') {
    return rawType === GIT_OBJECT_TYPE_BAD;
  }
  if (typeof rawType === 'string') {
    return rawType.trim().toLowerCase() === 'bad';
  }
  return false;
}

export interface TreeStats {
  directories: number;
  files: number;
}

export interface TreeNode {
  name: string;
  path: string;
  isFolder: boolean;
  children: TreeNode[];
}

export interface TreeLevelResult {
  items: RepositoryTreeItem[];
  stats: TreeStats;
  folderPathsToExpand: string[];
}

export function compareGitItems(a: GitItem, b: GitItem): number {
  if (Boolean(a.isFolder) === Boolean(b.isFolder)) {
    return (a.path || '').localeCompare(b.path || '');
  }
  return a.isFolder ? -1 : 1;
}

/**
 * Build tree items and directory/file stats from a full-recursion `GitItem[]` list
 * without mutating caller inputs.
 */
export function buildFullRepositoryTree(
  items: readonly GitItem[],
  fileMatcher?: (name: string) => boolean,
): { items: RepositoryTreeItem[]; stats: TreeStats } {
  const filtered = items.filter(
    (item) => item.path !== '/' && !isBadGitObjectType(item.gitObjectType),
  );
  const sortedItems = [...filtered].sort(compareGitItems);

  const result: RepositoryTreeItem[] = [];
  const stats: TreeStats = { directories: 0, files: 0 };

  for (const item of sortedItems) {
    const itemPath = item.path || '';
    if (itemPath === '/' || itemPath === '') {
      continue;
    }

    const lastSlash = itemPath.lastIndexOf('/');
    const name = lastSlash === -1 ? itemPath : itemPath.slice(lastSlash + 1);
    const isFolder = Boolean(item.isFolder);

    if (!isFolder && fileMatcher && !fileMatcher(name)) {
      continue;
    }

    let level = 1;
    const startIdx = itemPath.startsWith('/') ? 1 : 0;
    for (let i = startIdx; i < itemPath.length; i++) {
      if (itemPath.charCodeAt(i) === 47) {
        level += 1;
      }
    }

    result.push({
      name,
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

  return { items: result, stats };
}

/**
 * Process a single level of `GitItem[]` entries at `currentDepth` without mutating
 * caller inputs, returning the normalized tree items, stats, and folder paths to expand.
 */
export function processTreeLevel(
  items: readonly GitItem[],
  currentDepth: number,
  maxDepth: number,
  fileMatcher?: (name: string) => boolean,
  excludedPath?: string,
): TreeLevelResult {
  const filtered = items.filter(
    (item) =>
      (excludedPath === undefined || item.path !== excludedPath) &&
      !isBadGitObjectType(item.gitObjectType),
  );
  const sortedItems = [...filtered].sort(compareGitItems);

  const result: RepositoryTreeItem[] = [];
  const stats: TreeStats = { directories: 0, files: 0 };
  const folderPathsToExpand: string[] = [];

  for (const item of sortedItems) {
    const itemPath = item.path || '';
    const lastSlash = itemPath.lastIndexOf('/');
    const name = lastSlash === -1 ? itemPath : itemPath.slice(lastSlash + 1);
    const isFolder = Boolean(item.isFolder);

    if (!isFolder && fileMatcher && !fileMatcher(name)) {
      continue;
    }

    result.push({
      name,
      path: itemPath,
      isFolder,
      level: currentDepth,
    });

    if (isFolder) {
      stats.directories += 1;
      if (currentDepth < maxDepth) {
        folderPathsToExpand.push(itemPath);
      }
    } else {
      stats.files += 1;
    }
  }

  return { items: result, stats, folderPathsToExpand };
}

export function createTreeStructure(
  items: readonly RepositoryTreeItem[],
): TreeNode {
  const root: TreeNode = {
    name: '',
    path: '',
    isFolder: true,
    children: [],
  };

  const nodeMap = new Map<string, TreeNode>([['', root]]);

  for (const item of items) {
    nodeMap.set(item.path, {
      name: item.name,
      path: item.path,
      isFolder: item.isFolder,
      children: [],
    });
  }

  for (const item of items) {
    if (item.path === '/') {
      continue;
    }

    const node = nodeMap.get(item.path);
    if (!node) {
      continue;
    }

    const lastSlashIndex = item.path.lastIndexOf('/');
    const parentPath =
      lastSlashIndex <= 0 ? '' : item.path.substring(0, lastSlashIndex);
    const parent = nodeMap.get(parentPath) ?? root;
    parent.children.push(node);
  }

  return root;
}

export function appendFormattedTree(
  node: TreeNode,
  indent: string,
  lines: string[],
): void {
  if (node.children.length === 0) {
    return;
  }

  const children = [...node.children].sort((a, b) => {
    if (a.isFolder !== b.isFolder) {
      return a.isFolder ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child === undefined) {
      continue;
    }
    const isLast = i === children.length - 1;
    const connector = isLast ? '`-- ' : '|-- ';
    const childIndent = isLast ? '    ' : '|   ';
    const suffix = child.isFolder ? '/' : '';

    lines.push(`${indent}${connector}${child.name}${suffix}`);

    if (child.children.length > 0) {
      appendFormattedTree(child, indent + childIndent, lines);
    }
  }
}

/**
 * Convert tree items to a formatted ASCII string representation.
 */
export function formatRepositoryTree(
  repoName: string,
  items: readonly RepositoryTreeItem[],
  stats: TreeStats,
  error?: string,
): string {
  const lines: string[] = [`${repoName}/`];

  if (error) {
    lines.push(`  (${error})`);
  } else if (items.length === 0) {
    lines.push('  (Repository is empty or default branch not found)');
  } else {
    const tree = createTreeStructure(items);
    appendFormattedTree(tree, '  ', lines);
  }

  lines.push(`${stats.directories} directories, ${stats.files} files`);
  return `${lines.join('\n')}\n`;
}
