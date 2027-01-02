import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { describe, it, mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Readable } from 'stream';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import {
  BLOB_FETCH_CONCURRENCY,
  MAX_DIFF_BLOB_BYTES,
} from '../../../shared/utils/git-diff.ts';
import { COMMIT_CHANGES_CONCURRENCY, listCommits } from './feature.ts';

void describe('listCommits', () => {
  void it('should return commits with file patches', async () => {
    const mockCommits = [
      {
        commitId: '123',
        comment: 'Initial commit',
        author: { name: 'Author' },
        committer: { name: 'Committer' },
        url: 'https://example.com',
        parents: ['abc'],
      },
    ];

    const getCommits = mock.fn((..._args: unknown[]) =>
      Promise.resolve(mockCommits),
    );
    const getChanges = mock.fn((..._args: unknown[]) =>
      Promise.resolve({
        changes: [
          {
            item: {
              path: '/file.ts',
              objectId: 'new',
              originalObjectId: 'old',
            },
            originalPath: '/file.ts',
          },
        ],
      }),
    );
    const getBlobContent = mock.fn((_repo: string, objectId: string) => {
      const content =
        objectId === 'old' ? 'console.log("old");\n' : 'console.log("new");\n';
      return Readable.from([content]);
    });

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits,
          getChanges,
          getBlobContent,
        }),
      ),
    };

    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
    });

    assert.strictEqual(result.commits.length, 1);
    const firstCommit = result.commits[0];
    assert.ok(firstCommit?.files);
    assert.strictEqual(firstCommit.files.length, 1);
    const firstFile = firstCommit.files[0];
    assert.ok(firstFile);
    assert.ok(firstFile.patch.includes('-console.log("old");'));
    assert.ok(firstFile.patch.includes('+console.log("new");'));
    assert.strictEqual(getCommits.mock.callCount(), 1);
    assert.strictEqual(getChanges.mock.callCount(), 1);
    assert.deepStrictEqual(getChanges.mock.calls[0]?.arguments, [
      '123',
      'r',
      'p',
    ]);
  });

  void it('skips getChanges and getBlobContent when includeDiffs is false', async () => {
    const mockCommits = [
      {
        commitId: 'abc123',
        comment: 'Metadata only commit',
        author: { name: 'Author', date: new Date('2026-01-15T10:00:00Z') },
        committer: { name: 'Committer' },
        url: 'https://example.com/commit/abc123',
        parents: ['000000'],
      },
      { commitId: undefined, comment: 'Skipped commit without id' },
      {
        commitId: 'def456',
        comment: 'Second commit',
      },
    ];

    const getCommits = mock.fn((..._args: unknown[]) =>
      Promise.resolve(mockCommits),
    );
    const getChanges = mock.fn((..._args: unknown[]) => {
      throw new Error('getChanges must not be called when includeDiffs=false');
    });
    const getBlobContent = mock.fn((..._args: unknown[]) => {
      throw new Error(
        'getBlobContent must not be called when includeDiffs=false',
      );
    });

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits,
          getChanges,
          getBlobContent,
        }),
      ),
    };

    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      includeDiffs: false,
    });

    assert.strictEqual(result.commits.length, 2);
    const [firstCommit, secondCommit] = result.commits;
    assert.ok(firstCommit);
    assert.ok(secondCommit);
    assert.strictEqual(firstCommit.commitId, 'abc123');
    assert.strictEqual(firstCommit.comment, 'Metadata only commit');
    assert.strictEqual('files' in firstCommit, false);
    assert.strictEqual(secondCommit.commitId, 'def456');
    assert.strictEqual('files' in secondCommit, false);
    assert.strictEqual(getCommits.mock.callCount(), 1);
    assert.strictEqual(getChanges.mock.callCount(), 0);
    assert.strictEqual(getBlobContent.mock.callCount(), 0);
  });

  void it('preserves commit and per-commit file ordering even when async calls resolve out of order', async () => {
    const mockCommits = [
      { commitId: 'c1', comment: 'First' },
      { commitId: 'c2', comment: 'Second' },
      { commitId: 'c3', comment: 'Third' },
    ];

    const getChanges = mock.fn(async (commitId: string) => {
      const waitMs = commitId === 'c1' ? 30 : commitId === 'c2' ? 15 : 0;
      if (waitMs > 0) {
        await delay(waitMs);
      }
      return {
        changes: [
          {
            item: {
              path: `/${commitId}-a.ts`,
              originalObjectId: `${commitId}-a-old`,
              objectId: `${commitId}-a-new`,
            },
            originalPath: `/${commitId}-a.ts`,
          },
          {
            item: {
              path: `/${commitId}-b.ts`,
              originalObjectId: `${commitId}-b-old`,
              objectId: `${commitId}-b-new`,
            },
            originalPath: `/${commitId}-b.ts`,
          },
        ],
      };
    });

    const getBlobContent = mock.fn(async (_repo: string, objectId: string) => {
      if (objectId.startsWith('c1-a')) {
        await delay(25);
      } else if (objectId.startsWith('c2-a')) {
        await delay(10);
      }
      return Readable.from([`${objectId}\n`]);
    });

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve(mockCommits)),
          getChanges,
          getBlobContent,
        }),
      ),
    };

    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
    });

    assert.deepStrictEqual(
      result.commits.map((c) => c.commitId),
      ['c1', 'c2', 'c3'],
    );
    assert.deepStrictEqual(
      result.commits.map((c) => (c.files ?? []).map((f) => f.path)),
      [
        ['/c1-a.ts', '/c1-b.ts'],
        ['/c2-a.ts', '/c2-b.ts'],
        ['/c3-a.ts', '/c3-b.ts'],
      ],
    );
    assert.ok(result.commits[0]?.files?.[0]?.patch.includes('-c1-a-old'));
    assert.ok(result.commits[0]?.files?.[0]?.patch.includes('+c1-a-new'));
    assert.ok(result.commits[2]?.files?.[1]?.patch.includes('-c3-b-old'));
    assert.ok(result.commits[2]?.files?.[1]?.patch.includes('+c3-b-new'));
  });

  void it('skips commits without commitId while preserving order of valid commits', async () => {
    const mockCommits = [
      { commitId: undefined, comment: 'Missing 1' },
      { commitId: 'c1', comment: 'Valid 1' },
      { commitId: '', comment: 'Empty' },
      { commitId: 'c2', comment: 'Valid 2' },
    ];

    const getChanges = mock.fn((commitId: string) =>
      Promise.resolve({
        changes: [
          {
            item: {
              path: `/${commitId}.ts`,
              objectId: `${commitId}-new`,
            },
          },
        ],
      }),
    );
    const getBlobContent = mock.fn((_repo: string, objectId: string) =>
      Readable.from([`${objectId}\n`]),
    );

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve(mockCommits)),
          getChanges,
          getBlobContent,
        }),
      ),
    };

    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
    });

    assert.deepStrictEqual(
      result.commits.map((c) => c.commitId),
      ['c1', 'c2'],
    );
    assert.strictEqual(getChanges.mock.callCount(), 2);
    assert.deepStrictEqual(
      getChanges.mock.calls.map((c) => c.arguments[0]),
      ['c1', 'c2'],
    );
  });

  void it('returns empty commits array when all commits lack commitId', async () => {
    const getChanges = mock.fn(() => Promise.resolve({ changes: [] }));
    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() =>
            Promise.resolve([{ commitId: undefined }, { commitId: '' }]),
          ),
          getChanges,
          getBlobContent: mock.fn(),
        }),
      ),
    };

    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
    });

    assert.deepStrictEqual(result, { commits: [] });
    assert.strictEqual(getChanges.mock.callCount(), 0);
  });

  void it('deduplicates repeated blob reads across consecutive commits', async () => {
    // Commit 1 edits file.ts from blob-v1 -> blob-v2
    // Commit 2 edits file.ts from blob-v2 -> blob-v3
    // Commit 3 edits file.ts from blob-v3 -> blob-v4
    // blob-v2 and blob-v3 each appear twice and should only be fetched once.
    const mockCommits = [
      { commitId: 'c1', comment: 'v1->v2' },
      { commitId: 'c2', comment: 'v2->v3' },
      { commitId: 'c3', comment: 'v3->v4' },
    ];

    const changesByCommit: Record<
      string,
      Array<{
        item: { path: string; originalObjectId: string; objectId: string };
        originalPath: string;
      }>
    > = {
      c1: [
        {
          item: {
            path: '/file.ts',
            originalObjectId: 'blob-v1',
            objectId: 'blob-v2',
          },
          originalPath: '/file.ts',
        },
      ],
      c2: [
        {
          item: {
            path: '/file.ts',
            originalObjectId: 'blob-v2',
            objectId: 'blob-v3',
          },
          originalPath: '/file.ts',
        },
      ],
      c3: [
        {
          item: {
            path: '/file.ts',
            originalObjectId: 'blob-v3',
            objectId: 'blob-v4',
          },
          originalPath: '/file.ts',
        },
      ],
    };

    const blobReadCounts = new Map<string, number>();
    const getBlobContent = mock.fn(async (_repo: string, objectId: string) => {
      blobReadCounts.set(objectId, (blobReadCounts.get(objectId) ?? 0) + 1);
      await delay(5);
      return Readable.from([`content-${objectId}\n`]);
    });

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve(mockCommits)),
          getChanges: mock.fn((commitId: string) =>
            Promise.resolve({ changes: changesByCommit[commitId] }),
          ),
          getBlobContent,
        }),
      ),
    };

    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
    });

    assert.strictEqual(result.commits.length, 3);
    assert.ok(
      result.commits[0]?.files?.[0]?.patch.includes('-content-blob-v1'),
    );
    assert.ok(
      result.commits[0]?.files?.[0]?.patch.includes('+content-blob-v2'),
    );
    assert.ok(
      result.commits[1]?.files?.[0]?.patch.includes('-content-blob-v2'),
    );
    assert.ok(
      result.commits[1]?.files?.[0]?.patch.includes('+content-blob-v3'),
    );
    assert.ok(
      result.commits[2]?.files?.[0]?.patch.includes('-content-blob-v3'),
    );
    assert.ok(
      result.commits[2]?.files?.[0]?.patch.includes('+content-blob-v4'),
    );

    // 4 unique blobs instead of 6 total references
    assert.strictEqual(getBlobContent.mock.callCount(), 4);
    assert.strictEqual(blobReadCounts.get('blob-v1'), 1);
    assert.strictEqual(blobReadCounts.get('blob-v2'), 1);
    assert.strictEqual(blobReadCounts.get('blob-v3'), 1);
    assert.strictEqual(blobReadCounts.get('blob-v4'), 1);
  });

  void it('omits binary and oversized blobs with placeholder messages', async () => {
    const oversizedPayload = Buffer.alloc(MAX_DIFF_BLOB_BYTES + 1, 0x61);
    const binaryPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve([{ commitId: 'c1' }])),
          getChanges: mock.fn(() =>
            Promise.resolve({
              changes: [
                {
                  item: {
                    path: '/image.png',
                    objectId: 'bin-blob',
                  },
                },
                {
                  item: {
                    path: '/huge.txt',
                    objectId: 'huge-blob',
                  },
                },
              ],
            }),
          ),
          getBlobContent: mock.fn((_repo: string, objectId: string) =>
            Readable.from([
              objectId === 'bin-blob' ? binaryPayload : oversizedPayload,
            ]),
          ),
        }),
      ),
    };

    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
    });

    assert.strictEqual(
      result.commits[0]?.files?.[0]?.patch,
      '[Diff omitted: binary file]',
    );
    assert.strictEqual(
      result.commits[0]?.files?.[1]?.patch,
      `[Diff omitted: file exceeds ${MAX_DIFF_BLOB_BYTES} byte diff limit]`,
    );
  });

  void it('fails fast and aborts remaining getChanges launches on error', async () => {
    const mockCommits = Array.from({ length: 20 }, (_, i) => ({
      commitId: `c${i}`,
    }));

    let launched = 0;
    const getChanges = mock.fn(async (commitId: string) => {
      launched += 1;
      if (commitId === 'c1') {
        throw new Error('upstream getChanges failure');
      }
      await delay(15);
      return { changes: [] };
    });

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve(mockCommits)),
          getChanges,
          getBlobContent: mock.fn(),
        }),
      ),
    };

    await assert.rejects(
      () =>
        listCommits(mockConnection, {
          projectId: 'p',
          repositoryId: 'r',
          branchName: 'main',
        }),
      /Failed to list commits: upstream getChanges failure/,
    );

    assert.ok(
      launched <= COMMIT_CHANGES_CONCURRENCY + 1,
      `Expected fail-fast abort before launching all 20 commits, but launched ${launched}`,
    );
  });

  void it('preserves AzureDevOpsError without re-wrapping on blob failure', async () => {
    const adoError = new AzureDevOpsError('unauthorized blob read');
    const mockCommits = Array.from({ length: 12 }, (_, i) => ({
      commitId: `c${i}`,
    }));

    let blobLaunches = 0;
    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve(mockCommits)),
          getChanges: mock.fn((commitId: string) =>
            Promise.resolve({
              changes: [
                {
                  item: {
                    path: `/${commitId}.ts`,
                    objectId: `${commitId}-blob`,
                  },
                },
              ],
            }),
          ),
          getBlobContent: mock.fn(async (_repo: string, objectId: string) => {
            blobLaunches += 1;
            if (objectId === 'c0-blob') {
              throw adoError;
            }
            await delay(20);
            return Readable.from(['ok\n']);
          }),
        }),
      ),
    };

    await assert.rejects(
      () =>
        listCommits(mockConnection, {
          projectId: 'p',
          repositoryId: 'r',
          branchName: 'main',
        }),
      (err: unknown) => err === adoError,
    );

    assert.ok(
      blobLaunches <= BLOB_FETCH_CONCURRENCY + 1,
      `Expected fail-fast abort on blob error, but launched ${blobLaunches} blob reads`,
    );
  });

  void it('runs 10-commit workload at least 3x faster than sequential baseline while respecting concurrency caps', async () => {
    const commitCount = 10;
    const filesPerCommit = 2;
    const delayMs = 40;
    // Sequential baseline: N * (1 getChanges phase + ceil(2 / 6) blob phase) = 20 * delayMs
    const sequentialBaselineMs = commitCount * 2 * delayMs;

    const mockCommits = Array.from({ length: commitCount }, (_, i) => ({
      commitId: `c${i}`,
      comment: `Commit ${i}`,
    }));

    let inFlightChanges = 0;
    let peakConcurrentChanges = 0;

    let inFlightBlobReads = 0;
    let peakConcurrentBlobReads = 0;
    const activeFileDiffs = new Map<string, number>();
    let peakConcurrentFileDiffs = 0;

    const getChanges = mock.fn(async (commitId: string) => {
      inFlightChanges += 1;
      peakConcurrentChanges = Math.max(peakConcurrentChanges, inFlightChanges);
      try {
        await delay(delayMs);
        return {
          changes: Array.from({ length: filesPerCommit }, (_, f) => ({
            item: {
              path: `/${commitId}/file-${f}.ts`,
              originalObjectId: `${commitId}:f${f}:old`,
              objectId: `${commitId}:f${f}:new`,
            },
            originalPath: `/${commitId}/file-${f}.ts`,
          })),
        };
      } finally {
        inFlightChanges -= 1;
      }
    });

    const getBlobContent = mock.fn(async (_repo: string, objectId: string) => {
      const entryKey = objectId.slice(0, objectId.lastIndexOf(':'));
      inFlightBlobReads += 1;
      peakConcurrentBlobReads = Math.max(
        peakConcurrentBlobReads,
        inFlightBlobReads,
      );
      activeFileDiffs.set(entryKey, (activeFileDiffs.get(entryKey) ?? 0) + 1);
      peakConcurrentFileDiffs = Math.max(
        peakConcurrentFileDiffs,
        activeFileDiffs.size,
      );

      try {
        await delay(delayMs);
        return Readable.from([`${objectId}\n`]);
      } finally {
        inFlightBlobReads -= 1;
        const remaining = (activeFileDiffs.get(entryKey) ?? 1) - 1;
        if (remaining <= 0) {
          activeFileDiffs.delete(entryKey);
        } else {
          activeFileDiffs.set(entryKey, remaining);
        }
      }
    });

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve(mockCommits)),
          getChanges,
          getBlobContent,
        }),
      ),
    };

    const startMs = performance.now();
    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
    });
    const elapsedMs = performance.now() - startMs;

    assert.strictEqual(result.commits.length, commitCount);
    for (let i = 0; i < commitCount; i += 1) {
      const commit = result.commits[i];
      assert.ok(commit);
      assert.strictEqual(commit.commitId, `c${i}`);
      assert.strictEqual(commit.files?.length, filesPerCommit);
    }

    assert.ok(
      peakConcurrentChanges <= COMMIT_CHANGES_CONCURRENCY,
      `peakConcurrentChanges ${peakConcurrentChanges} exceeded ${COMMIT_CHANGES_CONCURRENCY}`,
    );
    assert.strictEqual(peakConcurrentChanges, COMMIT_CHANGES_CONCURRENCY);
    assert.ok(
      peakConcurrentFileDiffs <= BLOB_FETCH_CONCURRENCY,
      `peakConcurrentFileDiffs ${peakConcurrentFileDiffs} exceeded ${BLOB_FETCH_CONCURRENCY}`,
    );
    assert.strictEqual(peakConcurrentFileDiffs, BLOB_FETCH_CONCURRENCY);
    assert.ok(
      peakConcurrentBlobReads <= BLOB_FETCH_CONCURRENCY * 2,
      `peakConcurrentBlobReads ${peakConcurrentBlobReads} exceeded ${BLOB_FETCH_CONCURRENCY * 2}`,
    );
    // Theoretical minimum across ceil(10/6)=2 change waves + ceil(20/6)=4 diff waves
    // is 6 * delayMs (240ms) vs 20 * delayMs (800ms) sequential; allow timer jitter
    // headroom under parallel test execution while still proving clear parallelism.
    assert.ok(
      elapsedMs < sequentialBaselineMs * 0.6,
      `Expected clear speedup over ${sequentialBaselineMs}ms sequential baseline, but took ${elapsedMs.toFixed(1)}ms`,
    );
  });

  void it('handles 100 commits with skewed file counts and repeated blobs within concurrency limits', async () => {
    const commitCount = 100;
    const delayMs = 4;

    const mockCommits = Array.from({ length: commitCount }, (_, i) => ({
      commitId: `c${i}`,
      comment: `Commit ${i}`,
    }));

    // Skewed file counts: every 25th commit has 20 files, every 10th has 0 files, others have 1 file
    const fileCountForCommit = (index: number): number => {
      if (index % 25 === 0) {
        return 20;
      }
      if (index % 10 === 0) {
        return 0;
      }
      return 1;
    };

    let inFlightChanges = 0;
    let peakConcurrentChanges = 0;

    let inFlightBlobReads = 0;
    let peakConcurrentBlobReads = 0;
    const activeFileDiffs = new Map<string, number>();
    let peakConcurrentFileDiffs = 0;
    const blobFetchCounts = new Map<string, number>();

    const getChanges = mock.fn(async (commitId: string) => {
      inFlightChanges += 1;
      peakConcurrentChanges = Math.max(peakConcurrentChanges, inFlightChanges);
      try {
        await delay(delayMs);
        const index = Number(commitId.slice(1));
        const count = fileCountForCommit(index);
        return {
          changes: Array.from({ length: count }, (_, f) => {
            // File 0 on consecutive single-file commits forms a shared-blob chain
            const isSharedChain = f === 0 && count === 1 && index > 0;
            const prevCount = index > 0 ? fileCountForCommit(index - 1) : 0;
            const originalObjectId =
              isSharedChain && prevCount === 1
                ? `shared-chain-${index - 1}`
                : `${commitId}:f${f}:old`;
            const objectId =
              f === 0 && count === 1
                ? `shared-chain-${index}`
                : `${commitId}:f${f}:new`;

            return {
              item: {
                path: `/${commitId}/file-${f}.ts`,
                originalObjectId,
                objectId,
              },
              originalPath: `/${commitId}/file-${f}.ts`,
            };
          }),
        };
      } finally {
        inFlightChanges -= 1;
      }
    });

    const getBlobContent = mock.fn(async (_repo: string, objectId: string) => {
      blobFetchCounts.set(objectId, (blobFetchCounts.get(objectId) ?? 0) + 1);
      const entryKey = objectId.startsWith('shared-chain-')
        ? `c${objectId.slice('shared-chain-'.length)}:f0`
        : objectId.slice(0, objectId.lastIndexOf(':'));

      inFlightBlobReads += 1;
      peakConcurrentBlobReads = Math.max(
        peakConcurrentBlobReads,
        inFlightBlobReads,
      );
      activeFileDiffs.set(entryKey, (activeFileDiffs.get(entryKey) ?? 0) + 1);
      peakConcurrentFileDiffs = Math.max(
        peakConcurrentFileDiffs,
        activeFileDiffs.size,
      );

      try {
        await delay(delayMs);
        return Readable.from([`${objectId}\n`]);
      } finally {
        inFlightBlobReads -= 1;
        const remaining = (activeFileDiffs.get(entryKey) ?? 1) - 1;
        if (remaining <= 0) {
          activeFileDiffs.delete(entryKey);
        } else {
          activeFileDiffs.set(entryKey, remaining);
        }
      }
    });

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve(mockCommits)),
          getChanges,
          getBlobContent,
        }),
      ),
    };

    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      top: 100,
    });

    assert.strictEqual(result.commits.length, commitCount);
    for (let i = 0; i < commitCount; i += 1) {
      const commit = result.commits[i];
      assert.ok(commit);
      assert.strictEqual(commit.commitId, `c${i}`);
      assert.strictEqual(commit.files?.length, fileCountForCommit(i));
    }

    assert.ok(
      peakConcurrentChanges <= COMMIT_CHANGES_CONCURRENCY,
      `peakConcurrentChanges ${peakConcurrentChanges} exceeded ${COMMIT_CHANGES_CONCURRENCY}`,
    );
    assert.strictEqual(peakConcurrentChanges, COMMIT_CHANGES_CONCURRENCY);
    assert.ok(
      peakConcurrentFileDiffs <= BLOB_FETCH_CONCURRENCY,
      `peakConcurrentFileDiffs ${peakConcurrentFileDiffs} exceeded ${BLOB_FETCH_CONCURRENCY}`,
    );
    assert.strictEqual(peakConcurrentFileDiffs, BLOB_FETCH_CONCURRENCY);
    assert.ok(
      peakConcurrentBlobReads <= BLOB_FETCH_CONCURRENCY * 2,
      `peakConcurrentBlobReads ${peakConcurrentBlobReads} exceeded ${BLOB_FETCH_CONCURRENCY * 2}`,
    );
    // Every unique blob ID was fetched at most once despite repeated shared-chain references
    for (const [objectId, count] of blobFetchCounts) {
      assert.strictEqual(
        count,
        1,
        `Blob ${objectId} was fetched ${count} times instead of 1`,
      );
    }
  });
});
