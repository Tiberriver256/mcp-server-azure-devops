import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { Mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  WorkItemErrorPolicy,
  WorkItemExpand,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { updatePullRequest } from './feature.ts';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';

type AsyncUnknownFn = (...args: unknown[]) => Promise<unknown>;
type CreateLabelFn = (
  label: { name: string },
  ...args: unknown[]
) => Promise<{ name: string }>;

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

void describe('updatePullRequest', () => {
  let mockGetPullRequestById: Mock<AsyncUnknownFn>;
  let mockUpdatePullRequest: Mock<AsyncUnknownFn>;
  let mockGetPullRequestLabels: Mock<AsyncUnknownFn>;
  let mockCreatePullRequestLabel: Mock<CreateLabelFn>;
  let mockDeletePullRequestLabels: Mock<AsyncUnknownFn>;
  let mockCreatePullRequestReviewer: Mock<AsyncUnknownFn>;
  let mockDeletePullRequestReviewer: Mock<AsyncUnknownFn>;
  let mockUpdateWorkItem: Mock<AsyncUnknownFn>;
  let mockGetWorkItem: Mock<AsyncUnknownFn>;
  let mockGetWorkItemsBatch: Mock<AsyncUnknownFn>;
  let mockGetGitApi: Mock<() => Promise<unknown>>;
  let mockGetWorkItemTrackingApi: Mock<() => Promise<unknown>>;
  let mockConnection: WebApi;

  beforeEach(() => {
    mockGetPullRequestById = mock.fn<AsyncUnknownFn>(() =>
      Promise.resolve(undefined),
    );
    mockUpdatePullRequest = mock.fn<AsyncUnknownFn>(() =>
      Promise.resolve(undefined),
    );
    mockGetPullRequestLabels = mock.fn<AsyncUnknownFn>(() =>
      Promise.resolve([]),
    );
    mockCreatePullRequestLabel = mock.fn<CreateLabelFn>((label) =>
      Promise.resolve({ name: label.name }),
    );
    mockDeletePullRequestLabels = mock.fn<AsyncUnknownFn>(() =>
      Promise.resolve(undefined),
    );
    mockCreatePullRequestReviewer = mock.fn<AsyncUnknownFn>(() =>
      Promise.resolve(undefined),
    );
    mockDeletePullRequestReviewer = mock.fn<AsyncUnknownFn>(() =>
      Promise.resolve(undefined),
    );
    mockUpdateWorkItem = mock.fn<AsyncUnknownFn>(() =>
      Promise.resolve(undefined),
    );
    mockGetWorkItem = mock.fn<AsyncUnknownFn>(() => Promise.resolve(undefined));
    mockGetWorkItemsBatch = mock.fn<AsyncUnknownFn>(() => Promise.resolve([]));

    const mockGitApi = {
      getPullRequestById: mockGetPullRequestById,
      updatePullRequest: mockUpdatePullRequest,
      getPullRequestLabels: mockGetPullRequestLabels,
      createPullRequestLabel: mockCreatePullRequestLabel,
      deletePullRequestLabels: mockDeletePullRequestLabels,
      createPullRequestReviewer: mockCreatePullRequestReviewer,
      deletePullRequestReviewer: mockDeletePullRequestReviewer,
    };

    const mockWorkItemTrackingApi = {
      updateWorkItem: mockUpdateWorkItem,
      getWorkItem: mockGetWorkItem,
      getWorkItemsBatch: mockGetWorkItemsBatch,
    };

    mockGetGitApi = mock.fn(() => Promise.resolve(mockGitApi));
    mockGetWorkItemTrackingApi = mock.fn(() =>
      Promise.resolve(mockWorkItemTrackingApi),
    );

    mockConnection = {
      getGitApi: mockGetGitApi,
      getWorkItemTrackingApi: mockGetWorkItemTrackingApi,
    } as unknown as WebApi;
  });

  afterEach(() => {
    mock.restoreAll();
  });

  void it('should throw error when pull request does not exist', async () => {
    mockGetPullRequestById.mock.mockImplementationOnce(
      () => Promise.resolve(null),
      0,
    );

    await assert.rejects(
      () =>
        updatePullRequest(
          {
            projectId: 'project-1',
            repositoryId: 'repo1',
            pullRequestId: 123,
          },
          mockConnection,
        ),
      AzureDevOpsError,
    );
  });

  void it('should update title, description, draft, status, and additionalProperties', async () => {
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
        }),
      0,
    );

    mockUpdatePullRequest.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          title: 'Updated Title',
          description: 'Updated Description',
          isDraft: true,
          status: 2,
          customProperty: 'custom value',
        }),
      0,
    );

    const result = await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        title: 'Updated Title',
        description: 'Updated Description',
        isDraft: true,
        status: 'abandoned',
        additionalProperties: { customProperty: 'custom value' },
      },
      mockConnection,
    );

    assert.strictEqual(mockUpdatePullRequest.mock.callCount(), 1);
    assert.deepStrictEqual(mockUpdatePullRequest.mock.calls[0]?.arguments, [
      {
        title: 'Updated Title',
        description: 'Updated Description',
        isDraft: true,
        status: 2,
        customProperty: 'custom value',
      },
      'repo1',
      123,
      'project-1',
    ]);
    assert.deepStrictEqual(result, {
      title: 'Updated Title',
      description: 'Updated Description',
      isDraft: true,
      status: 2,
      customProperty: 'custom value',
    });
  });

  void it('should throw error for invalid status', async () => {
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
        }),
      0,
    );

    await assert.rejects(
      () =>
        updatePullRequest(
          {
            projectId: 'project-1',
            repositoryId: 'repo1',
            pullRequestId: 123,
            status: 'invalid-status' as never,
          },
          mockConnection,
        ),
      AzureDevOpsError,
    );
  });

  void it('should add deduplicated tags and skip already-existing labels', async () => {
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
          pullRequestId: 123,
        }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123 }),
      0,
    );
    mockGetPullRequestLabels.mock.mockImplementationOnce(
      () => Promise.resolve([{ name: 'existing' }]),
      0,
    );
    mockCreatePullRequestLabel.mock.mockImplementation(
      (label: { name: string }) => Promise.resolve({ name: label.name }),
    );

    const result = await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        addTags: ['New Tag', 'new tag', '  existing  ', 'Another'],
      },
      mockConnection,
    );

    assert.strictEqual(mockCreatePullRequestLabel.mock.callCount(), 2);
    assert.deepStrictEqual(result.labels, [
      { name: 'existing' },
      { name: 'New Tag' },
      { name: 'Another' },
    ]);
  });

  void it('should remove tags and ignore 404 missing ones', async () => {
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
          pullRequestId: 123,
        }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123 }),
      0,
    );
    mockGetPullRequestLabels.mock.mockImplementationOnce(
      () => Promise.resolve([{ name: 'keep' }, { name: 'remove' }]),
      0,
    );
    mockDeletePullRequestLabels.mock.mockImplementationOnce(
      () => Promise.resolve(undefined),
      0,
    );
    mockDeletePullRequestLabels.mock.mockImplementationOnce(async () => {
      throw { statusCode: 404 };
    }, 1);

    const result = await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        removeTags: ['remove', 'missing'],
      },
      mockConnection,
    );

    assert.strictEqual(mockDeletePullRequestLabels.mock.callCount(), 2);
    assert.deepStrictEqual(result.labels, [{ name: 'keep' }]);
  });

  void it('should add and remove work item links using a single WIT API client and batched relation lookup', async () => {
    const artifactId = 'vstfs:///Git/PullRequestId/project-1/repo1/123';
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
          artifactId,
        }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          pullRequestId: 123,
          repository: { id: 'repo1' },
          artifactId,
        }),
      0,
    );
    mockGetWorkItemsBatch.mock.mockImplementationOnce(
      () =>
        Promise.resolve([
          {
            id: 101,
            relations: [
              {
                rel: 'ArtifactLink',
                url: artifactId,
                attributes: { name: 'Pull Request' },
              },
            ],
          },
          {
            id: 202,
            relations: [
              {
                rel: 'ArtifactLink',
                url: artifactId,
                attributes: { name: 'Pull Request' },
              },
            ],
          },
        ]),
      0,
    );

    await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        addWorkItemIds: [456, 789],
        removeWorkItemIds: [101, 202],
      },
      mockConnection,
    );

    assert.strictEqual(mockGetWorkItemTrackingApi.mock.callCount(), 1);
    assert.strictEqual(mockGetWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(mockGetWorkItem.mock.callCount(), 0);
    assert.deepStrictEqual(mockGetWorkItemsBatch.mock.calls[0]?.arguments, [
      {
        ids: [101, 202],
        $expand: WorkItemExpand.Relations,
        errorPolicy: WorkItemErrorPolicy.Omit,
      },
      'project-1',
    ]);
    assert.strictEqual(mockUpdateWorkItem.mock.callCount(), 4);
    assert.deepStrictEqual(mockUpdateWorkItem.mock.calls[0]?.arguments, [
      null,
      [
        {
          op: 'add',
          path: '/relations/-',
          value: {
            rel: 'ArtifactLink',
            url: artifactId,
            attributes: { name: 'Pull Request' },
          },
        },
      ],
      456,
    ]);
    assert.deepStrictEqual(mockUpdateWorkItem.mock.calls[2]?.arguments, [
      null,
      [{ op: 'remove', path: '/relations/0' }],
      101,
    ]);
  });

  void it('logs non-fatal reviewer/work-item removal errors to stderr without touching stdout', async () => {
    const consoleLogSpy = mock.method(console, 'log', () => {});
    const stderrSpy = mock.method(process.stderr, 'write', () => true);

    try {
      mockGetPullRequestById.mock.mockImplementationOnce(
        () =>
          Promise.resolve({
            repository: { id: 'repo1' },
          }),
        0,
      );
      mockUpdatePullRequest.mock.mockImplementationOnce(
        () => Promise.resolve({ pullRequestId: 123 }),
        0,
      );
      mockCreatePullRequestReviewer.mock.mockImplementationOnce(
        () => Promise.reject(new Error('reviewer failed')),
        0,
      );

      await updatePullRequest(
        {
          projectId: 'project-1',
          repositoryId: 'repo1',
          pullRequestId: 123,
          addReviewers: ['alice@example.com'],
        },
        mockConnection,
      );

      assert.strictEqual(consoleLogSpy.mock.callCount(), 0);
      assert.ok(stderrSpy.mock.callCount() >= 1);
    } finally {
      consoleLogSpy.mock.restore();
      stderrSpy.mock.restore();
    }
  });

  void it('should wrap unexpected errors in AzureDevOpsError', async () => {
    mockGetPullRequestById.mock.mockImplementationOnce(
      () => Promise.reject(new Error('Unexpected')),
      0,
    );

    await assert.rejects(
      () =>
        updatePullRequest(
          {
            projectId: 'project-1',
            repositoryId: 'repo1',
            pullRequestId: 123,
          },
          mockConnection,
        ),
      AzureDevOpsError,
    );
  });

  void it('should chunk workItemIdsToRemove into batches of at most 200 unique IDs', async () => {
    const artifactId = 'vstfs:///Git/PullRequestId/project-1/repo1/123';
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
          artifactId,
        }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123, artifactId }),
      0,
    );

    const uniqueIds = Array.from({ length: 450 }, (_, index) => index + 1);
    const removeIdsWithDuplicates = [...uniqueIds, 1, 200, 450];

    mockGetWorkItemsBatch.mock.mockImplementation((request: unknown) => {
      const req = request as { ids: number[] };
      return Promise.resolve(
        req.ids.map((id) => ({
          id,
          relations: [
            {
              rel: 'ArtifactLink',
              url: artifactId,
              attributes: { name: 'Pull Request' },
            },
          ],
        })),
      );
    });

    await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        removeWorkItemIds: removeIdsWithDuplicates,
      },
      mockConnection,
    );

    assert.strictEqual(mockGetWorkItemsBatch.mock.callCount(), 3);
    assert.strictEqual(mockGetWorkItem.mock.callCount(), 0);
    const chunkSizes = mockGetWorkItemsBatch.mock.calls.map(
      (call) => (call.arguments[0] as { ids: number[] }).ids.length,
    );
    assert.deepStrictEqual(chunkSizes, [200, 200, 50]);
    for (const call of mockGetWorkItemsBatch.mock.calls) {
      const req = call.arguments[0] as {
        $expand: number;
        errorPolicy: number;
      };
      assert.strictEqual(req.$expand, WorkItemExpand.Relations);
      assert.strictEqual(req.errorPolicy, WorkItemErrorPolicy.Omit);
    }
    assert.strictEqual(mockUpdateWorkItem.mock.callCount(), 450);
  });

  void it('should skip omitted work items in batch response and fall back to getWorkItem when batch throws', async () => {
    const artifactId = 'vstfs:///Git/PullRequestId/project-1/repo1/123';
    const stderrSpy = mock.method(process.stderr, 'write', () => true);

    try {
      // Part 1: batch succeeds with omitted ID (999 missing/null)
      mockGetPullRequestById.mock.mockImplementationOnce(
        () => Promise.resolve({ repository: { id: 'repo1' }, artifactId }),
        0,
      );
      mockUpdatePullRequest.mock.mockImplementationOnce(
        () => Promise.resolve({ pullRequestId: 123, artifactId }),
        0,
      );
      mockGetWorkItemsBatch.mock.mockImplementationOnce(
        () =>
          Promise.resolve([
            {
              id: 101,
              relations: [
                {
                  rel: 'ArtifactLink',
                  url: artifactId,
                  attributes: { name: 'Pull Request' },
                },
              ],
            },
            null,
          ]),
        0,
      );

      await updatePullRequest(
        {
          projectId: 'project-1',
          repositoryId: 'repo1',
          pullRequestId: 123,
          removeWorkItemIds: [101, 999],
        },
        mockConnection,
      );

      assert.strictEqual(mockGetWorkItem.mock.callCount(), 0);
      assert.strictEqual(mockUpdateWorkItem.mock.callCount(), 1);
      assert.strictEqual(mockUpdateWorkItem.mock.calls[0]?.arguments[2], 101);

      // Part 2: batch throws -> falls back to per-item getWorkItem with non-fatal logError
      mockGetPullRequestById.mock.mockImplementationOnce(
        () => Promise.resolve({ repository: { id: 'repo1' }, artifactId }),
        1,
      );
      mockUpdatePullRequest.mock.mockImplementationOnce(
        () => Promise.resolve({ pullRequestId: 123, artifactId }),
        1,
      );
      mockGetWorkItemsBatch.mock.mockImplementationOnce(
        () => Promise.reject(new Error('Batch endpoint unavailable')),
        1,
      );
      mockGetWorkItem.mock.mockImplementation((id: unknown) => {
        if (id === 302) {
          return Promise.reject(new Error('Access denied'));
        }
        return Promise.resolve({
          id,
          relations: [
            {
              rel: 'ArtifactLink',
              url: artifactId,
              attributes: { name: 'Pull Request' },
            },
          ],
        });
      });

      await updatePullRequest(
        {
          projectId: 'project-1',
          repositoryId: 'repo1',
          pullRequestId: 123,
          removeWorkItemIds: [301, 302],
        },
        mockConnection,
      );

      assert.strictEqual(mockGetWorkItem.mock.callCount(), 2);
      assert.strictEqual(mockUpdateWorkItem.mock.callCount(), 2);
      assert.strictEqual(mockUpdateWorkItem.mock.calls[1]?.arguments[2], 301);
      assert.ok(stderrSpy.mock.callCount() >= 1);
    } finally {
      stderrSpy.mock.restore();
    }
  });

  void it('should propagate fatal errors for addWorkItemIds and keep removeWorkItemIds failures non-fatal', async () => {
    const artifactId = 'vstfs:///Git/PullRequestId/project-1/repo1/123';
    const stderrSpy = mock.method(process.stderr, 'write', () => true);

    try {
      // Fatal add failure
      mockGetPullRequestById.mock.mockImplementationOnce(
        () => Promise.resolve({ repository: { id: 'repo1' }, artifactId }),
        0,
      );
      mockUpdatePullRequest.mock.mockImplementationOnce(
        () => Promise.resolve({ pullRequestId: 123, artifactId }),
        0,
      );
      mockUpdateWorkItem.mock.mockImplementationOnce(
        () => Promise.reject(new Error('Add work item failed')),
        0,
      );

      await assert.rejects(
        () =>
          updatePullRequest(
            {
              projectId: 'project-1',
              repositoryId: 'repo1',
              pullRequestId: 123,
              addWorkItemIds: [501],
            },
            mockConnection,
          ),
        (err: unknown) =>
          err instanceof AzureDevOpsError &&
          err.message.includes('Add work item failed'),
      );

      // Non-fatal partial remove failure
      mockGetPullRequestById.mock.mockImplementationOnce(
        () => Promise.resolve({ repository: { id: 'repo1' }, artifactId }),
        1,
      );
      mockUpdatePullRequest.mock.mockImplementationOnce(
        () => Promise.resolve({ pullRequestId: 123, artifactId }),
        1,
      );
      mockGetWorkItemsBatch.mock.mockImplementationOnce(
        () =>
          Promise.resolve([
            {
              id: 601,
              relations: [
                {
                  rel: 'ArtifactLink',
                  url: artifactId,
                  attributes: { name: 'Pull Request' },
                },
              ],
            },
            {
              id: 602,
              relations: [
                {
                  rel: 'ArtifactLink',
                  url: artifactId,
                  attributes: { name: 'Pull Request' },
                },
              ],
            },
          ]),
        0,
      );
      mockUpdateWorkItem.mock.mockImplementation((_hdr, _doc, id) => {
        if (id === 601) {
          return Promise.reject(new Error('Remove failed for 601'));
        }
        return Promise.resolve(undefined);
      });

      await updatePullRequest(
        {
          projectId: 'project-1',
          repositoryId: 'repo1',
          pullRequestId: 123,
          removeWorkItemIds: [601, 602],
        },
        mockConnection,
      );

      assert.ok(stderrSpy.mock.callCount() >= 1);
      const removedIds = mockUpdateWorkItem.mock.calls.map(
        (call) => call.arguments[2],
      );
      assert.ok(removedIds.includes(602));
    } finally {
      stderrSpy.mock.restore();
    }
  });

  void it('should acquire gitApi only once when updating reviewers and tags', async () => {
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({ repository: { id: 'repo1' }, pullRequestId: 123 }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123 }),
      0,
    );
    mockGetPullRequestLabels.mock.mockImplementationOnce(
      () => Promise.resolve([{ name: 'old' }]),
      0,
    );

    await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        addReviewers: ['alice', 'bob'],
        removeReviewers: ['carol'],
        addTags: ['new-tag'],
        removeTags: ['old'],
      },
      mockConnection,
    );

    assert.strictEqual(mockGetGitApi.mock.callCount(), 1);
    assert.strictEqual(mockCreatePullRequestReviewer.mock.callCount(), 2);
    assert.strictEqual(mockDeletePullRequestReviewer.mock.callCount(), 1);
    assert.strictEqual(mockCreatePullRequestLabel.mock.callCount(), 1);
    assert.strictEqual(mockDeletePullRequestLabels.mock.callCount(), 1);
  });

  void it('should enforce bounded concurrency of 5 for work items, reviewers, and tags', async () => {
    const artifactId = 'vstfs:///Git/PullRequestId/project-1/repo1/123';
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
          pullRequestId: 123,
          artifactId,
        }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123, artifactId }),
      0,
    );

    let activeWorkItems = 0;
    let maxActiveWorkItems = 0;
    mockUpdateWorkItem.mock.mockImplementation(async () => {
      activeWorkItems += 1;
      maxActiveWorkItems = Math.max(maxActiveWorkItems, activeWorkItems);
      await delay(15);
      activeWorkItems -= 1;
    });

    let activeReviewers = 0;
    let maxActiveReviewers = 0;
    mockCreatePullRequestReviewer.mock.mockImplementation(async () => {
      activeReviewers += 1;
      maxActiveReviewers = Math.max(maxActiveReviewers, activeReviewers);
      await delay(15);
      activeReviewers -= 1;
    });

    let activeTags = 0;
    let maxActiveTags = 0;
    mockCreatePullRequestLabel.mock.mockImplementation(
      async (label: { name: string }) => {
        activeTags += 1;
        maxActiveTags = Math.max(maxActiveTags, activeTags);
        await delay(15);
        activeTags -= 1;
        return { name: label.name };
      },
    );

    await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        addWorkItemIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        addReviewers: Array.from({ length: 10 }, (_, i) => `rev-${i}`),
        addTags: Array.from({ length: 10 }, (_, i) => `tag-${i}`),
      },
      mockConnection,
    );

    assert.strictEqual(maxActiveWorkItems, 5);
    assert.strictEqual(maxActiveReviewers, 5);
    assert.strictEqual(maxActiveTags, 5);
  });

  void it('should run work items, reviewers, and tags phases concurrently via Promise.all', async () => {
    const artifactId = 'vstfs:///Git/PullRequestId/project-1/repo1/123';
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
          pullRequestId: 123,
          artifactId,
        }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123, artifactId }),
      0,
    );

    let activePhases = 0;
    let maxActivePhases = 0;
    const trackPhase = async (): Promise<void> => {
      activePhases += 1;
      maxActivePhases = Math.max(maxActivePhases, activePhases);
      await delay(30);
      activePhases -= 1;
    };

    mockUpdateWorkItem.mock.mockImplementation(trackPhase);
    mockCreatePullRequestReviewer.mock.mockImplementation(trackPhase);
    mockGetPullRequestLabels.mock.mockImplementation(async () => {
      await trackPhase();
      return [];
    });

    await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        addWorkItemIds: [1],
        addReviewers: ['alice'],
        addTags: ['urgent'],
      },
      mockConnection,
    );

    assert.strictEqual(maxActivePhases, 3);
  });

  void it('should preserve deterministic label order when tag creation resolves out of order and propagate fatal tag errors', async () => {
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({ repository: { id: 'repo1' }, pullRequestId: 123 }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123 }),
      0,
    );
    mockGetPullRequestLabels.mock.mockImplementationOnce(
      () => Promise.resolve([{ name: 'existing' }, { name: 'drop-me' }]),
      0,
    );

    const tagDelays: Record<string, number> = {
      first: 40,
      second: 10,
      third: 25,
    };
    mockCreatePullRequestLabel.mock.mockImplementation(
      async (label: { name: string }) => {
        await delay(tagDelays[label.name] ?? 0);
        return { name: label.name };
      },
    );

    const result = await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        addTags: ['first', 'second', 'third'],
        removeTags: ['drop-me'],
      },
      mockConnection,
    );

    assert.deepStrictEqual(result.labels, [
      { name: 'existing' },
      { name: 'first' },
      { name: 'second' },
      { name: 'third' },
    ]);

    // Fatal non-404 tag delete error propagates with expected message
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({ repository: { id: 'repo1' }, pullRequestId: 123 }),
      1,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123 }),
      1,
    );
    mockGetPullRequestLabels.mock.mockImplementationOnce(
      () => Promise.resolve([{ name: 'locked' }]),
      1,
    );
    mockDeletePullRequestLabels.mock.mockImplementationOnce(
      () => Promise.reject(new Error('Forbidden')),
      1,
    );

    await assert.rejects(
      () =>
        updatePullRequest(
          {
            projectId: 'project-1',
            repositoryId: 'repo1',
            pullRequestId: 123,
            removeTags: ['locked'],
          },
          mockConnection,
        ),
      (err: unknown) =>
        err instanceof AzureDevOpsError &&
        err.message.includes("Failed to remove tag 'locked': Forbidden"),
    );
  });

  void it('should run adds before removes when add and remove lists overlap', async () => {
    const artifactId = 'vstfs:///Git/PullRequestId/project-1/repo1/123';
    const events: string[] = [];

    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
          pullRequestId: 123,
          artifactId,
        }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123, artifactId }),
      0,
    );

    mockUpdateWorkItem.mock.mockImplementation(
      async (_hdr, doc: unknown, id: unknown) => {
        const op = (doc as Array<{ op: string }>)[0]?.op;
        await delay(op === 'add' ? 20 : 5);
        events.push(`wi:${op}:${String(id)}`);
      },
    );
    mockGetWorkItemsBatch.mock.mockImplementationOnce(async () => {
      events.push('wi:batch');
      return [
        {
          id: 42,
          relations: [
            {
              rel: 'ArtifactLink',
              url: artifactId,
              attributes: { name: 'Pull Request' },
            },
          ],
        },
      ];
    }, 0);

    mockCreatePullRequestReviewer.mock.mockImplementation(async () => {
      await delay(20);
      events.push('rev:add');
    });
    mockDeletePullRequestReviewer.mock.mockImplementation(async () => {
      events.push('rev:remove');
    });

    mockGetPullRequestLabels.mock.mockImplementationOnce(
      () => Promise.resolve([]),
      0,
    );
    mockCreatePullRequestLabel.mock.mockImplementation(
      async (label: { name: string }) => {
        await delay(20);
        events.push(`tag:add:${label.name}`);
        return { name: label.name };
      },
    );
    mockDeletePullRequestLabels.mock.mockImplementation(async () => {
      events.push('tag:remove');
    });

    const result = await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        addWorkItemIds: [42],
        removeWorkItemIds: [42],
        addReviewers: ['alice'],
        removeReviewers: ['alice'],
        addTags: ['toggle'],
        removeTags: ['toggle'],
      },
      mockConnection,
    );

    assert.ok(events.indexOf('wi:add:42') < events.indexOf('wi:batch'));
    assert.ok(events.indexOf('wi:batch') < events.indexOf('wi:remove:42'));
    assert.ok(events.indexOf('rev:add') < events.indexOf('rev:remove'));
    assert.ok(events.indexOf('tag:add:toggle') < events.indexOf('tag:remove'));
    assert.deepStrictEqual(result.labels, []);
  });

  void it('should deduplicate duplicate addWorkItemIds before issuing concurrent PATCH calls', async () => {
    const artifactId = 'vstfs:///Git/PullRequestId/project-1/repo1/123';
    mockGetPullRequestById.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          repository: { id: 'repo1' },
          pullRequestId: 123,
          artifactId,
        }),
      0,
    );
    mockUpdatePullRequest.mock.mockImplementationOnce(
      () => Promise.resolve({ pullRequestId: 123, artifactId }),
      0,
    );

    const patchedIds: number[] = [];
    mockUpdateWorkItem.mock.mockImplementation(
      (_hdr: unknown, _doc: unknown, id: unknown) => {
        patchedIds.push(Number(id));
        return Promise.resolve();
      },
    );

    await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        addWorkItemIds: [101, 102, 101, 103, 102],
      },
      mockConnection,
    );

    assert.strictEqual(mockUpdateWorkItem.mock.callCount(), 3);
    assert.deepStrictEqual(
      [...patchedIds].sort((a, b) => a - b),
      [101, 102, 103],
    );
  });

  void it('should reduce wall-clock latency and upstream call count in a mock-latency benchmark', async () => {
    const LATENCY_MS = 50;
    const artifactId = 'vstfs:///Git/PullRequestId/project-1/repo1/123';

    mockGetGitApi.mock.mockImplementation(async () => {
      await delay(LATENCY_MS);
      return {
        getPullRequestById: mockGetPullRequestById,
        updatePullRequest: mockUpdatePullRequest,
        getPullRequestLabels: mockGetPullRequestLabels,
        createPullRequestLabel: mockCreatePullRequestLabel,
        deletePullRequestLabels: mockDeletePullRequestLabels,
        createPullRequestReviewer: mockCreatePullRequestReviewer,
        deletePullRequestReviewer: mockDeletePullRequestReviewer,
      };
    });
    mockGetWorkItemTrackingApi.mock.mockImplementation(async () => {
      await delay(LATENCY_MS);
      return {
        updateWorkItem: mockUpdateWorkItem,
        getWorkItem: mockGetWorkItem,
        getWorkItemsBatch: mockGetWorkItemsBatch,
      };
    });
    mockGetPullRequestById.mock.mockImplementation(async () => {
      await delay(LATENCY_MS);
      return { repository: { id: 'repo1' }, pullRequestId: 123, artifactId };
    });
    mockUpdatePullRequest.mock.mockImplementation(async () => {
      await delay(LATENCY_MS);
      return { pullRequestId: 123, artifactId };
    });
    mockUpdateWorkItem.mock.mockImplementation(async () => {
      await delay(LATENCY_MS);
    });
    mockGetWorkItemsBatch.mock.mockImplementation(async (request: unknown) => {
      await delay(LATENCY_MS);
      const req = request as { ids: number[] };
      return req.ids.map((id) => ({
        id,
        relations: [
          {
            rel: 'ArtifactLink',
            url: artifactId,
            attributes: { name: 'Pull Request' },
          },
        ],
      }));
    });
    mockCreatePullRequestReviewer.mock.mockImplementation(async () => {
      await delay(LATENCY_MS);
    });
    mockGetPullRequestLabels.mock.mockImplementation(async () => {
      await delay(LATENCY_MS);
      return [];
    });
    mockCreatePullRequestLabel.mock.mockImplementation(
      async (label: { name: string }) => {
        await delay(LATENCY_MS);
        return { name: label.name };
      },
    );

    const start = performance.now();
    await updatePullRequest(
      {
        projectId: 'project-1',
        repositoryId: 'repo1',
        pullRequestId: 123,
        addWorkItemIds: [1, 2, 3, 4, 5],
        removeWorkItemIds: [6, 7, 8, 9, 10],
        addReviewers: ['r1', 'r2', 'r3', 'r4', 'r5'],
        addTags: ['t1', 't2', 't3', 't4', 't5'],
      },
      mockConnection,
    );
    const elapsedMs = performance.now() - start;

    // Serial execution of 31 calls at 50ms takes ~1550ms; parallelized batched execution takes ~350ms
    assert.strictEqual(mockGetGitApi.mock.callCount(), 1);
    assert.strictEqual(mockGetWorkItemsBatch.mock.callCount(), 1);
    assert.strictEqual(mockGetWorkItem.mock.callCount(), 0);
    assert.ok(
      elapsedMs < 900,
      `Expected parallelized execution under 900ms, took ${Math.round(elapsedMs)}ms`,
    );
  });
});
