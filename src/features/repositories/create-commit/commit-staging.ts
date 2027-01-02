import type { StructuredPatch } from 'diff';
import { applyPatch, parsePatch } from 'diff';
import { AzureDevOpsError } from '../../../shared/errors/azure-devops-errors.ts';
import type { FileChange } from '../types.ts';

export type ParsedSingleFilePatch = {
  readonly patch: StructuredPatch;
  readonly oldPath: string | undefined;
  readonly newPath: string | undefined;
  readonly targetPath: string;
  readonly kind: 'add' | 'edit' | 'delete';
};

export interface HeadFileSnapshot {
  readonly content: string;
  readonly exists: boolean;
}

export interface StagedFileState {
  readonly path: string;
  readonly existsAtHead: boolean;
  readonly deleted: boolean;
  readonly content: string;
}

export type ParsedCommitChange =
  | {
      readonly mode: 'search-replace';
      readonly path: string;
      readonly key: string;
      readonly search: string;
      readonly replace: string;
    }
  | {
      readonly mode: 'patch';
      readonly parsed: ParsedSingleFilePatch;
      readonly key: string;
    };

export interface RequiredHeadFetch {
  readonly path: string;
  readonly allowMissing: boolean;
}

export interface PlannedHeadFetch extends RequiredHeadFetch {
  readonly key: string;
}

export interface CommitStagingPlan {
  readonly parsedChanges: readonly ParsedCommitChange[];
  readonly requiredHeadFetches: readonly PlannedHeadFetch[];
}

export type PlannedCommitChange =
  | { readonly kind: 'delete'; readonly path: string }
  | {
      readonly kind: 'add' | 'edit';
      readonly path: string;
      readonly content: string;
    };

/**
 * Strip a single leading git diff `a/` or `b/` prefix without mangling
 * nested paths such as `a/b/foo.ts`.
 */
export function normalizeGitDiffPath(
  filePath?: string | null,
): string | undefined {
  if (!filePath || filePath === '/dev/null') {
    return undefined;
  }
  if (filePath.startsWith('a/') || filePath.startsWith('b/')) {
    const stripped = filePath.slice(2);
    return stripped.length > 0 ? stripped : undefined;
  }
  return filePath;
}

/**
 * Normalize repository paths for equality and staging map lookups so
 * `/src/app.ts` and `src/app.ts` refer to the same file.
 */
export function normalizeRepoPathKey(filePath: string): string {
  return filePath
    .replaceAll('\\', '/')
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.')
    .join('/');
}

/**
 * Parse and validate a single-file unified diff before reading or mutating any file.
 * Rejects headerless/malformed patches so they can never be misinterpreted as deletes,
 * rejects renames, and rejects mismatches between `explicitPath` and the diff headers.
 */
