import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { Readable } from 'stream';
import type { WebApi } from 'azure-devops-node-api';
import { createTwoFilesPatch } from 'diff';
import { VersionControlChangeType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  applyLiteralSearchReplace,
  createCommit,
  HEAD_FILE_FETCH_CONCURRENCY,
  normalizeGitDiffPath,
} from './feature.ts';
import {
  collectRequiredHeadFetches,
  parseCommitChange,
} from './commit-staging.ts';
import { CreateCommitSchema } from '../schemas.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';

void describe('createCommit unit', () => {
  void test('creates push with Edit and Add changes from unified patches', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent: mock.fn(() =>
            Promise.resolve(Readable.from(['console.log("hello");\n'])),
          ),
          createPush,
        }),
      ),
    } as unknown as WebApi;

    await createCommit(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      commitMessage: 'msg',
      changes: [
        {
          path: '/file.ts',
          patch: createTwoFilesPatch(
            '/file.ts',
            '/file.ts',
            'console.log("hello");\n',
            'console.log("world");\n',
          ),
        },
        {
          path: '/new.txt',
          patch: createTwoFilesPatch('/dev/null', '/new.txt', '', 'hi\n'),
        },
      ],
    });

    const payload = createPush.mock.calls[0]?.arguments[0];
    assert.strictEqual(payload.commits[0].changes.length, 2);
    assert.strictEqual(
      payload.commits[0].changes[0].changeType,
      VersionControlChangeType.Edit,
    );
    assert.strictEqual(
      payload.commits[0].changes[1].changeType,
      VersionControlChangeType.Add,
    );
  });

  void test('creates Delete change when patch removes a file', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent: mock.fn(() =>
            Promise.resolve(Readable.from(['goodbye\n'])),
          ),
          createPush,
        }),
      ),
    } as unknown as WebApi;

    await createCommit(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      commitMessage: 'msg',
      changes: [
        {
          patch: createTwoFilesPatch('/old.txt', '/dev/null', 'goodbye\n', ''),
        },
      ],
    });

    const change = createPush.mock.calls[0]?.arguments[0].commits[0].changes[0];
    assert.strictEqual(change.changeType, VersionControlChangeType.Delete);
    assert.deepStrictEqual(change.item, { path: '/old.txt' });
    assert.strictEqual(change.newContent, undefined);
  });

  void test('uses single-fetch fast path for search/replace and treats replacement literally', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn(() =>
      Readable.from(['const price = "OLD";\nconsole.log(price);\n']),
    );
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent,
          createPush,
        }),
      ),
    } as unknown as WebApi;

    await createCommit(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      commitMessage: 'msg',
      changes: [
        {
          path: '/file.ts',
          search: '"OLD"',
          replace: '"$& $$ $1"',
        },
      ],
    });

    // Fast path must fetch file content only once (not twice via diff round-trip)
    assert.strictEqual(getItemContent.mock.callCount(), 1);
    const change = createPush.mock.calls[0]?.arguments[0].commits[0].changes[0];
    assert.strictEqual(change.changeType, VersionControlChangeType.Edit);
    assert.strictEqual(
      change.newContent?.content,
      'const price = "$& $$ $1";\nconsole.log(price);\n',
    );
  });

  void test('throws when patch or search snippet does not match', async () => {
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent: mock.fn(() => Readable.from(['const x = 1;\n'])),
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        createCommit(mockConnection, {
          projectId: 'p',
          repositoryId: 'r',
          branchName: 'main',
          commitMessage: 'msg',
          changes: [{ path: '/file.ts', search: 'MISSING', replace: 'x' }],
        }),
      AzureDevOpsError,
    );

    await assert.rejects(
      () =>
        createCommit(mockConnection, {
          projectId: 'p',
          repositoryId: 'r',
          branchName: 'main',
          commitMessage: 'msg',
          changes: [
            {
              path: '/file.ts',
              patch: createTwoFilesPatch(
                '/file.ts',
                '/file.ts',
                'nope\n',
                'yes\n',
              ),
            },
          ],
        }),
      AzureDevOpsError,
    );
  });

  void test('normalizeGitDiffPath strips only a single git a/ or b/ prefix and preserves nested a/b/ dirs', () => {
    assert.strictEqual(normalizeGitDiffPath('a/src/app.ts'), 'src/app.ts');
    assert.strictEqual(normalizeGitDiffPath('b/a/b/file.ts'), 'a/b/file.ts');
    assert.strictEqual(normalizeGitDiffPath('/a/b/file.ts'), '/a/b/file.ts');
    assert.strictEqual(
      applyLiteralSearchReplace('hello world', 'world', '$&!', '/file.ts'),
      'hello $&!',
    );
  });

  void test('CreateCommitSchema and createCommit accept empty-string replace to delete matched text', async () => {
    const parsed = CreateCommitSchema.parse({
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      commitMessage: 'remove debug log',
      changes: [
        {
          path: '/file.ts',
          search: 'console.log("debug");\n',
          replace: '',
        },
      ],
    });

    assert.strictEqual(parsed.changes[0]?.replace, '');

    assert.strictEqual(
      CreateCommitSchema.safeParse({
        repositoryId: 'r',
        branchName: 'main',
        commitMessage: 'missing replace',
        changes: [{ path: '/file.ts', search: 'foo' }],
      }).success,
      false,
    );
    assert.strictEqual(
      CreateCommitSchema.safeParse({
        repositoryId: 'r',
        branchName: 'main',
        commitMessage: 'empty search',
        changes: [{ path: '/file.ts', search: '', replace: 'foo' }],
      }).success,
      false,
    );

    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent: mock.fn(() =>
            Promise.resolve(
              Readable.from(['console.log("debug");\nexport const a = 1;\n']),
            ),
          ),
          createPush,
        }),
      ),
    } as unknown as WebApi;

    await createCommit(mockConnection, {
      ...parsed,
      projectId: 'p',
    });

    assert.strictEqual(createPush.mock.calls.length, 1);
    const pushArg = createPush.mock.calls[0]?.arguments[0];
    assert.strictEqual(
      pushArg.commits[0].changes[0].changeType,
      VersionControlChangeType.Edit,
    );
    assert.strictEqual(
      pushArg.commits[0].changes[0].newContent.content,
      'export const a = 1;\n',
    );
  });

  void test('collectRequiredHeadFetches deduplicates normalized paths and skips pure add patches', () => {
    const parsedChanges = [
      parseCommitChange({
        path: '/src/a.ts',
        search: 'old',
        replace: 'new',
      }),
      parseCommitChange({
        path: 'src/a.ts',
        patch: createTwoFilesPatch('src/a.ts', 'src/a.ts', 'new\n', 'newer\n'),
      }),
      parseCommitChange({
        path: '/src/new.ts',
        patch: createTwoFilesPatch('/dev/null', '/src/new.ts', '', 'init\n'),
      }),
      parseCommitChange({
        path: 'src/new.ts',
        search: 'init',
        replace: 'updated',
      }),
      parseCommitChange({
        path: '/src/edit.ts',
        patch: createTwoFilesPatch(
          'a/src/edit.ts',
          'b/src/edit.ts',
          'x\n',
          'y\n',
        ),
      }),
    ];

    const plan = collectRequiredHeadFetches(parsedChanges);
    assert.deepStrictEqual(plan, [
      { key: 'src/a.ts', path: '/src/a.ts', allowMissing: true },
      { key: 'src/edit.ts', path: 'src/edit.ts', allowMissing: false },
    ]);
  });

  void test('prefetches 12 unique head files with bounded concurrency, batched speedup, and preserved order', async () => {
    const fileCount = 12;
    const delayMs = 30;
    let inFlight = 0;
    let maxInFlight = 0;

    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn(
      async (_repoId: string, pathToFetch: string) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await delay(delayMs);
          return Readable.from([`// ${pathToFetch}\nconst v = "OLD";\n`]);
        } finally {
          inFlight -= 1;
        }
      },
    );
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent,
          createPush,
        }),
      ),
    } as unknown as WebApi;

    const changes = Array.from({ length: fileCount }, (_, i) => {
      const filePath = `/src/file-${String(i).padStart(2, '0')}.ts`;
      return {
        path: filePath,
        search: '"OLD"',
        replace: `"NEW_${i}"`,
      };
    });

    const startMs = performance.now();
    await createCommit(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      commitMessage: 'batch edit 12 files',
      changes,
    });
    const elapsedMs = performance.now() - startMs;

    assert.strictEqual(getItemContent.mock.callCount(), fileCount);
    assert.strictEqual(maxInFlight, HEAD_FILE_FETCH_CONCURRENCY);
    // Serial execution would take >= 12 * 30ms = 360ms; 2 batches of 6 take ~60ms
    assert.ok(
      elapsedMs < fileCount * delayMs * 0.7,
      `Expected batched prefetch (< ${fileCount * delayMs * 0.7}ms), took ${elapsedMs.toFixed(1)}ms`,
    );

    const pushedChanges = createPush.mock.calls[0]?.arguments[0].commits[0]
      .changes as Array<{
      changeType: number;
      item: { path: string };
      newContent?: { content: string };
    }>;
    assert.strictEqual(pushedChanges.length, fileCount);
    for (let i = 0; i < fileCount; i++) {
      const expectedPath = `/src/file-${String(i).padStart(2, '0')}.ts`;
      assert.strictEqual(pushedChanges[i].item.path, expectedPath);
      assert.strictEqual(
        pushedChanges[i].changeType,
        VersionControlChangeType.Edit,
      );
      assert.strictEqual(
        pushedChanges[i].newContent?.content,
        `// ${expectedPath}\nconst v = "NEW_${i}";\n`,
      );
    }
  });

  void test('fetches only once for repeated edits across /src/a.ts and src/a.ts', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn(() =>
      Promise.resolve(Readable.from(['const a = 1;\nconst b = 2;\n'])),
    );
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent,
          createPush,
        }),
      ),
    } as unknown as WebApi;

    await createCommit(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      commitMessage: 'normalized path dedup',
      changes: [
        { path: '/src/a.ts', search: 'const a = 1;', replace: 'const a = 10;' },
        { path: 'src/a.ts', search: 'const b = 2;', replace: 'const b = 20;' },
      ],
    });

    assert.strictEqual(getItemContent.mock.callCount(), 1);
    const pushedChanges =
      createPush.mock.calls[0]?.arguments[0].commits[0].changes;
    assert.strictEqual(pushedChanges.length, 1);
    assert.strictEqual(pushedChanges[0].item.path, '/src/a.ts');
    assert.strictEqual(
      pushedChanges[0].newContent.content,
      'const a = 10;\nconst b = 20;\n',
    );
  });

  void test('add followed by edit on one path never fetches from branch head', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn(() =>
      Promise.reject(new Error('should not fetch head for added file')),
    );
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent,
          createPush,
        }),
      ),
    } as unknown as WebApi;

    await createCommit(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      commitMessage: 'add then edit',
      changes: [
        {
          path: '/src/created.ts',
          patch: createTwoFilesPatch(
            '/dev/null',
            '/src/created.ts',
            '',
            'export const v = 1;\n',
          ),
        },
        {
          path: 'src/created.ts',
          patch: createTwoFilesPatch(
            'a/src/created.ts',
            'b/src/created.ts',
            'export const v = 1;\n',
            'export const v = 2;\n',
          ),
        },
      ],
    });

    assert.strictEqual(getItemContent.mock.callCount(), 0);
    const pushedChanges =
      createPush.mock.calls[0]?.arguments[0].commits[0].changes;
    assert.strictEqual(pushedChanges.length, 1);
    assert.strictEqual(
      pushedChanges[0].changeType,
      VersionControlChangeType.Add,
    );
    assert.strictEqual(
      pushedChanges[0].newContent.content,
      'export const v = 2;\n',
    );
  });

  void test('allowMissing fallback treats missing head file as empty for search/replace', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn(() =>
      Promise.reject(new Error('TF401174: Item not found')),
    );
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent,
          createPush,
        }),
      ),
    } as unknown as WebApi;

    await createCommit(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      commitMessage: 'create via search/replace',
      changes: [{ path: '/new-file.ts', search: '', replace: 'hello\n' }],
    });

    assert.strictEqual(getItemContent.mock.callCount(), 1);
    const pushedChanges =
      createPush.mock.calls[0]?.arguments[0].commits[0].changes;
    assert.strictEqual(pushedChanges.length, 1);
    assert.strictEqual(
      pushedChanges[0].changeType,
      VersionControlChangeType.Add,
    );
    assert.strictEqual(pushedChanges[0].newContent.content, 'hello\n');
  });

  void test('propagates missing-file error for patch edit without launching remaining fetches or createPush', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn(
      async (_repoId: string, pathToFetch: string) => {
        if (pathToFetch === 'src/f0.ts') {
          throw new Error('404 Not Found');
        }
        await delay(40);
        return Readable.from(['old\n']);
      },
    );
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch: mock.fn(() =>
            Promise.resolve({ commit: { commitId: 'base' } }),
          ),
          getItemContent,
          createPush,
        }),
      ),
    } as unknown as WebApi;

    const changes = Array.from({ length: 10 }, (_, i) => ({
      path: `/src/f${i}.ts`,
      patch: createTwoFilesPatch(
        `a/src/f${i}.ts`,
        `b/src/f${i}.ts`,
        'old\n',
        'new\n',
      ),
    }));

    await assert.rejects(
      () =>
        createCommit(mockConnection, {
          projectId: 'p',
          repositoryId: 'r',
          branchName: 'main',
          commitMessage: 'missing head file',
          changes,
        }),
      /Failed to create commit: 404 Not Found/,
    );

    assert.strictEqual(createPush.mock.callCount(), 0);
    assert.ok(
      getItemContent.mock.callCount() <= HEAD_FILE_FETCH_CONCURRENCY,
      `Expected at most ${HEAD_FILE_FETCH_CONCURRENCY} fetches before abort, got ${getItemContent.mock.callCount()}`,
    );
  });

  void test('fails on malformed change input before any network I/O', async () => {
    const getBranch = mock.fn(() =>
      Promise.resolve({ commit: { commitId: 'base' } }),
    );
    const getItemContent = mock.fn(() =>
      Promise.resolve(Readable.from(['old\n'])),
    );
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getBranch,
          getItemContent,
          createPush,
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        createCommit(mockConnection, {
          projectId: 'p',
          repositoryId: 'r',
          branchName: 'main',
          commitMessage: 'malformed second change',
          changes: [
            { path: '/src/ok.ts', search: 'old', replace: 'new' },
            { path: '/src/bad.ts', patch: 'not a valid unified diff' },
          ],
        }),
      AzureDevOpsError,
    );

    assert.strictEqual(getBranch.mock.callCount(), 0);
    assert.strictEqual(getItemContent.mock.callCount(), 0);
    assert.strictEqual(createPush.mock.callCount(), 0);
  });
});
