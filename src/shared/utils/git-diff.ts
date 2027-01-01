import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type { GitChange } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { createTwoFilesPatch } from 'diff';
import { throwIfAborted } from '../session/azure-devops-session.ts';
import { mapWithConcurrency } from './concurrency.ts';
import {
  isLikelyBinaryBuffer,
  readHttpStreamToBuffer,
  StreamSizeLimitError,
} from './stream.ts';

export const MAX_DIFF_BLOB_BYTES = 2 * 1024 * 1024; // 2 MiB cap per blob
export const BLOB_FETCH_CONCURRENCY = 6;

export interface GitFileDiff {
  path: string;
  patch: string;
}

type BlobContentReader = Pick<IGitApi, 'getBlobContent'>;

interface DiffBlobResult {
  text: string;
  skippedReason?: string;
}

function discardAbortedStream(stream: NodeJS.ReadableStream): void {
  const destroyable = stream as NodeJS.ReadableStream & {
    destroy?: () => void;
    resume?: () => void;
  };
  if (typeof destroyable.destroy === 'function') {
    destroyable.destroy();
  } else if (typeof destroyable.resume === 'function') {
    destroyable.resume();
  }
}

async function readDiffBlob(
  gitApi: BlobContentReader,
  repositoryId: string,
  projectId: string,
  objectId?: string,
  maxBytes: number = MAX_DIFF_BLOB_BYTES,
  signal?: AbortSignal,
): Promise<DiffBlobResult> {
  throwIfAborted(signal);
  if (!objectId) {
    return { text: '' };
  }

  const stream = await gitApi.getBlobContent(repositoryId, objectId, projectId);
  if (!stream) {
    throwIfAborted(signal);
    return { text: '' };
  }
  if (signal?.aborted) {
    discardAbortedStream(stream);
    throwIfAborted(signal);
  }

  try {
    const buf = await readHttpStreamToBuffer(stream, maxBytes);
    throwIfAborted(signal);
    if (isLikelyBinaryBuffer(buf)) {
      return { text: '', skippedReason: 'binary file' };
    }
    return { text: buf.toString('utf8') };
  } catch (error) {
    if (error instanceof StreamSizeLimitError) {
      return {
        text: '',
        skippedReason: `file exceeds ${maxBytes} byte diff limit`,
      };
    }
    throw error;
  }
}

const GIT_OBJECT_TYPE_BLOB = 3;

/**
 * Return true only for Git change entries that represent a file blob.
 * Azure DevOps REST `getChanges` and `getPullRequestIterationChanges` include
 * ancestor folder entries (`gitObjectType: "tree"`, `isFolder: true`) and can
 * include submodule (`"commit"`) or tag (`"tag"`) entries. `azure-devops-node-api`
 * omits `item` from `TypeInfo.GitChange`, so `gitObjectType` arrives as a raw
 * wire string at runtime despite the TypeScript numeric enum type.
 */
export function isDiffableGitBlobChange(entry: GitChange): boolean {
  const item = entry.item;
  if (!item) {
    return true;
  }
  if (item.isFolder === true) {
    return false;
  }
  const rawType: unknown = item.gitObjectType;
  if (typeof rawType === 'number') {
    return rawType === GIT_OBJECT_TYPE_BLOB;
  }
  if (typeof rawType === 'string') {
    const normalized = rawType.trim().toLowerCase();
    return normalized === '' || normalized === 'blob';
  }
  return true;
}

async function computeEntryDiff(
  entry: GitChange,
  readBlob: (objectId?: string) => Promise<DiffBlobResult>,
): Promise<GitFileDiff> {
  const filePath = entry.item?.path || entry.originalPath || '';
  const [oldBlob, newBlob] = await Promise.all([
    readBlob(entry.item?.originalObjectId),
    readBlob(entry.item?.objectId),
  ]);

  const skipReason = oldBlob.skippedReason ?? newBlob.skippedReason;
  const patch = skipReason
    ? `[Diff omitted: ${skipReason}]`
    : createTwoFilesPatch(
        entry.originalPath || filePath,
        filePath,
        oldBlob.text,
        newBlob.text,
      );

  return { path: filePath, patch };
}

/**
 * Compute unified diffs for a set of Azure DevOps Git change entries using
 * bounded concurrency, per-blob size caps, and binary file guards.
 * Only StreamSizeLimitError is converted to an omission placeholder; real
 * network/stream/auth errors propagate to the caller.
 */
