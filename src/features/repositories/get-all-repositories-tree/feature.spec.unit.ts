import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { Mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  GitObjectType,
  VersionControlRecursionType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import {
  getAllRepositoriesTree,
  formatRepositoryTree,
  MAX_CONCURRENT_GIT_REQUESTS,
} from './feature.ts';
import type { RepositoryTreeItem } from '../types.ts';

void describe('getAllRepositoriesTree', () => {
  const mockRepos = [
    { id: 'repo1-id', name: 'repo1', defaultBranch: 'refs/heads/main' },
    { id: 'repo2-id', name: 'repo2', defaultBranch: 'refs/heads/master' },
    { id: 'repo3-id', name: 'repo3-api', defaultBranch: null },
  ];

  const mockRepo1RootItems = [
    { path: '/', gitObjectType: GitObjectType.Tree },
    { path: '/README.md', isFolder: false, gitObjectType: GitObjectType.Blob },
    { path: '/src', isFolder: true, gitObjectType: GitObjectType.Tree },
    {
      path: '/package.json',
      isFolder: false,
      gitObjectType: GitObjectType.Blob,
    },
  ];

  const mockRepo1SrcItems = [
    { path: '/src', isFolder: true, gitObjectType: GitObjectType.Tree },
    {
      path: '/src/index.ts',
      isFolder: false,
      gitObjectType: GitObjectType.Blob,
    },
    { path: '/src/utils', isFolder: true, gitObjectType: GitObjectType.Tree },
  ];

  const mockRepo1FullItems = [
    ...mockRepo1RootItems,
    {
      path: '/src/index.ts',
      isFolder: false,
      gitObjectType: GitObjectType.Blob,
    },
    { path: '/src/utils', isFolder: true, gitObjectType: GitObjectType.Tree },
    {
      path: '/src/utils/helper.ts',
      isFolder: false,
      gitObjectType: GitObjectType.Blob,
    },
  ];

  const mockRepo2RootItems = [
    { path: '/', gitObjectType: GitObjectType.Tree },
    { path: '/data.json', isFolder: false, gitObjectType: GitObjectType.Blob },
  ];

  let mockConnection: WebApi;
  let mockGitApi: {
    getRepositories: Mock<(projectId?: string) => Promise<typeof mockRepos>>;
    getItems: Mock<
      (
        repoId: string,
        projectId: string,
        itemPath: string,
        recursionLevel: VersionControlRecursionType,
        ...rest: unknown[]
      ) => Promise<unknown[]>
    >;
  };

  beforeEach(() => {
    mockGitApi = {
      getRepositories: mock.fn((_projectId?: string) =>
        Promise.resolve(mockRepos),
      ),
      getItems: mock.fn(
        (
          repoId: string,
          _projectId: string,
          itemPath: string,
          recursionLevel: VersionControlRecursionType,
          ..._rest: unknown[]
        ): Promise<unknown[]> => {
          if (repoId === 'repo1-id') {
            if (recursionLevel === VersionControlRecursionType.Full) {
              return Promise.resolve(mockRepo1FullItems);
            }
            if (itemPath === '/') {
              return Promise.resolve(mockRepo1RootItems);
            }
            if (itemPath === '/src') {
              return Promise.resolve(mockRepo1SrcItems);
            }
          } else if (repoId === 'repo2-id') {
            return Promise.resolve(mockRepo2RootItems);
          }
          return Promise.resolve([]);
        },
      ),
    };

    mockConnection = {
      getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
    } as unknown as WebApi;
  });

  afterEach(() => {
    mock.restoreAll();
  });

  void it('builds limited-depth trees using OneLevel recursion and records missing default branch errors', async () => {
    const result = await getAllRepositoriesTree(mockConnection, {
      organizationId: 'testOrg',
      projectId: 'testProject',
      depth: 2,
    });

    assert.strictEqual(mockGitApi.getRepositories.mock.callCount(), 1);
    assert.deepStrictEqual(
      mockGitApi.getRepositories.mock.calls[0]?.arguments,
      ['testProject'],
    );
    assert.strictEqual(result.repositories.length, 3);

    const repo1 = result.repositories.find((r) => r.name === 'repo1');
    assert.deepStrictEqual(
      repo1?.tree.map((i) => i.path),
      ['/src', '/package.json', '/README.md', '/src/utils', '/src/index.ts'],
    );
    assert.deepStrictEqual(repo1?.stats, { directories: 2, files: 3 });

    const repo3 = result.repositories.find((r) => r.name === 'repo3-api');
    assert.ok(repo3?.error?.includes('No default branch found'));

    const repo1RootCall = mockGitApi.getItems.mock.calls.find(
      (call) =>
        call.arguments[0] === 'repo1-id' &&
        call.arguments[1] === 'testProject' &&
        call.arguments[2] === '/' &&
        call.arguments[3] === VersionControlRecursionType.OneLevel,
    );
    assert.ok(repo1RootCall);
    assert.strictEqual(repo1RootCall.arguments.length, 9);
    for (const arg of repo1RootCall.arguments.slice(4)) {
      assert.ok(arg !== null && arg !== undefined);
    }
  });

  void it('uses Full recursion when depth is 0 and captures all nesting levels', async () => {
    const result = await getAllRepositoriesTree(mockConnection, {
      organizationId: 'testOrg',
      projectId: 'testProject',
      depth: 0,
    });

    const repo1 = result.repositories.find((r) => r.name === 'repo1');
    assert.strictEqual(repo1?.tree.length, mockRepo1FullItems.length - 1);
    assert.strictEqual(
      repo1?.tree.some((item) => item.level === 3),
      true,
    );
    const repo1FullCall = mockGitApi.getItems.mock.calls.find(
      (call) =>
        call.arguments[0] === 'repo1-id' &&
        call.arguments[1] === 'testProject' &&
        call.arguments[2] === '/' &&
        call.arguments[3] === VersionControlRecursionType.Full,
    );
    assert.ok(repo1FullCall);
    assert.strictEqual(repo1FullCall.arguments.length, 9);
    for (const arg of repo1FullCall.arguments.slice(4)) {
      assert.ok(arg !== null && arg !== undefined);
    }
  });

  void it('filters repositories by positive and negated glob patterns', async () => {
    const matching = await getAllRepositoriesTree(mockConnection, {
      organizationId: 'testOrg',
      projectId: 'testProject',
      repositoryPattern: '*api*',
      depth: 1,
    });
    assert.deepStrictEqual(
      matching.repositories.map((r) => r.name),
      ['repo3-api'],
    );

    const negated = await getAllRepositoriesTree(mockConnection, {
      organizationId: 'testOrg',
      projectId: 'testProject',
      repositoryPattern: '!*api*',
      depth: 1,
    });
    assert.deepStrictEqual(
      negated.repositories.map((r) => r.name),
      ['repo1', 'repo2'],
    );
  });

  void it('formats repository tree with folders before files and accurate summary counts', () => {
    const treeItems: RepositoryTreeItem[] = [
      { name: 'README.md', path: '/README.md', isFolder: false, level: 1 },
      { name: 'src', path: '/src', isFolder: true, level: 1 },
      { name: 'index.ts', path: '/src/index.ts', isFolder: false, level: 2 },
    ];
    const formatted = formatRepositoryTree('test-repo', treeItems, {
      directories: 1,
      files: 2,
    });

    assert.strictEqual(
      formatted,
      [
        'test-repo/',
        '  |-- src/',
        '  |   `-- index.ts',
        '  `-- README.md',
        '1 directories, 2 files',
        '',
      ].join('\n'),
    );
  });

  void it('records per-repository API errors without failing the overall call', async () => {
    const stderrSpy = mock.method(process.stderr, 'write', () => true);
    try {
      mockGitApi.getItems.mock.mockImplementation(() =>
        Promise.reject(new Error('API error')),
      );

      const result = await getAllRepositoriesTree(mockConnection, {
        organizationId: 'testOrg',
        projectId: 'testProject',
        depth: 1,
      });

      assert.strictEqual(result.repositories.length, 3);
      assert.ok(
        result.repositories
          .find((r) => r.name === 'repo1')
          ?.error?.includes('API error'),
      );
    } finally {
      stderrSpy.mock.restore();
    }
  });

  for (const depth of [0, 2, 3]) {
    void it(`fans out repositories concurrently while capping peak gitApi.getItems concurrency at depth ${depth}`, async () => {
      const repoCount = 12;
      const manyRepos = Array.from({ length: repoCount }, (_, idx) => ({
        id: `repo-${idx}`,
        name: `repo-${idx}`,
        defaultBranch: 'refs/heads/main',
      }));

      let activeCalls = 0;
      let peakConcurrent = 0;
      let totalCalls = 0;

      const instrumentedGitApi = {
        getRepositories: mock.fn(() => Promise.resolve(manyRepos)),
        getItems: mock.fn(
          async (
            _repoId: string,
            _projectId: string,
            itemPath: string,
            recursionLevel: VersionControlRecursionType,
          ) => {
            activeCalls += 1;
            totalCalls += 1;
            if (activeCalls > peakConcurrent) {
              peakConcurrent = activeCalls;
            }
            try {
              await delay(10);
              if (recursionLevel === VersionControlRecursionType.Full) {
                return [
                  { path: '/', gitObjectType: GitObjectType.Tree },
                  {
                    path: '/src',
                    isFolder: true,
                    gitObjectType: GitObjectType.Tree,
                  },
                  {
                    path: '/src/a',
                    isFolder: true,
                    gitObjectType: GitObjectType.Tree,
                  },
                  {
                    path: '/src/a/file.ts',
                    isFolder: false,
                    gitObjectType: GitObjectType.Blob,
                  },
                ];
              }
              if (itemPath === '/') {
                return [
                  { path: '/', gitObjectType: GitObjectType.Tree },
                  {
                    path: '/dirA',
                    isFolder: true,
                    gitObjectType: GitObjectType.Tree,
                  },
                  {
                    path: '/dirB',
                    isFolder: true,
                    gitObjectType: GitObjectType.Tree,
                  },
                  {
                    path: '/dirC',
                    isFolder: true,
                    gitObjectType: GitObjectType.Tree,
                  },
                  {
                    path: '/README.md',
                    isFolder: false,
                    gitObjectType: GitObjectType.Blob,
                  },
                ];
              }
              if (
                itemPath === '/dirA' ||
                itemPath === '/dirB' ||
                itemPath === '/dirC'
              ) {
                return [
                  {
                    path: itemPath,
                    isFolder: true,
                    gitObjectType: GitObjectType.Tree,
                  },
                  {
                    path: `${itemPath}/sub1`,
                    isFolder: true,
                    gitObjectType: GitObjectType.Tree,
                  },
                  {
                    path: `${itemPath}/sub2`,
                    isFolder: true,
                    gitObjectType: GitObjectType.Tree,
                  },
                  {
                    path: `${itemPath}/index.ts`,
                    isFolder: false,
                    gitObjectType: GitObjectType.Blob,
                  },
                ];
              }
              return [
                {
                  path: itemPath,
                  isFolder: true,
                  gitObjectType: GitObjectType.Tree,
                },
                {
                  path: `${itemPath}/leaf.ts`,
                  isFolder: false,
                  gitObjectType: GitObjectType.Blob,
                },
              ];
            } finally {
              activeCalls -= 1;
            }
          },
        ),
      };

      const instrumentedConn = {
        getGitApi: mock.fn(() => Promise.resolve(instrumentedGitApi)),
      } as unknown as WebApi;

      const result = await getAllRepositoriesTree(instrumentedConn, {
        organizationId: 'testOrg',
        projectId: 'testProject',
        depth,
      });

      assert.strictEqual(result.repositories.length, repoCount);
      assert.strictEqual(activeCalls, 0);
      assert.ok(
        peakConcurrent > 1,
        `expected concurrent execution at depth ${depth}, got peakConcurrent=${peakConcurrent}`,
      );
      assert.ok(
        peakConcurrent <= MAX_CONCURRENT_GIT_REQUESTS,
        `expected peakConcurrent (${peakConcurrent}) <= ${MAX_CONCURRENT_GIT_REQUESTS} at depth ${depth}`,
      );
      if (depth === 0) {
        assert.strictEqual(totalCalls, repoCount);
      } else if (depth === 2) {
        assert.strictEqual(totalCalls, repoCount * 4);
      } else if (depth === 3) {
        assert.strictEqual(totalCalls, repoCount * 10);
        // Verify deterministic folder-before-file ordering at depth 3
        assert.deepStrictEqual(
          result.repositories[0]?.tree.map((i) => i.path),
          [
            '/dirA',
            '/dirB',
            '/dirC',
            '/README.md',
            '/dirA/sub1',
            '/dirA/sub2',
            '/dirA/index.ts',
            '/dirA/sub1/leaf.ts',
            '/dirA/sub2/leaf.ts',
            '/dirB/sub1',
            '/dirB/sub2',
            '/dirB/index.ts',
            '/dirB/sub1/leaf.ts',
            '/dirB/sub2/leaf.ts',
            '/dirC/sub1',
            '/dirC/sub2',
            '/dirC/index.ts',
            '/dirC/sub1/leaf.ts',
            '/dirC/sub2/leaf.ts',
          ],
        );
      }
    });
  }

  void it('preserves deterministic repository order and strictly monotonic progress when repositories finish out of order', async () => {
    const orderedRepos = [
      { id: 'slow-1', name: 'alpha', defaultBranch: 'refs/heads/main' },
      { id: 'med-2', name: 'beta', defaultBranch: 'refs/heads/main' },
      { id: 'fast-3', name: 'gamma', defaultBranch: 'refs/heads/main' },
      { id: 'fastest-4', name: 'delta', defaultBranch: 'refs/heads/main' },
      { id: 'instant-5', name: 'epsilon', defaultBranch: 'refs/heads/main' },
    ];
    const delaysMs: Record<string, number> = {
      'slow-1': 50,
      'med-2': 35,
      'fast-3': 20,
      'fastest-4': 10,
      'instant-5': 1,
    };

    const completionOrder: string[] = [];
    const progressEvents: Array<{
      progress: number;
      total?: number;
      message?: string;
    }> = [];

    const outOfOrderGitApi = {
      getRepositories: mock.fn(() => Promise.resolve(orderedRepos)),
      getItems: mock.fn(async (repoId: string) => {
        await delay(delaysMs[repoId] ?? 0);
        completionOrder.push(repoId);
        return [
          { path: '/', gitObjectType: GitObjectType.Tree },
          {
            path: `/${repoId}.txt`,
            isFolder: false,
            gitObjectType: GitObjectType.Blob,
          },
        ];
      }),
    };

    const outOfOrderConn = {
      getGitApi: mock.fn(() => Promise.resolve(outOfOrderGitApi)),
    } as unknown as WebApi;

    const result = await getAllRepositoriesTree(
      outOfOrderConn,
      {
        organizationId: 'testOrg',
        projectId: 'testProject',
        depth: 0,
      },
      {
        reportProgress: (progress, total, message) => {
          progressEvents.push({
            progress,
            ...(total !== undefined ? { total } : {}),
            ...(message !== undefined ? { message } : {}),
          });
          return Promise.resolve();
        },
      },
    );

    // Later repositories finished before earlier ones
    assert.notDeepStrictEqual(
      completionOrder,
      orderedRepos.map((r) => r.id),
    );

    // Output repository array preserves exact input order
    assert.deepStrictEqual(
      result.repositories.map((r) => r.name),
      ['alpha', 'beta', 'gamma', 'delta', 'epsilon'],
    );

    // Progress events are strictly monotonic 1..N
    assert.deepStrictEqual(
      progressEvents.map((e) => [e.progress, e.total]),
      [
        [1, 5],
        [2, 5],
        [3, 5],
        [4, 5],
        [5, 5],
      ],
    );
  });

  void it('aborts queued and in-flight requests cleanly with AzureDevOpsError', async () => {
    const ac = new AbortController();
    const manyRepos = Array.from({ length: 20 }, (_, idx) => ({
      id: `repo-${idx}`,
      name: `repo-${idx}`,
      defaultBranch: 'refs/heads/main',
    }));

    let callsStarted = 0;
    const abortGitApi = {
      getRepositories: mock.fn(() => Promise.resolve(manyRepos)),
      getItems: mock.fn(async () => {
        callsStarted += 1;
        await delay(15);
        if (callsStarted >= 3 && !ac.signal.aborted) {
          ac.abort();
        }
        return [{ path: '/', gitObjectType: GitObjectType.Tree }];
      }),
    };

    const abortConn = {
      getGitApi: mock.fn(() => Promise.resolve(abortGitApi)),
    } as unknown as WebApi;

    await assert.rejects(
      getAllRepositoriesTree(
        abortConn,
        {
          organizationId: 'testOrg',
          projectId: 'testProject',
          depth: 0,
        },
        { signal: ac.signal },
      ),
      AzureDevOpsError,
    );

    // Should have stopped well before scanning all 20 repositories
    assert.ok(
      callsStarted < manyRepos.length,
      `expected cancellation to stop before scanning all ${manyRepos.length} repos, got ${callsStarted}`,
    );
  });

  void it('scopes the concurrency limiter per invocation without shared global state', async () => {
    const repos = Array.from({ length: 5 }, (_, idx) => ({
      id: `repo-${idx}`,
      name: `repo-${idx}`,
      defaultBranch: 'refs/heads/main',
    }));

    let activeAcrossInvocations = 0;
    let peakAcrossInvocations = 0;

    const createConn = (): WebApi =>
      ({
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRepositories: mock.fn(() => Promise.resolve(repos)),
            getItems: mock.fn(async () => {
              activeAcrossInvocations += 1;
              if (activeAcrossInvocations > peakAcrossInvocations) {
                peakAcrossInvocations = activeAcrossInvocations;
              }
              try {
                await delay(25);
                return [{ path: '/', gitObjectType: GitObjectType.Tree }];
              } finally {
                activeAcrossInvocations -= 1;
              }
            }),
          }),
        ),
      }) as unknown as WebApi;

    await Promise.all([
      getAllRepositoriesTree(createConn(), {
        organizationId: 'testOrg',
        projectId: 'project-1',
        depth: 0,
      }),
      getAllRepositoriesTree(createConn(), {
        organizationId: 'testOrg',
        projectId: 'project-2',
        depth: 0,
      }),
    ]);

    // Each invocation fans out up to 5 repos; running two concurrently can exceed MAX_CONCURRENT_GIT_REQUESTS (8)
    assert.ok(
      peakAcrossInvocations > MAX_CONCURRENT_GIT_REQUESTS,
      `expected independent per-invocation limiters to allow > ${MAX_CONCURRENT_GIT_REQUESTS} combined concurrent calls, got ${peakAcrossInvocations}`,
    );
  });
});
