import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeAdoFolderPath,
  normalizeGitBranchName,
  normalizeGitBranchPrefix,
  normalizeGitFullRef,
  normalizeGitRepoPath,
  normalizeOptionalGitFullRef,
  normalizeWikiPagePath,
  parseGitRepoPath,
} from './ado-identifiers.ts';

void describe('ado-identifiers unit tests', () => {
  void describe('normalizeGitRepoPath', () => {
    void it('normalizes root, whitespace, slashes, and backslashes', () => {
      const cases: ReadonlyArray<readonly [string | undefined, string]> = [
        [undefined, '/'],
        ['', '/'],
        ['   ', '/'],
        ['/', '/'],
        ['///', '/'],
        ['\\\\\\', '/'],
        ['src/file.ts', '/src/file.ts'],
        ['/src/file.ts', '/src/file.ts'],
        ['  //src///dir//file.ts  ', '/src/dir/file.ts'],
        ['src\\dir\\file.ts', '/src/dir/file.ts'],
        ['/src/dir/', '/src/dir'],
        ['src\\dir\\', '/src/dir'],
        ['! /', '/!'],
        ['a/ /', '/a'],
      ];
      for (const [input, expected] of cases) {
        assert.strictEqual(normalizeGitRepoPath(input), expected);
      }
    });
  });

  void describe('parseGitRepoPath', () => {
    void it('preserves trailing slash directory hint for non-root paths only', () => {
      assert.deepStrictEqual(parseGitRepoPath(undefined), {
        path: '/',
        hasTrailingSlash: false,
      });
      assert.deepStrictEqual(parseGitRepoPath('/'), {
        path: '/',
        hasTrailingSlash: false,
      });
      assert.deepStrictEqual(parseGitRepoPath('   ///   '), {
        path: '/',
        hasTrailingSlash: false,
      });
      assert.deepStrictEqual(parseGitRepoPath('/src/'), {
        path: '/src',
        hasTrailingSlash: true,
      });
      assert.deepStrictEqual(parseGitRepoPath('src\\'), {
        path: '/src',
        hasTrailingSlash: true,
      });
      assert.deepStrictEqual(parseGitRepoPath('  //src//dir///  '), {
        path: '/src/dir',
        hasTrailingSlash: true,
      });
      assert.deepStrictEqual(parseGitRepoPath('src\\file.ts'), {
        path: '/src/file.ts',
        hasTrailingSlash: false,
      });
      assert.deepStrictEqual(parseGitRepoPath('//src//file.ts'), {
        path: '/src/file.ts',
        hasTrailingSlash: false,
      });
    });
  });

  void describe('normalizeGitBranchName', () => {
    void it('strips leading refs/heads/ or heads/ case-insensitively once', () => {
      const cases: ReadonlyArray<readonly [string, string]> = [
        ['main', 'main'],
        ['  main  ', 'main'],
        ['refs/heads/main', 'main'],
        ['  REFS/HEADS/feature/x  ', 'feature/x'],
        ['heads/feature/x', 'feature/x'],
        ['HEADS/main', 'main'],
        ['refs/heads/refs/heads/x', 'refs/heads/x'],
        ['refs/tags/v1.0.0', 'refs/tags/v1.0.0'],
        ['feature/refs/heads/keep', 'feature/refs/heads/keep'],
        ['refs/heads/', ''],
        ['heads/', ''],
        ['   ', ''],
      ];
      for (const [input, expected] of cases) {
        assert.strictEqual(normalizeGitBranchName(input), expected);
      }
    });
  });

  void describe('normalizeGitFullRef and normalizeOptionalGitFullRef', () => {
    void it('normalizes bare branches, heads/ prefixes, and existing refs/ namespaces', () => {
      const cases: ReadonlyArray<readonly [string, string]> = [
        ['', ''],
        ['   ', ''],
        ['main', 'refs/heads/main'],
        ['  main  ', 'refs/heads/main'],
        ['/main', 'refs/heads/main'],
        ['heads/feature/x', 'refs/heads/feature/x'],
        ['HEADS/feature/x', 'refs/heads/feature/x'],
        ['refs/heads/main', 'refs/heads/main'],
        ['REFS/HEADS/feature/x', 'refs/heads/feature/x'],
        ['/refs/heads//feature//x', 'refs/heads/feature/x'],
        ['refs/tags/v1.0', 'refs/tags/v1.0'],
        ['REFS/tags/v1.0', 'refs/tags/v1.0'],
        ['refs/pull/42/merge', 'refs/pull/42/merge'],
        ['/', 'refs/heads/'],
        ['///', 'refs/heads/'],
        ['heads/', 'refs/heads/'],
      ];
      for (const [input, expected] of cases) {
        assert.strictEqual(normalizeGitFullRef(input), expected);
      }

      assert.strictEqual(normalizeOptionalGitFullRef(undefined), undefined);
      assert.strictEqual(normalizeOptionalGitFullRef(''), undefined);
      assert.strictEqual(normalizeOptionalGitFullRef('   '), undefined);
      assert.strictEqual(
        normalizeOptionalGitFullRef('main'),
        'refs/heads/main',
      );
      assert.strictEqual(
        normalizeOptionalGitFullRef('refs/tags/v1'),
        'refs/tags/v1',
      );
    });
  });

  void describe('normalizeGitBranchPrefix', () => {
    void it('normalizes branch filter prefixes without doubling heads/ or refs/heads/', () => {
      const cases: ReadonlyArray<readonly [string | undefined, string]> = [
        [undefined, 'heads/'],
        ['', 'heads/'],
        ['   ', 'heads/'],
        ['feature/', 'heads/feature/'],
        ['heads/feature/', 'heads/feature/'],
        ['refs/heads/feature/', 'heads/feature/'],
        ['  REFS/HEADS/feature/x  ', 'heads/feature/x'],
        ['heads/', 'heads/'],
        ['refs/heads/', 'heads/'],
        ['heads/heads/feature/', 'heads/feature/'],
        ['refs/heads/refs/heads/feature/', 'heads/feature/'],
        ['/feature\\sub/', 'heads/feature/sub/'],
      ];
      for (const [input, expected] of cases) {
        assert.strictEqual(normalizeGitBranchPrefix(input), expected);
      }
    });
  });

  void describe('normalizeWikiPagePath', () => {
    void it('normalizes wiki paths identically to canonical slash paths', () => {
      assert.strictEqual(normalizeWikiPagePath(undefined), '/');
      assert.strictEqual(normalizeWikiPagePath(' /Page/ '), '/Page');
      assert.strictEqual(
        normalizeWikiPagePath('Parent\\Child\\'),
        '/Parent/Child',
      );
      assert.strictEqual(
        normalizeWikiPagePath('  //Über//Spaced Page/  '),
        '/Über/Spaced Page',
      );
    });
  });

  void describe('normalizeAdoFolderPath', () => {
    void it('normalizes Azure DevOps folder paths to backslash-rooted form', () => {
      const cases: ReadonlyArray<readonly [string | undefined, string]> = [
        [undefined, '\\'],
        ['', '\\'],
        ['   ', '\\'],
        ['/', '\\'],
        ['\\', '\\'],
        ['Team', '\\Team'],
        ['Team/Sub', '\\Team\\Sub'],
        ['//Team///Sub/', '\\Team\\Sub'],
        ['  \\Team\\\\Sub\\  ', '\\Team\\Sub'],
        ['! /', '\\!'],
        ['Team/ /', '\\Team'],
      ];
      for (const [input, expected] of cases) {
        assert.strictEqual(normalizeAdoFolderPath(input), expected);
      }
    });
  });
});