export async function buildGitChangesDiffs(
  gitApi: BlobContentReader,
  repositoryId: string,
  projectId: string,
  changeEntries: readonly GitChange[],
  options?: {
    maxBlobBytes?: number;
    concurrency?: number;
    signal?: AbortSignal;
  },
): Promise<GitFileDiff[]> {
  const maxBytes = options?.maxBlobBytes ?? MAX_DIFF_BLOB_BYTES;
  const concurrency = options?.concurrency ?? BLOB_FETCH_CONCURRENCY;
  const signal = options?.signal;
  throwIfAborted(signal);

  const blobEntries = changeEntries.filter(isDiffableGitBlobChange);

  const diffs = await mapWithConcurrency(
    blobEntries,
    concurrency,
    async (entry: GitChange): Promise<GitFileDiff> => {
      throwIfAborted(signal);
      return await computeEntryDiff(entry, (objectId) =>
        readDiffBlob(
          gitApi,
          repositoryId,
          projectId,
          objectId,
          maxBytes,
          signal,
        ),
      );
    },
  );
  throwIfAborted(signal);
  return diffs;
}

/**
 * Compute unified diffs across multiple commits' change groups in a single
 * bounded worker pool, deduplicating repeated blob reads with reference-counted
 * eviction so single-use blobs are never cached and shared blobs are released
 * immediately after their final consumer.
 */
export async function buildBatchGitChangesDiffs(
  gitApi: BlobContentReader,
  repositoryId: string,
  projectId: string,
  changeGroups: readonly (readonly GitChange[])[],
  options?: {
    maxBlobBytes?: number;
    concurrency?: number;
    signal?: AbortSignal;
  },
): Promise<GitFileDiff[][]> {
  const maxBytes = options?.maxBlobBytes ?? MAX_DIFF_BLOB_BYTES;
  const concurrency = options?.concurrency ?? BLOB_FETCH_CONCURRENCY;
  const signal = options?.signal;
  throwIfAborted(signal);

  const filteredGroups = changeGroups.map((group) =>
    group.filter(isDiffableGitBlobChange),
  );
  const groupedResults: GitFileDiff[][] = filteredGroups.map(
    (group) => new Array<GitFileDiff>(group.length),
  );
  const flattened: Array<{
    groupIndex: number;
    entryIndex: number;
    entry: GitChange;
  }> = [];

  for (
    let groupIndex = 0;
    groupIndex < filteredGroups.length;
    groupIndex += 1
  ) {
    const group = filteredGroups[groupIndex];
    for (let entryIndex = 0; entryIndex < group.length; entryIndex += 1) {
      flattened.push({
        groupIndex,
        entryIndex,
        entry: group[entryIndex],
      });
    }
  }

  if (flattened.length === 0) {
    return groupedResults;
  }

  const refCounts = new Map<string, number>();
  const countRef = (objectId?: string): void => {
    if (!objectId) {
      return;
    }
    refCounts.set(objectId, (refCounts.get(objectId) ?? 0) + 1);
  };

  for (const { entry } of flattened) {
    countRef(entry.item?.originalObjectId);
    countRef(entry.item?.objectId);
  }

  const remainingRefs = new Map<string, number>();
  for (const [objectId, count] of refCounts) {
    if (count > 1) {
      remainingRefs.set(objectId, count);
    }
  }

  const sharedBlobCache = new Map<string, Promise<DiffBlobResult>>();

  const readCachedDiffBlob = (objectId?: string): Promise<DiffBlobResult> => {
    try {
      throwIfAborted(signal);
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    if (!objectId) {
      return Promise.resolve({ text: '' });
    }

    const remaining = remainingRefs.get(objectId);
    if (remaining === undefined) {
      return readDiffBlob(
        gitApi,
        repositoryId,
        projectId,
        objectId,
        maxBytes,
        signal,
      );
    }

    let blobPromise = sharedBlobCache.get(objectId);
    if (!blobPromise) {
      blobPromise = readDiffBlob(
        gitApi,
        repositoryId,
        projectId,
        objectId,
        maxBytes,
        signal,
      );
      sharedBlobCache.set(objectId, blobPromise);
    }

    if (remaining <= 1) {
      remainingRefs.delete(objectId);
      sharedBlobCache.delete(objectId);
    } else {
      remainingRefs.set(objectId, remaining - 1);
    }

    return blobPromise;
  };

  await mapWithConcurrency(
    flattened,
    concurrency,
    async ({ groupIndex, entryIndex, entry }): Promise<void> => {
      throwIfAborted(signal);
      groupedResults[groupIndex][entryIndex] = await computeEntryDiff(
        entry,
        readCachedDiffBlob,
      );
    },
  );
  throwIfAborted(signal);

  return groupedResults;
}
