import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { GitObjectType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type { GitItem } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  buildRepositoryTree,
  normalizeScopePath,
  stripBranchRefPrefix,
} from './tree-builder.ts';

void describe('get-repository-tree tree-builder unit', () => {
  void describe('normalizeScopePath', () => {
    const cases: Array<[string | undefined, string]> = [
      [undefined, '/'],
      ['', '/'],
      ['   ', '/'],
      ['/', '/'],
      ['///', '/'],
      ['\\', '/'],
      ['\\\\\\', '/'],
      ['src', '/src'],
      ['/src', '/src'],
      ['/src/', '/src'],
      ['src/', '/src'],
      ['//src//utils/', '/src/utils'],
      ['src\\utils\\', '/src/utils'],
      ['  \\src\\utils//nested/  ', '/src/utils/nested'],
    ];

    for (const [input, expected] of cases) {
      void test(`normalizes ${JSON.stringify(input)} to ${JSON.stringify(expected)}`, () => {
        assert.strictEqual(normalizeScopePath(input), expected);
      });
    }
  });

  void describe('stripBranchRefPrefix', () => {
    void test('strips leading refs/heads/ prefix only', () => {
      assert.strictEqual(stripBranchRefPrefix('refs/heads/main'), 'main');
      assert.strictEqual(
        stripBranchRefPrefix('refs/heads/feature/nested/branch'),
        'feature/nested/branch',
      );
      assert.strictEqual(stripBranchRefPrefix('main'), 'main');
      assert.strictEqual(
        stripBranchRefPrefix('refs/tags/v1.0.0'),
        'refs/tags/v1.0.0',
      );
      assert.strictEqual(
        stripBranchRefPrefix('feature/refs/heads/keep'),
        'feature/refs/heads/keep',
      );
    });
  });

  void describe('buildRepositoryTree', () => {
    void test('builds full tree from root and skips root item, empty paths, relative paths, and Bad objects', () => {
      const items: GitItem[] = [
        { path: '/', isFolder: true },
        { path: '', isFolder: false },
        { isFolder: false },
        { path: 'no-leading-slash.ts', isFolder: false },
        { path: '/bad.ts', isFolder: false, gitObjectType: GitObjectType.Bad },
        { path: '/README.md', isFolder: false },
        { path: '/src', isFolder: true },
        { path: '/src/index.ts', isFolder: false },
        { path: '/src/utils', isFolder: true },
        { path: '/src/utils/helper.ts', isFolder: false },
      ];

      const result = buildRepositoryTree({
        repositoryName: 'demo-repo',
        rootPath: '/',
        items,
      });

      assert.deepStrictEqual(result, {
        name: 'demo-repo',
        tree: [
          { name: 'README.md', path: '/README.md', isFolder: false, level: 1 },
          { name: 'src', path: '/src', isFolder: true, level: 1 },
          {
            name: 'index.ts',
            path: '/src/index.ts',
            isFolder: false,
            level: 2,
          },
          { name: 'utils', path: '/src/utils', isFolder: true, level: 2 },
          {
            name: 'helper.ts',
            path: '/src/utils/helper.ts',
            isFolder: false,
            level: 3,
          },
        ],
        stats: { directories: 2, files: 3 },
      });
    });

    void test('prevents prefix collisions and skips trailing-slash root duplicates when scoped', () => {
      const items: GitItem[] = [
        { path: '/src', isFolder: true },
        { path: '/src/', isFolder: true },
        { path: '/src-other/a.ts', isFolder: false },
        { path: '/other/b.ts', isFolder: false },
        { path: '/src/index.ts', isFolder: false },
        { path: '/src/utils', isFolder: true },
        { path: '/src/utils/helper.ts', isFolder: false },
      ];

      const result = buildRepositoryTree({
        repositoryName: 'demo-repo',
        rootPath: '//src//',
        items,
      });

      assert.deepStrictEqual(result, {
        name: 'demo-repo',
        tree: [
          {
            name: 'index.ts',
            path: '/src/index.ts',
            isFolder: false,
            level: 1,
          },
          { name: 'utils', path: '/src/utils', isFolder: true, level: 1 },
          {
            name: 'helper.ts',
            path: '/src/utils/helper.ts',
            isFolder: false,
            level: 2,
          },
        ],
        stats: { directories: 1, files: 2 },
      });
    });

    void test('applies depth 0, undefined, 1, and 2 correctly', () => {
      const items: GitItem[] = [
        { path: '/src', isFolder: true },
        { path: '/src/a.ts', isFolder: false },
        { path: '/src/sub', isFolder: true },
        { path: '/src/sub/b.ts', isFolder: false },
        { path: '/src/sub/deep', isFolder: true },
        { path: '/src/sub/deep/c.ts', isFolder: false },
      ];

      const unlimitedUndefined = buildRepositoryTree({
        repositoryName: 'repo',
        rootPath: '/src',
        items,
      });
      const unlimitedZero = buildRepositoryTree({
        repositoryName: 'repo',
        rootPath: '/src',
        items,
        depth: 0,
      });
      const depthOne = buildRepositoryTree({
        repositoryName: 'repo',
        rootPath: '/src',
        items,
        depth: 1,
      });
      const depthTwo = buildRepositoryTree({
        repositoryName: 'repo',
        rootPath: '/src',
        items,
        depth: 2,
      });

      assert.strictEqual(unlimitedUndefined.tree.length, 5);
      assert.deepStrictEqual(unlimitedZero, unlimitedUndefined);
      assert.deepStrictEqual(
        depthOne.tree.map((i) => [i.name, i.level]),
        [
          ['a.ts', 1],
          ['sub', 1],
        ],
      );
      assert.deepStrictEqual(depthOne.stats, { directories: 1, files: 1 });
      assert.deepStrictEqual(
        depthTwo.tree.map((i) => [i.name, i.level]),
        [
          ['a.ts', 1],
          ['sub', 1],
          ['b.ts', 2],
          ['deep', 2],
        ],
      );
      assert.deepStrictEqual(depthTwo.stats, { directories: 2, files: 2 });
    });

    void test('handles null, undefined, and empty items arrays', () => {
      for (const items of [null, undefined, []] as const) {
        const result = buildRepositoryTree({
          repositoryName: 'empty-repo',
          rootPath: '/',
          items,
        });
        assert.deepStrictEqual(result, {
          name: 'empty-repo',
          tree: [],
          stats: { directories: 0, files: 0 },
        });
      }
    });
  });
});
