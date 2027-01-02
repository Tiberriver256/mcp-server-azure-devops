import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import { Readable } from 'stream';
import type { WebApi } from 'azure-devops-node-api';
import { getPullRequestChanges } from './feature.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';

void describe('getPullRequestChanges unit', () => {
  void test('should retrieve changes, evaluations, and patches', async () => {
    const mockGitApi = {
      getPullRequest: mock.fn((..._args: unknown[]) =>
        Promise.resolve({
          sourceRefName: 'refs/heads/feature',
          targetRefName: 'refs/heads/main',
        }),
      ),
      getPullRequestIterations: mock.fn(() => Promise.resolve([{ id: 1 }])),
      getPullRequestIterationChanges: mock.fn(() =>
        Promise.resolve({
          changeEntries: [
            {
              item: {
                path: '/file.txt',
                objectId: 'new',
                originalObjectId: 'old',
              },
            },
          ],
        }),
      ),
      getBlobContent: mock.fn((_repo: string, sha: string) => {
        const content = sha === 'new' ? 'new content\n' : 'old content\n';
        const stream = new Readable();
        stream.push(content);
        stream.push(null);
        return Promise.resolve(stream);
      }),
    };
    const mockConnection = {
      getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
      getPolicyApi: mock.fn(() =>
        Promise.resolve({
          getPolicyEvaluations: mock.fn(() => Promise.resolve([{ id: '1' }])),
        }),
      ),
    } as unknown as WebApi;

    const result = await getPullRequestChanges(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      pullRequestId: 1,
    });

    assert.deepStrictEqual(result.changes, {
      changeEntries: [
        {
          item: { path: '/file.txt', objectId: 'new', originalObjectId: 'old' },
        },
      ],
    });
    assert.strictEqual(result.evaluations.length, 1);
    assert.strictEqual(result.files.length, 1);
    const firstFile = result.files[0];
    assert.ok(firstFile);
    assert.strictEqual(firstFile.path, '/file.txt');
    assert.ok(firstFile.patch.includes('-old content'));
    assert.ok(firstFile.patch.includes('+new content'));
    assert.strictEqual(result.sourceRefName, 'refs/heads/feature');
    assert.strictEqual(result.targetRefName, 'refs/heads/main');
    assert.strictEqual(mockGitApi.getPullRequest.mock.callCount(), 1);
    assert.deepStrictEqual(mockGitApi.getPullRequest.mock.calls[0]?.arguments, [
      'r',
      1,
      'p',
    ]);
  });

  void test('uses project GUID from pullRequest metadata in policy artifactId and propagates non-size-limit stream errors', async () => {
    const getPolicyEvaluations = mock.fn((..._args: unknown[]) =>
      Promise.resolve([]),
    );
    const mockGitApi = {
      getPullRequest: mock.fn(() =>
        Promise.resolve({
          sourceRefName: 'refs/heads/feature',
          targetRefName: 'refs/heads/main',
          repository: { project: { id: 'guid-1111-2222' } },
        }),
      ),
      getPullRequestIterations: mock.fn(() => Promise.resolve([{ id: 1 }])),
      getPullRequestIterationChanges: mock.fn(() =>
        Promise.resolve({
          changeEntries: [{ item: { path: '/broken.txt', objectId: 'obj-1' } }],
        }),
      ),
      getBlobContent: mock.fn(
        () =>
          new Readable({
            read() {
              this.destroy(new Error('network timeout while reading blob'));
            },
          }),
      ),
    };
    const mockConnection = {
      getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
      getPolicyApi: mock.fn(() => Promise.resolve({ getPolicyEvaluations })),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        getPullRequestChanges(mockConnection, {
          projectId: 'MyProjectName',
          repositoryId: 'r',
          pullRequestId: 9,
        }),
      /network timeout while reading blob/,
    );

    assert.strictEqual(getPolicyEvaluations.mock.callCount(), 1);
    assert.deepStrictEqual(getPolicyEvaluations.mock.calls[0]?.arguments, [
      'MyProjectName',
      'vstfs:///CodeReview/CodeReviewId/guid-1111-2222/9',
    ]);
  });

  void test('should throw when no iterations found', async () => {
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getPullRequest: mock.fn(() =>
            Promise.resolve({
              sourceRefName: 'refs/heads/source',
              targetRefName: 'refs/heads/target',
            }),
          ),
          getPullRequestIterations: mock.fn(() => Promise.resolve([])),
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        getPullRequestChanges(mockConnection, {
          projectId: 'p',
          repositoryId: 'r',
          pullRequestId: 1,
        }),
      AzureDevOpsError,
    );
  });

  void test('overlaps policy evaluations with iteration changes and blob diffing', async () => {
    let resolveChanges!: (value: {
      changeEntries: Array<{
        item: { path: string; objectId: string; originalObjectId: string };
      }>;
    }) => void;
    let resolveEvaluations!: (value: Array<{ id: string }>) => void;
    let changesStarted = false;
    let evaluationsStartedWhileChangesPending = false;

    const mockGitApi = {
      getPullRequest: mock.fn(() =>
        Promise.resolve({
          sourceRefName: 'refs/heads/feature',
          targetRefName: 'refs/heads/main',
          repository: { project: { id: 'proj-guid' } },
        }),
      ),
      getPullRequestIterations: mock.fn(() => Promise.resolve([{ id: 2 }])),
      getPullRequestIterationChanges: mock.fn(() => {
        changesStarted = true;
        return new Promise<{
          changeEntries: Array<{
            item: { path: string; objectId: string; originalObjectId: string };
          }>;
        }>((resolve) => {
          resolveChanges = resolve;
        });
      }),
      getBlobContent: mock.fn(() => Readable.from(['hello\n'])),
    };
    const mockConnection = {
      getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
      getPolicyApi: mock.fn(() =>
        Promise.resolve({
          getPolicyEvaluations: mock.fn(() => {
            if (changesStarted) {
              evaluationsStartedWhileChangesPending = true;
            }
            return new Promise<Array<{ id: string }>>((resolve) => {
              resolveEvaluations = resolve;
            });
          }),
        }),
      ),
    } as unknown as WebApi;

    const pending = getPullRequestChanges(mockConnection, {
      projectId: 'p',
      repositoryId: 'r',
      pullRequestId: 7,
    });

    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    assert.strictEqual(evaluationsStartedWhileChangesPending, true);

    resolveChanges({
      changeEntries: [
        {
          item: {
            path: '/a.ts',
            objectId: 'new-oid',
            originalObjectId: 'old-oid',
          },
        },
      ],
    });
    resolveEvaluations([{ id: 'eval-1' }]);

    const result = await pending;
    assert.strictEqual(result.evaluations.length, 1);
    assert.strictEqual(result.files.length, 1);
  });

  void test('honors AbortSignal before start and during blob diffing', async () => {
    const preAborted = new AbortController();
    preAborted.abort(new Error('cancelled before start'));
    const getGitApiPre = mock.fn(() => Promise.resolve({}));
    await assert.rejects(
      () =>
        getPullRequestChanges(
          { getGitApi: getGitApiPre } as unknown as WebApi,
          { projectId: 'p', repositoryId: 'r', pullRequestId: 1 },
          { signal: preAborted.signal },
        ),
      /cancelled/i,
    );
    assert.strictEqual(getGitApiPre.mock.callCount(), 0);

    const midController = new AbortController();
    let blobCalls = 0;
    const manyEntries = Array.from({ length: 10 }, (_, idx) => ({
      item: {
        path: `/file-${idx}.ts`,
        objectId: `new-${idx}`,
        originalObjectId: `old-${idx}`,
      },
    }));
    const mockConnection = {
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getPullRequest: mock.fn(() =>
            Promise.resolve({ repository: { project: { id: 'proj-guid' } } }),
          ),
          getPullRequestIterations: mock.fn(() => Promise.resolve([{ id: 1 }])),
          getPullRequestIterationChanges: mock.fn(() =>
            Promise.resolve({ changeEntries: manyEntries }),
          ),
          getBlobContent: mock.fn(async () => {
            blobCalls += 1;
            if (blobCalls === 1) {
              midController.abort(new Error('cancelled mid diff'));
            }
            await Promise.resolve();
            return Readable.from(['content\n']);
          }),
        }),
      ),
      getPolicyApi: mock.fn(() =>
        Promise.resolve({
          getPolicyEvaluations: mock.fn(() => Promise.resolve([])),
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        getPullRequestChanges(
          mockConnection,
          { projectId: 'p', repositoryId: 'r', pullRequestId: 1 },
          { signal: midController.signal },
        ),
      /cancelled/i,
    );
    assert.ok(blobCalls < manyEntries.length * 2);
  });
});
