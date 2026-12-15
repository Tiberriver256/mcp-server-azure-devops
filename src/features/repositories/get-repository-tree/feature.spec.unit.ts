import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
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
});
