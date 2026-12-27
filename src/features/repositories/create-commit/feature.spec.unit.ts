import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import { Readable } from 'stream';
import type { WebApi } from 'azure-devops-node-api';
import { createTwoFilesPatch } from 'diff';
import { VersionControlChangeType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  HEAD_FETCH_CONCURRENCY,
  applyLiteralSearchReplace,
  createCommit,
  normalizeGitDiffPath,
} from './feature.ts';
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

  void test('fetches unique HEAD files concurrently up to HEAD_FETCH_CONCURRENCY without exceeding the cap', async () => {
    const fileCount = HEAD_FETCH_CONCURRENCY * 2;
    let inFlight = 0;
    let maxInFlight = 0;

    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn(async (_repoId: string, path: string) => {
      inFlight += 1;
      if (inFlight > maxInFlight) {
        maxInFlight = inFlight;
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 20);
      });
      inFlight -= 1;
      return Readable.from([`const val = "OLD_${path}";\n`]);
    });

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

    const changes = Array.from({ length: fileCount }, (_, i) => ({
      path: `/src/file-${i}.ts`,
      search: `"OLD_/src/file-${i}.ts"`,
      replace: `"NEW_${i}"`,
    }));

    await createCommit(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      branchName: 'main',
      commitMessage: 'concurrent multi-file commit',
      changes,
    });

    assert.strictEqual(getItemContent.mock.callCount(), fileCount);
    assert.strictEqual(maxInFlight, HEAD_FETCH_CONCURRENCY);

    const pushedChanges =
      createPush.mock.calls[0]?.arguments[0].commits[0].changes;
    assert.strictEqual(pushedChanges.length, fileCount);
    for (let i = 0; i < fileCount; i += 1) {
      assert.strictEqual(pushedChanges[i].item.path, `/src/file-${i}.ts`);
      assert.strictEqual(
        pushedChanges[i].newContent.content,
        `const val = "NEW_${i}";\n`,
      );
    }
  });

  void test('add followed by edit on the same normalized path triggers zero HEAD fetches', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn(() =>
      Promise.reject(new Error('should not fetch HEAD for newly added file')),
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
          path: '/src/new.ts',
          patch: createTwoFilesPatch(
            '/dev/null',
            'b/src/new.ts',
            '',
            'const a = 1;\n',
          ),
        },
        {
          path: 'src/new.ts',
          patch: createTwoFilesPatch(
            'a/src/new.ts',
            'b/src/new.ts',
            'const a = 1;\n',
            'const a = 2;\n',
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
    assert.strictEqual(pushedChanges[0].item.path, '/src/new.ts');
    assert.strictEqual(pushedChanges[0].newContent.content, 'const a = 2;\n');
  });

  void test('search-replace followed by edit on the same path preserves allowMissing: true and fetches once', async () => {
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
      commitMessage: 'search-replace then edit on missing file',
      changes: [
        {
          path: '/src/created.ts',
          search: '',
          replace: 'line1\n',
        },
        {
          path: 'src/created.ts',
          patch: createTwoFilesPatch(
            'a/src/created.ts',
            'b/src/created.ts',
            'line1\n',
            'line2\n',
          ),
        },
      ],
    });

    assert.strictEqual(getItemContent.mock.callCount(), 1);
    const pushedChanges =
      createPush.mock.calls[0]?.arguments[0].commits[0].changes;
    assert.strictEqual(pushedChanges.length, 1);
    assert.strictEqual(
      pushedChanges[0].changeType,
      VersionControlChangeType.Add,
    );
    assert.strictEqual(pushedChanges[0].item.path, '/src/created.ts');
    assert.strictEqual(pushedChanges[0].newContent.content, 'line2\n');
  });

  void test('malformed patch fails during upfront parsing before any getItemContent calls', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn(() =>
      Promise.resolve(Readable.from(['const x = 1;\n'])),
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

    await assert.rejects(
      () =>
        createCommit(mockConnection, {
          projectId: 'p',
          repositoryId: 'r',
          branchName: 'main',
          commitMessage: 'malformed multi-file commit',
          changes: [
            { path: '/src/a.ts', search: '1', replace: '2' },
            { path: '/src/b.ts', search: '1', replace: '2' },
            { path: '/src/bad.ts', patch: 'not a valid unified diff' },
          ],
        }),
      AzureDevOpsError,
    );

    assert.strictEqual(getItemContent.mock.callCount(), 0);
    assert.strictEqual(createPush.mock.callCount(), 0);
  });

  void test('fetch failure aborts without calling createPush', async () => {
    const createPush = mock.fn((..._args: any[]) => Promise.resolve({}));
    const getItemContent = mock.fn((_repoId: string, path: string) => {
      if (path.includes('missing')) {
        return Promise.reject(new Error('Item not found at HEAD'));
      }
      return Promise.resolve(Readable.from(['const x = 1;\n']));
    });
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

    await assert.rejects(
      () =>
        createCommit(mockConnection, {
          projectId: 'p',
          repositoryId: 'r',
          branchName: 'main',
          commitMessage: 'missing edit target',
          changes: [
            { path: '/src/a.ts', search: '1', replace: '2' },
            {
              path: '/src/missing.ts',
              patch: createTwoFilesPatch(
                'a/src/missing.ts',
                'b/src/missing.ts',
                'old\n',
                'new\n',
              ),
            },
          ],
        }),
      /Failed to create commit: Item not found at HEAD/,
    );

    assert.strictEqual(createPush.mock.callCount(), 0);
  });
});
