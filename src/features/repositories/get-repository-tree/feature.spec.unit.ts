import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import {
  GitVersionType,
  VersionControlRecursionType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { getRepositoryTree } from './feature.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';

void describe('getRepositoryTree unit', () => {
  void test('should build tree structure from root', async () => {
    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getRepository: mock.fn(() =>
            Promise.resolve({
              id: '1',
              name: 'test-repo',
              defaultBranch: 'refs/heads/main',
            }),
          ),
          getItems: mock.fn(() =>
            Promise.resolve([
              { path: '/', isFolder: true },
              { path: '/README.md', isFolder: false },
              { path: '/src', isFolder: true },
              { path: '/src/index.ts', isFolder: false },
            ]),
          ),
        }),
      ),
    };

    const result = await getRepositoryTree(mockConnection, {
      projectId: 'proj',
      repositoryId: '1',
    });

    assert.strictEqual(result.name, 'test-repo');
    assert.strictEqual(result.stats.files, 2);
    assert.strictEqual(result.stats.directories, 1);
    assert.strictEqual(result.tree.length, 3);
  });

  void test('should respect depth when provided', async () => {
    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getRepository: mock.fn(() =>
            Promise.resolve({
              id: '1',
              name: 'test-repo',
              defaultBranch: 'refs/heads/main',
            }),
          ),
          getItems: mock.fn(() =>
            Promise.resolve([
              { path: '/src', isFolder: true },
              { path: '/src/index.ts', isFolder: false },
              { path: '/src/utils', isFolder: true },
              { path: '/src/utils/helper.ts', isFolder: false },
            ]),
          ),
        }),
      ),
    };

    const result = await getRepositoryTree(mockConnection, {
      projectId: 'proj',
      repositoryId: '1',
      path: '/src',
      depth: 1,
    });

    assert.strictEqual(result.tree.length, 2);
    assert.strictEqual(result.stats.files, 1);
    assert.strictEqual(result.stats.directories, 1);
  });

  for (const path of ['src', '/src/', 'src/', '//src//']) {
    void test(`should treat path '${path}' like '/src'`, async () => {
      const getItems = mock.fn((..._args: unknown[]) =>
        Promise.resolve([
          { path: '/src', isFolder: true },
          { path: '/src/index.ts', isFolder: false },
          { path: '/src/utils', isFolder: true },
          { path: '/src/utils/helper.ts', isFolder: false },
        ]),
      );
      const mockConnection: any = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRepository: mock.fn(() =>
              Promise.resolve({
                id: '1',
                name: 'test-repo',
                defaultBranch: 'refs/heads/main',
              }),
            ),
            getItems,
          }),
        ),
      };

      const result = await getRepositoryTree(mockConnection, {
        projectId: 'proj',
        repositoryId: '1',
        path,
        depth: 1,
      });

      assert.deepStrictEqual(
        result.tree.map((item) => [item.name, item.level]),
        [
          ['index.ts', 1],
          ['utils', 1],
        ],
      );
      assert.strictEqual(result.stats.files, 1);
      assert.strictEqual(result.stats.directories, 1);
      assert.strictEqual(getItems.mock.calls[0]?.arguments[2], '/src');
    });
  }

  void test(`should normalize Windows path 'src\\\\utils\\\\' to '/src/utils'`, async () => {
    const getItems = mock.fn((..._args: unknown[]) =>
      Promise.resolve([
        { path: '/src/utils', isFolder: true },
        { path: '/src/utils/helper.ts', isFolder: false },
        { path: '/src/utils-other/ignored.ts', isFolder: false },
      ]),
    );
    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getRepository: mock.fn(() =>
            Promise.resolve({
              id: '1',
              name: 'test-repo',
              defaultBranch: 'refs/heads/main',
            }),
          ),
          getItems,
        }),
      ),
    };

    const result = await getRepositoryTree(mockConnection, {
      projectId: 'proj',
      repositoryId: '1',
      path: 'src\\utils\\',
    });

    assert.deepStrictEqual(
      result.tree.map((item) => [item.name, item.path, item.level]),
      [['helper.ts', '/src/utils/helper.ts', 1]],
    );
    assert.strictEqual(result.stats.files, 1);
    assert.strictEqual(result.stats.directories, 0);
    assert.strictEqual(getItems.mock.calls[0]?.arguments[2], '/src/utils');
  });

  void test('should throw AzureDevOpsError when repository not found', async () => {
    const mockConnection: any = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getRepository: mock.fn(() => Promise.resolve(null)),
        }),
      ),
    };

    await assert.rejects(
      () =>
        getRepositoryTree(mockConnection, {
          projectId: 'p',
          repositoryId: 'missing',
        }),
      AzureDevOpsError,
    );
  });

  const recursionLevelCases: Array<{
    label: string;
    depth: number | undefined;
    expectedRecursionLevel: VersionControlRecursionType;
  }> = [
    {
      label: 'depth: 1 uses OneLevel recursion',
      depth: 1,
      expectedRecursionLevel: VersionControlRecursionType.OneLevel,
    },
    {
      label: 'depth: 0 uses Full recursion',
      depth: 0,
      expectedRecursionLevel: VersionControlRecursionType.Full,
    },
    {
      label: 'omitted depth uses Full recursion',
      depth: undefined,
      expectedRecursionLevel: VersionControlRecursionType.Full,
    },
    {
      label: 'depth: 2 uses Full recursion',
      depth: 2,
      expectedRecursionLevel: VersionControlRecursionType.Full,
    },
  ];

  for (const { label, depth, expectedRecursionLevel } of recursionLevelCases) {
    void test(`should select exact recursionLevel (${label})`, async () => {
      const getItems = mock.fn((..._args: unknown[]) =>
        Promise.resolve([
          { path: '/', isFolder: true },
          { path: '/README.md', isFolder: false },
          { path: '/src', isFolder: true },
        ]),
      );
      const mockConnection: any = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRepository: mock.fn(() =>
              Promise.resolve({
                id: 'repo-123',
                name: 'test-repo',
                defaultBranch: 'refs/heads/main',
              }),
            ),
            getItems,
          }),
        ),
      };

      const options =
        depth === undefined
          ? { projectId: 'proj', repositoryId: 'repo-123' }
          : { projectId: 'proj', repositoryId: 'repo-123', depth };

      await getRepositoryTree(mockConnection, options);

      assert.strictEqual(getItems.mock.calls.length, 1);
      assert.deepStrictEqual(getItems.mock.calls[0]?.arguments, [
        'repo-123',
        'proj',
        '/',
        expectedRecursionLevel,
        true,
        false,
        false,
        false,
        {
          version: 'main',
          versionType: GitVersionType.Branch,
        },
      ]);
    });
  }

  for (const testCase of [
    {
      label: 'root path "/"',
      path: '/',
      expectedRootPath: '/',
      oneLevelItems: [
        { path: '/', isFolder: true },
        { path: '/README.md', isFolder: false },
        { path: '/src', isFolder: true },
      ],
      fullItems: [
        { path: '/', isFolder: true },
        { path: '/README.md', isFolder: false },
        { path: '/src', isFolder: true },
        { path: '/src/index.ts', isFolder: false },
        { path: '/src/utils', isFolder: true },
        { path: '/src/utils/helper.ts', isFolder: false },
      ],
    },
    {
      label: 'normalized subpath "src/"',
      path: 'src/',
      expectedRootPath: '/src',
      oneLevelItems: [
        { path: '/src', isFolder: true },
        { path: '/src/index.ts', isFolder: false },
        { path: '/src/utils', isFolder: true },
      ],
      fullItems: [
        { path: '/src', isFolder: true },
        { path: '/src/index.ts', isFolder: false },
        { path: '/src/utils', isFolder: true },
        { path: '/src/utils/helper.ts', isFolder: false },
      ],
    },
    {
      label: 'normalized Windows subpath "src\\\\utils\\\\"',
      path: 'src\\utils\\',
      expectedRootPath: '/src/utils',
      oneLevelItems: [
        { path: '/src/utils', isFolder: true },
        { path: '/src/utils/helper.ts', isFolder: false },
        { path: '/src/utils/nested', isFolder: true },
      ],
      fullItems: [
        { path: '/src/utils', isFolder: true },
        { path: '/src/utils/helper.ts', isFolder: false },
        { path: '/src/utils/nested', isFolder: true },
        { path: '/src/utils/nested/deep.ts', isFolder: false },
      ],
    },
  ]) {
    void test(`should return identical tree and stats for depth: 1 on ${testCase.label}`, async () => {
      const oneLevelGetItems = mock.fn((..._args: unknown[]) =>
        Promise.resolve(testCase.oneLevelItems),
      );
      const fullGetItems = mock.fn((..._args: unknown[]) =>
        Promise.resolve(testCase.fullItems),
      );

      const makeConnection = (getItems: typeof oneLevelGetItems): any => ({
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRepository: mock.fn(() =>
              Promise.resolve({
                id: '1',
                name: 'test-repo',
                defaultBranch: 'refs/heads/main',
              }),
            ),
            getItems,
          }),
        ),
      });

      const oneLevelResult = await getRepositoryTree(
        makeConnection(oneLevelGetItems),
        {
          projectId: 'proj',
          repositoryId: '1',
          path: testCase.path,
          depth: 1,
        },
      );
      const fullResult = await getRepositoryTree(makeConnection(fullGetItems), {
        projectId: 'proj',
        repositoryId: '1',
        path: testCase.path,
        depth: 1,
      });

      assert.strictEqual(
        oneLevelGetItems.mock.calls[0]?.arguments[2],
        testCase.expectedRootPath,
      );
      assert.strictEqual(
        oneLevelGetItems.mock.calls[0]?.arguments[3],
        VersionControlRecursionType.OneLevel,
      );
      assert.deepStrictEqual(oneLevelResult, fullResult);
    });
  }
});
