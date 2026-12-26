export interface ParsedGitRepoPath {
  readonly path: string;
  readonly hasTrailingSlash: boolean;
}

/**
 * Normalize a Git repository path to Azure DevOps canonical form:
 * trimmed, forward slashes only, collapsed duplicate slashes, single leading `/`,
 * and no trailing `/` unless the path is root `/`.
 */
export function normalizeGitRepoPath(path?: string): string {
  const collapsed = (path ?? '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/\/+/g, '/');
  const stripped = collapsed.replace(/[\s/]+$/, '');
  if (stripped === '') {
    return '/';
  }
  return stripped.startsWith('/') ? stripped : `/${stripped}`;
}

/**
 * Normalize a Git repository path while reporting whether a non-root raw input
 * ended with `/` or `\` (preserving explicit directory hints for `get_file_content`).
 */
export function parseGitRepoPath(path?: string): ParsedGitRepoPath {
  const trimmedSlashes = (path ?? '').trim().replaceAll('\\', '/');
  const normalized = normalizeGitRepoPath(trimmedSlashes);
  return {
    path: normalized,
    hasTrailingSlash: normalized !== '/' && trimmedSlashes.endsWith('/'),
  };
}

/**
 * Normalize a Git branch name to its bare form without a leading `refs/heads/`
 * or `heads/` prefix (case-insensitive, stripped once so nested literal names
 * such as `refs/heads/refs/heads/x` preserve existing artifact URI semantics).
 */
export function normalizeGitBranchName(branch: string): string {
  const trimmed = branch.trim();
  if (/^refs\/heads\//i.test(trimmed)) {
    return trimmed.replace(/^refs\/heads\//i, '');
  }
  if (/^heads\//i.test(trimmed)) {
    return trimmed.replace(/^heads\//i, '');
  }
  return trimmed;
}

/**
 * Normalize a Git ref to a fully-qualified `refs/...` wire form:
 * trims whitespace, strips leading `/`, collapses repeated `/`, preserves
 * existing `refs/...` namespaces (`refs/heads/`, `refs/tags/`, `refs/pull/`),
 * converts `heads/<name>` to `refs/heads/<name>`, and prepends `refs/heads/`
 * to bare branch names. Returns `''` for empty or whitespace-only inputs.
 */
export function normalizeGitFullRef(ref: string): string {
  const trimmed = ref.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const cleaned = trimmed
    .replaceAll('\\', '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+/, '');
  if (cleaned.length === 0) {
    return 'refs/heads/';
  }
  if (/^refs\/heads\//i.test(cleaned)) {
    return cleaned.replace(/^refs\/heads\//i, 'refs/heads/');
  }
  if (/^refs\//i.test(cleaned)) {
    return cleaned.replace(/^refs\//i, 'refs/');
  }
  if (/^heads\//i.test(cleaned)) {
    return `refs/heads/${cleaned.replace(/^heads\//i, '')}`;
  }
  return `refs/heads/${cleaned}`;
}

/**
 * Optional variant of `normalizeGitFullRef` that returns `undefined` for
 * `undefined`, empty, or whitespace-only inputs.
 */
export function normalizeOptionalGitFullRef(ref?: string): string | undefined {
  if (ref === undefined) {
    return undefined;
  }
  const normalized = normalizeGitFullRef(ref);
  return normalized.length > 0 ? normalized : undefined;
}

/**
 * Normalize an optional branch prefix filter to Azure DevOps' `heads/...`
 * wire format for `gitApi.getRefs`, never producing `heads/heads/` or
 * `heads/refs/heads/`.
 */
export function normalizeGitBranchPrefix(filter?: string): string {
  const trimmed = filter?.trim() ?? '';
  if (trimmed.length === 0) {
    return 'heads/';
  }
  const cleaned = trimmed
    .replaceAll('\\', '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+/, '');
  const stripped = cleaned.replace(/^(?:refs\/|heads\/)+/i, '');
  return `heads/${stripped}`;
}

/**
 * Normalize a Wiki page path to Azure DevOps canonical form:
 * trimmed, forward slashes only, collapsed duplicate slashes, single leading `/`,
 * and no trailing `/` unless the path is root `/`.
 */
export function normalizeWikiPagePath(path?: string): string {
  return normalizeGitRepoPath(path);
}

/**
 * Normalize an Azure DevOps folder path to canonical backslash-rooted form
 * (`\` for root, `\Team\Sub` for nested folders).
 */
export function normalizeAdoFolderPath(path?: string): string {
  const cleaned = (path ?? '')
    .trim()
    .replaceAll('/', '\\')
    .replace(/[\s\\]+$/, '');
  const segments = cleaned.split('\\').filter((segment) => segment.length > 0);
  return segments.length === 0 ? '\\' : `\\${segments.join('\\')}`;
}