export function validateAndParseSinglePatch(
  patchText: string,
  explicitPath?: string,
): ParsedSingleFilePatch {
  let patches: ReturnType<typeof parsePatch>;
  try {
    patches = parsePatch(patchText);
  } catch (error) {
    throw new AzureDevOpsError(
      `Invalid unified diff: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (patches.length !== 1) {
    throw new AzureDevOpsError(
      `Expected a single file diff for change but received ${patches.length}`,
    );
  }

  const patch = patches[0];
  if (
    patch === undefined ||
    patch.oldFileName === undefined ||
    patch.newFileName === undefined
  ) {
    throw new AzureDevOpsError(
      'Invalid unified diff: missing required "---" and "+++" file headers',
    );
  }

  const isAdd = patch.oldFileName === '/dev/null';
  const isDelete = patch.newFileName === '/dev/null';
  const oldPath = normalizeGitDiffPath(patch.oldFileName);
  const newPath = normalizeGitDiffPath(patch.newFileName);

  if (isAdd && isDelete) {
    throw new AzureDevOpsError(
      'Invalid unified diff: both old and new file headers cannot be /dev/null',
    );
  }

  if (!oldPath && !newPath) {
    throw new AzureDevOpsError(
      'Invalid unified diff: unable to determine file path from diff headers',
    );
  }

  if (isDelete && !oldPath) {
    throw new AzureDevOpsError(
      'Invalid unified diff: delete patch must specify a non-empty old file path',
    );
  }

  if (isAdd && !newPath) {
    throw new AzureDevOpsError(
      'Invalid unified diff: add patch must specify a non-empty new file path',
    );
  }

  if (!isAdd && !isDelete && (!oldPath || !newPath)) {
    throw new AzureDevOpsError(
      'Invalid unified diff: edit patch must specify valid old and new file paths',
    );
  }

  if (
    oldPath &&
    newPath &&
    normalizeRepoPathKey(oldPath) !== normalizeRepoPathKey(newPath)
  ) {
    throw new AzureDevOpsError(
      `Renaming files is not supported (attempted ${oldPath} -> ${newPath})`,
    );
  }

  const patchPath = newPath ?? oldPath;
  if (!patchPath) {
    throw new AzureDevOpsError('Unable to determine target path for change');
  }

  if (
    explicitPath !== undefined &&
    normalizeRepoPathKey(explicitPath) !== normalizeRepoPathKey(patchPath)
  ) {
    throw new AzureDevOpsError(
      `Change path '${explicitPath}' does not match unified diff path '${patchPath}'`,
    );
  }

  const targetPath = explicitPath ?? patchPath;
  const kind: 'add' | 'edit' | 'delete' = isDelete
    ? 'delete'
    : isAdd
      ? 'add'
      : 'edit';

  return {
    patch,
    oldPath,
    newPath,
    targetPath,
    kind,
  };
}

/**
 * Perform a literal first-occurrence search/replace without interpreting
 * special String.prototype.replace substitution patterns (`$&`, `$$`, `$'`, `` $` ``).
 */
export function applyLiteralSearchReplace(
  content: string,
  search: string,
  replace: string,
  filePath: string,
): string {
  const index = content.indexOf(search);
  if (index === -1) {
    throw new AzureDevOpsError(
      `Search string not found in ${filePath}. The file may have been modified since you last read it.`,
    );
  }
  return (
    content.slice(0, index) + replace + content.slice(index + search.length)
  );
}

/**
 * Validate and classify a single incoming commit change specification.
 */
export function parseCommitChange(file: FileChange): ParsedCommitChange {
  if (!file.patch && file.search !== undefined && file.replace !== undefined) {
    if (!file.path) {
      throw new AzureDevOpsError(
        'path is required when using search/replace format',
      );
    }
    return {
      mode: 'search-replace',
      path: file.path,
      key: normalizeRepoPathKey(file.path),
      search: file.search,
      replace: file.replace,
    };
  }

  if (!file.patch) {
    throw new AzureDevOpsError(
      'Either patch or both search and replace must be provided for each change',
    );
  }

  const parsed = validateAndParseSinglePatch(file.patch, file.path);
  return {
    mode: 'patch',
    parsed,
    key: normalizeRepoPathKey(parsed.targetPath),
  };
}

/**
 * Determine whether applying `parsedChange` requires fetching the file from
 * branch head (only when the file is not yet staged and not a pure add).
 */
export function getRequiredHeadFetch(
  stagedFiles: ReadonlyMap<string, StagedFileState>,
  parsedChange: ParsedCommitChange,
): RequiredHeadFetch | undefined {
  if (parsedChange.mode === 'search-replace') {
    if (stagedFiles.has(parsedChange.key)) {
      return undefined;
    }
    return { path: parsedChange.path, allowMissing: true };
  }

  if (parsedChange.parsed.kind === 'add') {
    return undefined;
  }

  if (stagedFiles.has(parsedChange.key)) {
    return undefined;
  }

  return {
    path: parsedChange.parsed.oldPath ?? parsedChange.parsed.targetPath,
    allowMissing: false,
  };
}

/**
 * Parse all incoming commit changes up front and compute the ordered list of
 * unique HEAD files that must be fetched before applying changes.
 */
export function planCommitHeadFetches(
  changes: readonly FileChange[],
): CommitStagingPlan {
  const parsedChanges: ParsedCommitChange[] = [];
  const requiredHeadFetches: PlannedHeadFetch[] = [];
  const seenKeys = new Set<string>();

  for (const file of changes) {
    const parsedChange = parseCommitChange(file);
    parsedChanges.push(parsedChange);

    if (seenKeys.has(parsedChange.key)) {
      continue;
    }
    seenKeys.add(parsedChange.key);

    if (parsedChange.mode === 'search-replace') {
      requiredHeadFetches.push({
        key: parsedChange.key,
        path: parsedChange.path,
        allowMissing: true,
      });
    } else if (parsedChange.parsed.kind !== 'add') {
      requiredHeadFetches.push({
        key: parsedChange.key,
        path: parsedChange.parsed.oldPath ?? parsedChange.parsed.targetPath,
        allowMissing: false,
      });
    }
  }

  return { parsedChanges, requiredHeadFetches };
}

/**
 * Pure staging transition: applies a parsed change to the current staging map
 * and returns the updated staging map without mutating the input map.
 */
export function applyStagedChange(
  stagedFiles: ReadonlyMap<string, StagedFileState>,
  parsedChange: ParsedCommitChange,
  headFile?: HeadFileSnapshot,
): Map<string, StagedFileState> {
  const next = new Map(stagedFiles);
  const existing = stagedFiles.get(parsedChange.key);

  if (parsedChange.mode === 'search-replace') {
    let currentContent: string;
    let existsAtHead: boolean;
    let canonicalPath: string;

    if (existing) {
      if (existing.deleted) {
        throw new AzureDevOpsError(
          `Cannot apply search/replace to '${parsedChange.path}' after it was deleted in the same commit`,
        );
      }
      currentContent = existing.content;
      existsAtHead = existing.existsAtHead;
      canonicalPath = existing.path;
    } else {
      const fetched = headFile ?? { content: '', exists: false };
      currentContent = fetched.content;
      existsAtHead = fetched.exists;
      canonicalPath = parsedChange.path;
    }

    const newContent = applyLiteralSearchReplace(
      currentContent,
      parsedChange.search,
      parsedChange.replace,
      canonicalPath,
    );

    next.set(parsedChange.key, {
      path: canonicalPath,
      existsAtHead,
      deleted: false,
      content: newContent,
    });
    return next;
  }

  const { parsed, key } = parsedChange;

  if (parsed.kind === 'add') {
    if (existing && !existing.deleted) {
      throw new AzureDevOpsError(
        `Cannot add '${parsed.targetPath}' because it already exists in this commit`,
      );
    }
    const patchedContent = applyPatch('', parsed.patch);
    if (patchedContent === false) {
      throw new AzureDevOpsError(
        `Failed to apply diff for ${parsed.targetPath}. Please ensure the patch is up to date with the branch head.`,
      );
    }
    next.set(key, {
      path: existing?.path ?? parsed.targetPath,
      existsAtHead: existing?.existsAtHead ?? false,
      deleted: false,
      content: patchedContent,
    });
    return next;
  }

  if (existing?.deleted) {
    throw new AzureDevOpsError(
      `Cannot apply ${parsed.kind} patch to '${parsed.targetPath}' after it was deleted in the same commit`,
    );
  }

  let originalContent: string;
  let existsAtHead: boolean;
  let canonicalPath: string;

  if (existing) {
    originalContent = existing.content;
    existsAtHead = existing.existsAtHead;
    canonicalPath = existing.path;
  } else {
    if (!headFile) {
      throw new AzureDevOpsError(
        `File '${parsed.oldPath ?? parsed.targetPath}' not found at branch head`,
      );
    }
    originalContent = headFile.content;
    existsAtHead = headFile.exists;
    canonicalPath = parsed.targetPath;
  }

  const patchedContent = applyPatch(originalContent, parsed.patch);
  if (patchedContent === false) {
    throw new AzureDevOpsError(
      `Failed to apply diff for ${canonicalPath}. Please ensure the patch is up to date with the branch head.`,
    );
  }

  if (parsed.kind === 'delete') {
    next.set(key, {
      path: canonicalPath,
      existsAtHead,
      deleted: true,
      content: '',
    });
    return next;
  }

  next.set(key, {
    path: canonicalPath,
    existsAtHead,
    deleted: false,
    content: patchedContent,
  });
  return next;
}

/**
 * Convert staged file entries into effective commit changes, cancelling out
 * files that were added and then deleted within the same commit.
 */
export function finalizeStagedChanges(
  stagedFiles: ReadonlyMap<string, StagedFileState>,
): PlannedCommitChange[] {
  const changes: PlannedCommitChange[] = [];
  for (const entry of stagedFiles.values()) {
    if (entry.deleted) {
      if (entry.existsAtHead) {
        changes.push({ kind: 'delete', path: entry.path });
      }
      continue;
    }
    changes.push({
      kind: entry.existsAtHead ? 'edit' : 'add',
      path: entry.path,
      content: entry.content,
    });
  }

  if (changes.length === 0) {
    throw new AzureDevOpsError('Commit contains no effective file changes');
  }

  return changes;
}

/**
 * Pure end-to-end staging planner for synchronous batch evaluation and tests.
 */
export function stageCommitChanges(
  changes: readonly FileChange[],
  headFiles: ReadonlyMap<string, HeadFileSnapshot>,
): PlannedCommitChange[] {
  let staged: ReadonlyMap<string, StagedFileState> = new Map();
  for (const file of changes) {
    const parsedChange = parseCommitChange(file);
    const fetchReq = getRequiredHeadFetch(staged, parsedChange);
    let headFile: HeadFileSnapshot | undefined;
    if (fetchReq) {
      const normalized = normalizeRepoPathKey(fetchReq.path);
      headFile =
        headFiles.get(fetchReq.path) ??
        headFiles.get(normalized) ??
        headFiles.get(`/${normalized}`);
      if (!headFile) {
        if (fetchReq.allowMissing) {
          headFile = { content: '', exists: false };
        } else {
          throw new AzureDevOpsError(
            `File '${fetchReq.path}' not found at branch head`,
          );
        }
      }
    }
    staged = applyStagedChange(staged, parsedChange, headFile);
  }
  return finalizeStagedChanges(staged);
}
