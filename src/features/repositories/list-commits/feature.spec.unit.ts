import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Readable } from 'stream';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { BLOB_FETCH_CONCURRENCY } from '../../../shared/utils/git-diff.ts';
import { COMMIT_HYDRATION_CONCURRENCY, listCommits } from './feature.ts';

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
    assert.strictEqual(result.commits[0].files.length, 1);
    assert.ok(
      result.commits[0].files[0].patch.includes('-console.log("old");'),
    );
    assert.ok(
      result.commits[0].files[0].patch.includes('+console.log("new");'),
    );
    assert.strictEqual(getCommits.mock.callCount(), 1);
    assert.strictEqual(getChanges.mock.callCount(), 1);
    assert.deepStrictEqual(getChanges.mock.calls[0]?.arguments, [
      '123',
      'r',
      'p',
    ]);
  });

  void it('should return empty commits when no valid commitIds exist', async () => {
    const getCommits = mock.fn(() =>
      Promise.resolve([
        { comment: 'Missing id' },
        { commitId: '', comment: 'Empty id' },
      ]),
    );
    const getChanges = mock.fn(() => Promise.resolve({ changes: [] }));
    const getBlobContent = mock.fn(() => Readable.from(['']));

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

    assert.deepStrictEqual(result, { commits: [] });
    assert.strictEqual(getChanges.mock.callCount(), 0);
    assert.strictEqual(getBlobContent.mock.callCount(), 0);
  });

  void it('should skip commits without commitId and preserve order under out-of-order responses', async () => {
    const mockCommits = [
      { commitId: 'c1', comment: 'First' },
      { comment: 'No ID' },
      { commitId: 'c2', comment: 'Second' },
      { commitId: '', comment: 'Empty ID' },
      { commitId: 'c3', comment: 'Third' },
      { commitId: 'c4', comment: 'Fourth' },
      { commitId: 'c5', comment: 'Fifth' },
      { commitId: 'c6', comment: 'Sixth' },
    ];

    const delaysMs: Record<string, number> = {
      c1: 50,
      c2: 10,
      c3: 40,
      c4: 5,
      c5: 30,
      c6: 1,
    };

    const getChanges = mock.fn(async (commitId: string) => {
      await delay(delaysMs[commitId] ?? 0);
      return {
        changes: [
          {
            item: {
              path: `/${commitId}.ts`,
              objectId: `${commitId}-new`,
              originalObjectId: `${commitId}-old`,
            },
            originalPath: `/${commitId}.ts`,
          },
        ],
      };
    });

    const getBlobContent = mock.fn((_repo: string, objectId: string) =>
      Readable.from([`content:${objectId}\n`]),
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
      ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
    );
    assert.deepStrictEqual(
      result.commits.map((c) => c.files[0]?.path),
      ['/c1.ts', '/c2.ts', '/c3.ts', '/c4.ts', '/c5.ts', '/c6.ts'],
    );
    assert.strictEqual(getChanges.mock.callCount(), 6);
  });

  void it('should bound commit hydration and aggregate nested blob concurrency', async () => {
    const commitCount = 8;
    const filesPerCommit = 4;
    const mockCommits = Array.from({ length: commitCount }, (_, i) => ({
      commitId: `c${i + 1}`,
      comment: `Commit ${i + 1}`,
    }));

    let inFlightChanges = 0;
    let maxInFlightChanges = 0;
    let inFlightBlobs = 0;
    let maxInFlightBlobs = 0;

    const getChanges = mock.fn(async (commitId: string) => {
      inFlightChanges += 1;
      maxInFlightChanges = Math.max(maxInFlightChanges, inFlightChanges);
      try {
        await delay(15);
        return {
          changes: Array.from({ length: filesPerCommit }, (_, f) => ({
            item: {
              path: `/${commitId}-f${f}.ts`,
              objectId: `${commitId}-f${f}-new`,
              originalObjectId: `${commitId}-f${f}-old`,
            },
            originalPath: `/${commitId}-f${f}.ts`,
          })),
        };
      } finally {
        inFlightChanges -= 1;
      }
    });

    const getBlobContent = mock.fn(async (_repo: string, objectId: string) => {
      inFlightBlobs += 1;
      maxInFlightBlobs = Math.max(maxInFlightBlobs, inFlightBlobs);
      try {
        await delay(10);
        return Readable.from([`blob:${objectId}\n`]);
      } finally {
        inFlightBlobs -= 1;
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
    });

    assert.strictEqual(result.commits.length, commitCount);
    assert.ok(
      maxInFlightChanges > 1,
      `Expected concurrent commit hydration, got maxInFlightChanges=${maxInFlightChanges}`,
    );
    assert.ok(
      maxInFlightChanges <= COMMIT_HYDRATION_CONCURRENCY,
      `Expected maxInFlightChanges <= ${COMMIT_HYDRATION_CONCURRENCY}, got ${maxInFlightChanges}`,
    );
    // Each diff worker fetches at most 2 blobs in parallel (old + new).
    const maxAllowedBlobs = BLOB_FETCH_CONCURRENCY * 2;
    assert.ok(
      maxInFlightBlobs <= maxAllowedBlobs,
      `Expected maxInFlightBlobs <= ${maxAllowedBlobs}, got ${maxInFlightBlobs}`,
    );
  });

  void it('should keep full BLOB_FETCH_CONCURRENCY for single-commit calls', async () => {
    const fileCount = BLOB_FETCH_CONCURRENCY + 2;
    let inFlightBlobs = 0;
    let maxInFlightBlobs = 0;

    const getChanges = mock.fn(() =>
      Promise.resolve({
        changes: Array.from({ length: fileCount }, (_, f) => ({
          item: {
            path: `/f${f}.ts`,
            objectId: `f${f}-new`,
          },
          originalPath: `/f${f}.ts`,
        })),
      }),
    );

    const getBlobContent = mock.fn(async (_repo: string, objectId: string) => {
      inFlightBlobs += 1;
      maxInFlightBlobs = Math.max(maxInFlightBlobs, inFlightBlobs);
      try {
        await delay(20);
        return Readable.from([`blob:${objectId}\n`]);
      } finally {
        inFlightBlobs -= 1;
      }
    });

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() =>
            Promise.resolve([{ commitId: 'solo', comment: 'Single commit' }]),
          ),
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
    assert.strictEqual(result.commits[0].files.length, fileCount);
    assert.strictEqual(maxInFlightBlobs, BLOB_FETCH_CONCURRENCY);
  });

  void it('should wrap generic errors and stop dispatching remaining commits', async () => {
    const mockCommits = Array.from({ length: 12 }, (_, i) => ({
      commitId: `c${i + 1}`,
      comment: `Commit ${i + 1}`,
    }));

    const startedCommits: string[] = [];
    const getChanges = mock.fn(async (commitId: string) => {
      startedCommits.push(commitId);
      if (commitId === 'c2') {
        throw new Error('upstream boom');
      }
      await delay(20);
      return { changes: [] };
    });

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve(mockCommits)),
          getChanges,
          getBlobContent: mock.fn(() => Readable.from([''])),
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
      /Failed to list commits: upstream boom/,
    );

    assert.ok(
      startedCommits.length < mockCommits.length,
      `Expected remaining commits to be aborted, started ${startedCommits.length}/${mockCommits.length}`,
    );
  });

  void it('should rethrow AzureDevOpsError without wrapping', async () => {
    const adoError = new AzureDevOpsError('Access denied');
    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() =>
            Promise.resolve([{ commitId: 'c1', comment: 'First' }]),
          ),
          getChanges: mock.fn(() => Promise.reject(adoError)),
          getBlobContent: mock.fn(() => Readable.from([''])),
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
  });

  void it('should hydrate multiple commits significantly faster than serial execution', async () => {
    const commitCount = 8;
    const perCommitDelayMs = 30;
    const serialBaselineMs = commitCount * perCommitDelayMs;
    const mockCommits = Array.from({ length: commitCount }, (_, i) => ({
      commitId: `c${i + 1}`,
      comment: `Commit ${i + 1}`,
    }));

    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getCommits: mock.fn(() => Promise.resolve(mockCommits)),
          getChanges: mock.fn(async (commitId: string) => {
            await delay(perCommitDelayMs);
            return {
              changes: [
                {
                  item: {
                    path: `/${commitId}.ts`,
                    objectId: `${commitId}-new`,
                  },
                  originalPath: `/${commitId}.ts`,
                },
              ],
            };
          }),
          getBlobContent: mock.fn((_repo: string, objectId: string) =>
            Readable.from([`line:${objectId}\n`]),
          ),
        }),
      ),
    };

    const start = performance.now();
    const result = await listCommits(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
    });
    const elapsedMs = performance.now() - start;

    assert.strictEqual(result.commits.length, commitCount);
    // With concurrency=4 and 8 commits of 30ms each, expected wall time is ~60ms vs 240ms serial.
    assert.ok(
      elapsedMs < serialBaselineMs * 0.75,
      `Expected concurrent hydration (${elapsedMs.toFixed(1)}ms) to be faster than serial baseline (${serialBaselineMs}ms)`,
    );
  });
});
