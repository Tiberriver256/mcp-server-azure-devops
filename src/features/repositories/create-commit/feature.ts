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
import type { StructuredPatch } from 'diff';
import { applyPatch, parsePatch } from 'diff';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { streamToString } from '../../../shared/utils/stream.ts';
import type { CreateCommitOptions } from '../types.ts';

export type ParsedSingleFilePatch = {
  readonly patch: StructuredPatch;
  readonly oldPath: string | undefined;
  readonly newPath: string | undefined;
  readonly targetPath: string;
  readonly kind: 'add' | 'edit' | 'delete';
};

type StagedFileState = {
  readonly path: string;
  readonly existsAtHead: boolean;
  deleted: boolean;
  content: string;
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
  return filePath.replace(/^\/+/, '');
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
  const patches = parsePatch(patchText);
  if (patches.length !== 1) {
    throw new AzureDevOpsError(
      `Expected a single file diff for change but received ${patches.length}`,
    );
  }

  const patch = patches[0];
  if (patch.oldFileName === undefined || patch.newFileName === undefined) {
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
 * Create a commit with multiple file changes.
 */
export async function createCommit(
  connection: WebApi,
  options: CreateCommitOptions,
): Promise<void> {
  try {
    const gitApi = await connection.getGitApi();
    const branch = await gitApi.getBranch(
      options.repositoryId,
      options.branchName,
      options.projectId,
    );
    const baseCommit = branch?.commit?.commitId;
    if (!baseCommit) {
      throw new AzureDevOpsError(`Branch '${options.branchName}' not found`);
    }

    const stagedFiles = new Map<string, StagedFileState>();

    const readHeadFile = async (
      pathToFetch: string,
      allowMissing: boolean,
    ): Promise<{ content: string; exists: boolean }> => {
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
          { version: options.branchName, versionType: GitVersionType.Branch },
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

    for (const file of options.changes) {
      // Fast path for search/replace mode: single fetch + literal replacement (no double-fetch or diff round-trip)
      if (
        !file.patch &&
        file.search !== undefined &&
        file.replace !== undefined
      ) {
        if (!file.path) {
          throw new AzureDevOpsError(
            'path is required when using search/replace format',
          );
        }

        const key = normalizeRepoPathKey(file.path);
        const existing = stagedFiles.get(key);
        let currentContent: string;
        let existsAtHead: boolean;
        let canonicalPath: string;

        if (existing) {
          if (existing.deleted) {
            throw new AzureDevOpsError(
              `Cannot apply search/replace to '${file.path}' after it was deleted in the same commit`,
            );
          }
          currentContent = existing.content;
          existsAtHead = existing.existsAtHead;
          canonicalPath = existing.path;
        } else {
          const fetched = await readHeadFile(file.path, true);
          currentContent = fetched.content;
          existsAtHead = fetched.exists;
          canonicalPath = file.path;
        }

        const newContent = applyLiteralSearchReplace(
          currentContent,
          file.search,
          file.replace,
          canonicalPath,
        );

        stagedFiles.set(key, {
          path: canonicalPath,
          existsAtHead,
          deleted: false,
          content: newContent,
        });
        continue;
      }

      if (!file.patch) {
        throw new AzureDevOpsError(
          'Either patch or both search and replace must be provided for each change',
        );
      }

      const parsed = validateAndParseSinglePatch(file.patch, file.path);
      const key = normalizeRepoPathKey(parsed.targetPath);
      const existing = stagedFiles.get(key);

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
        stagedFiles.set(key, {
          path: existing?.path ?? parsed.targetPath,
          existsAtHead: existing?.existsAtHead ?? false,
          deleted: false,
          content: patchedContent,
        });
        continue;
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
        const fetched = await readHeadFile(
          parsed.oldPath ?? parsed.targetPath,
          false,
        );
        originalContent = fetched.content;
        existsAtHead = fetched.exists;
        canonicalPath = parsed.targetPath;
      }

      const patchedContent = applyPatch(originalContent, parsed.patch);
      if (patchedContent === false) {
        throw new AzureDevOpsError(
          `Failed to apply diff for ${canonicalPath}. Please ensure the patch is up to date with the branch head.`,
        );
      }

      if (parsed.kind === 'delete') {
        stagedFiles.set(key, {
          path: canonicalPath,
          existsAtHead,
          deleted: true,
          content: '',
        });
        continue;
      }

      stagedFiles.set(key, {
        path: canonicalPath,
        existsAtHead,
        deleted: false,
        content: patchedContent,
      });
    }

    const changes: GitChange[] = [];
    for (const entry of stagedFiles.values()) {
      if (entry.deleted) {
        if (entry.existsAtHead) {
          changes.push({
            changeType: VersionControlChangeType.Delete,
            item: { path: entry.path },
          });
        }
        continue;
      }
      changes.push({
        changeType: entry.existsAtHead
          ? VersionControlChangeType.Edit
          : VersionControlChangeType.Add,
        item: { path: entry.path },
        newContent: {
          content: entry.content,
          contentType: ItemContentType.RawText,
        },
      });
    }

    if (changes.length === 0) {
      throw new AzureDevOpsError('Commit contains no effective file changes');
    }

    const commit = {
      comment: options.commitMessage,
      changes,
    };

    const refUpdate: GitRefUpdate = {
      name: `refs/heads/${options.branchName}`,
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
