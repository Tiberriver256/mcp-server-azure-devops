import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { Mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebApi } from 'azure-devops-node-api';
import type {
  GitPullRequest,
  IdentityRefWithVote,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { ManagePullRequestReviewersSchema } from '../schemas.ts';
import { managePullRequestReviewers } from './feature.ts';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const CHARLIE_ID = '33333333-3333-4333-8333-333333333333';

type GetPrByIdFn = (
  pullRequestId: number,
  project?: string,
) => Promise<GitPullRequest | undefined>;
type GetReviewersFn = (
  repositoryId: string,
  pullRequestId: number,
  project?: string,
) => Promise<IdentityRefWithVote[]>;
type GetReviewerFn = (
  repositoryId: string,
  pullRequestId: number,
  reviewerId: string,
  project?: string,
) => Promise<IdentityRefWithVote | null | undefined>;
type CreateReviewerFn = (
  reviewer: IdentityRefWithVote,
  repositoryId: string,
  pullRequestId: number,
  reviewerId: string,
  project?: string,
) => Promise<IdentityRefWithVote>;
type DeleteReviewerFn = (
  repositoryId: string,
  pullRequestId: number,
  reviewerId: string,
  project?: string,
) => Promise<void>;
type RestDelFn = (
  url: string,
  options?: Record<string, unknown>,
) => Promise<{ statusCode?: number; result: unknown }>;
type RequestAdoFn = (opts: {
  method?: string;
  url: string;
  query?: Record<string, unknown>;
  context: string;
}) => Promise<{
  status: number;
  headers: Record<string, string>;
  data: unknown;
}>;

void describe('managePullRequestReviewers unit', () => {
  let mockGitApi: {
    getPullRequestById: Mock<GetPrByIdFn>;
    getPullRequestReviewers: Mock<GetReviewersFn>;
    getPullRequestReviewer: Mock<GetReviewerFn>;
    createPullRequestReviewer: Mock<CreateReviewerFn>;
    deletePullRequestReviewer: Mock<DeleteReviewerFn>;
    vsoClient: {
      getVersioningData: Mock<
        (
          apiVersion: string,
          area: string,
          locationId: string,
          routeValues?: Record<string, unknown>,
        ) => Promise<{ requestUrl: string; apiVersion: string }>
      >;
    };
    createRequestOptions: Mock<
      (contentType: string, apiVersion: string) => Record<string, unknown>
    >;
    rest: {
      del: Mock<RestDelFn>;
    };
  };
  let mockRequestAzureDevOps: Mock<RequestAdoFn>;
  let mockCtx: ToolContext;

  beforeEach(() => {
    mockGitApi = {
      getPullRequestById: mock.fn<GetPrByIdFn>(() =>
        Promise.resolve({
          pullRequestId: 42,
          repository: {
            id: 'derived-repo',
            project: { id: 'derived-project' },
          },
        }),
      ),
      getPullRequestReviewers: mock.fn<GetReviewersFn>(() =>
        Promise.resolve([
          { id: ALICE_ID, displayName: 'Alice', isRequired: true, vote: 0 },
          { id: BOB_ID, displayName: 'Bob', isRequired: false, vote: 0 },
        ]),
      ),
      getPullRequestReviewer: mock.fn<GetReviewerFn>(() =>
        Promise.resolve({
          id: ALICE_ID,
          displayName: 'Alice',
          isRequired: true,
          vote: 10,
        }),
      ),
      createPullRequestReviewer: mock.fn<CreateReviewerFn>((body) =>
        Promise.resolve({
          ...(body.id !== undefined ? { id: body.id } : {}),
          isRequired: Boolean(body.isRequired),
          vote: 0,
        }),
      ),
      deletePullRequestReviewer: mock.fn<DeleteReviewerFn>(() =>
        Promise.resolve(),
      ),
      vsoClient: {
        getVersioningData: mock.fn(
          (
            _apiVersion: string,
            _area: string,
            _locationId: string,
            routeValues?: Record<string, unknown>,
          ) =>
            Promise.resolve({
              requestUrl: `https://dev.azure.com/contoso/${String(routeValues?.['project'] ?? 'DemoProject')}/_apis/git/repositories/${String(routeValues?.['repositoryId'])}/pullRequests/${String(routeValues?.['pullRequestId'])}/reviewers/${String(routeValues?.['reviewerId'])}`,
              apiVersion: '7.1',
            }),
        ),
      },
      createRequestOptions: mock.fn(() => ({
        acceptHeader: 'application/json',
      })),
      rest: {
        del: mock.fn<RestDelFn>(() =>
          Promise.resolve({ statusCode: 204, result: null }),
        ),
      },
    };

    const mockConnection = {
      getGitApi: mock.fn(() => Promise.resolve(mockGitApi)),
    } as unknown as WebApi;

    mockRequestAzureDevOps = mock.fn<RequestAdoFn>((opts) => {
      const filterValue = String(
        opts.query?.['filterValue'] ?? '',
      ).toLowerCase();
      if (filterValue === 'charlie@example.com') {
        return Promise.resolve({
          status: 200,
          headers: {},
          data: {
            value: [
              {
                id: CHARLIE_ID,
                providerDisplayName: 'Charlie',
                properties: { Mail: { $value: 'charlie@example.com' } },
              },
            ],
          },
        });
      }
      if (filterValue === 'ambiguous@example.com') {
        return Promise.resolve({
          status: 200,
          headers: {},
          data: {
            value: [
              {
                id: '44444444-4444-4444-8444-444444444444',
                providerDisplayName: 'Ambig One',
                properties: { Mail: { $value: 'ambig1@example.com' } },
              },
              {
                id: '55555555-5555-4555-8555-555555555555',
                providerDisplayName: 'Ambig Two',
                properties: { Mail: { $value: 'ambig2@example.com' } },
              },
            ],
          },
        });
      }
      return Promise.resolve({
        status: 200,
        headers: {},
        data: { value: [] },
      });
    });

    mockCtx = {
      config: {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: 'pat',
        apiVersion: '7.1',
        defaultProject: 'DemoProject',
        readOnly: false,
        spotlighting: true,
      },
      baseUrls: {
        type: 'services',
        organization: 'contoso',
        coreBaseUrl: 'https://dev.azure.com/contoso',
        identityBaseUrl: 'https://vssps.dev.azure.com/contoso',
        searchBaseUrl: 'https://almsearch.dev.azure.com/contoso',
        analyticsBaseUrl: 'https://analytics.dev.azure.com/contoso',
      },
      getWebApi: mock.fn(() => Promise.resolve(mockConnection)),
      requestAzureDevOps: mockRequestAzureDevOps,
      resolveOptionalProjectId: (explicit?: string) =>
        explicit ?? 'DemoProject',
      resolveProjectId: (explicit?: string) => explicit ?? 'DemoProject',
    } as unknown as ToolContext;
  });

  void it('lists reviewers and auto-derives repositoryId when omitted', async () => {
    const res = await managePullRequestReviewers(mockCtx, {
      pullRequestId: 42,
      action: 'list',
    });

    assert.equal(res.action, 'list');
    assert.equal(res.repositoryId, 'derived-repo');
    assert.equal(res.count, 2);
    assert.equal(res.reviewers.length, 2);
    assert.equal(mockGitApi.getPullRequestById.mock.callCount(), 1);
    assert.equal(mockGitApi.getPullRequestReviewers.mock.callCount(), 1);
  });

  void it('adds reviewer by GUID without performing identity lookup', async () => {
    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'add',
      reviewers: [{ id: CHARLIE_ID, isRequired: true }],
    });

    assert.equal(res.action, 'add');
    assert.equal(res.hasErrors, false);
    assert.equal(res.succeeded.length, 1);
    assert.equal(res.succeeded[0]?.id, CHARLIE_ID);
    assert.equal(mockRequestAzureDevOps.mock.callCount(), 0);

    const firstCall = mockGitApi.createPullRequestReviewer.mock.calls[0];
    assert.ok(firstCall);
    const [body, repoId, prId, reviewerId] = firstCall.arguments;
    assert.deepEqual(body, { id: CHARLIE_ID, isRequired: true });
    assert.equal(repoId, 'DemoRepo');
    assert.equal(prId, 42);
    assert.equal(reviewerId, CHARLIE_ID);
  });

  void it('resolves email reviewer via /_apis/identities and adds with isRequired', async () => {
    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'add',
      reviewers: [{ reviewer: 'charlie@example.com', isRequired: true }],
    });

    assert.equal(res.action, 'add');
    assert.equal(res.hasErrors, false);
    assert.equal(res.succeeded[0]?.id, CHARLIE_ID);
    assert.equal(mockRequestAzureDevOps.mock.callCount(), 1);
    assert.equal(mockGitApi.createPullRequestReviewer.mock.callCount(), 1);
  });

  void it('rejects ambiguous identity with AzureDevOpsValidationError and zero mutations', async () => {
    await assert.rejects(
      () =>
        managePullRequestReviewers(mockCtx, {
          projectId: 'DemoProject',
          repositoryId: 'DemoRepo',
          pullRequestId: 42,
          action: 'add',
          reviewers: ['ambiguous@example.com'],
        }),
      (err: unknown) =>
        err instanceof AzureDevOpsValidationError &&
        /ambiguous/i.test(err.message),
    );
    assert.equal(mockGitApi.createPullRequestReviewer.mock.callCount(), 0);
  });

  void it('rejects unknown email with AzureDevOpsResourceNotFoundError and zero mutations', async () => {
    await assert.rejects(
      () =>
        managePullRequestReviewers(mockCtx, {
          projectId: 'DemoProject',
          repositoryId: 'DemoRepo',
          pullRequestId: 42,
          action: 'add',
          reviewers: ['nobody@example.com'],
        }),
      AzureDevOpsResourceNotFoundError,
    );
    assert.equal(mockGitApi.createPullRequestReviewer.mock.callCount(), 0);
  });

  void it('updates reviewer preserving existing isRequired when omitted', async () => {
    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'update',
      reviewerId: ALICE_ID,
    });

    assert.equal(res.action, 'update');
    assert.equal(res.hasErrors, false);
    const firstCall = mockGitApi.createPullRequestReviewer.mock.calls[0];
    assert.ok(firstCall);
    const [body] = firstCall.arguments;
    assert.equal(body.isRequired, true);
  });

  void it('removes reviewer cleanly via strict REST delete', async () => {
    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'remove',
      reviewers: [BOB_ID],
    });

    assert.equal(res.action, 'remove');
    assert.equal(res.hasErrors, false);
    assert.equal(res.succeeded.length, 1);
    assert.equal(res.succeeded[0]?.id, BOB_ID);
    assert.equal(mockGitApi.rest.del.mock.callCount(), 1);
  });

  void it('surfaces per-reviewer 404 partial failure on batch remove instead of swallowing 404', async () => {
    mockGitApi.rest.del.mock.mockImplementation((url: string) => {
      if (url.toLowerCase().includes(CHARLIE_ID)) {
        return Promise.resolve({ statusCode: 404, result: null });
      }
      return Promise.resolve({ statusCode: 204, result: null });
    });

    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'remove',
      reviewers: [BOB_ID, CHARLIE_ID],
    });

    assert.equal(res.action, 'remove');
    assert.equal(res.hasErrors, true);
    assert.equal(res.succeeded.length, 1);
    assert.equal(res.succeeded[0]?.id, BOB_ID);
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0]?.id, CHARLIE_ID);
    assert.match(res.failed[0]?.error ?? '', /404|not found/i);
  });

  void it('throws AzureDevOpsResourceNotFoundError when removing single missing reviewer', async () => {
    mockGitApi.rest.del.mock.mockImplementationOnce(() =>
      Promise.resolve({ statusCode: 404, result: null }),
    );

    await assert.rejects(
      () =>
        managePullRequestReviewers(mockCtx, {
          projectId: 'DemoProject',
          repositoryId: 'DemoRepo',
          pullRequestId: 42,
          action: 'remove',
          reviewerId: CHARLIE_ID,
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('validates ManagePullRequestReviewersSchema requirements', () => {
    assert.equal(
      ManagePullRequestReviewersSchema.safeParse({
        pullRequestId: 42,
        action: 'list',
      }).success,
      true,
    );
    assert.equal(
      ManagePullRequestReviewersSchema.safeParse({
        pullRequestId: 42,
        action: 'add',
      }).success,
      false,
    );
    assert.equal(
      ManagePullRequestReviewersSchema.safeParse({
        pullRequestId: 42,
        action: 'add',
        reviewers: [{ isRequired: true }],
      }).success,
      false,
    );
    assert.equal(
      ManagePullRequestReviewersSchema.safeParse({
        pullRequestId: 42,
        action: 'add',
        reviewers: [CHARLIE_ID, { id: ALICE_ID, isRequired: true }],
      }).success,
      true,
    );
  });

  void it('executes 10 reviewers with bounded concurrency (2..5) and preserves exact input order', async () => {
    const reviewerCount = 10;
    const inputs = Array.from(
      { length: reviewerCount },
      (_, i) => `user${i}@example.com`,
    );
    const expectedIds = Array.from(
      { length: reviewerCount },
      (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );

    let inFlight = 0;
    let peakInFlight = 0;
    const track = async <T>(ms: number, fn: () => T): Promise<T> => {
      inFlight += 1;
      if (inFlight > peakInFlight) {
        peakInFlight = inFlight;
      }
      try {
        await delay(ms);
        return fn();
      } finally {
        inFlight -= 1;
      }
    };

    mockRequestAzureDevOps.mock.mockImplementation((opts) => {
      const filterValue = String(
        opts.query?.['filterValue'] ?? '',
      ).toLowerCase();
      const idx = inputs.indexOf(filterValue);
      // Reverse delay so earlier indices finish slower than later indices
      const waitMs = 15 + (reviewerCount - idx) * 2;
      return track(waitMs, () => ({
        status: 200,
        headers: {},
        data: {
          value: [
            {
              id: expectedIds[idx],
              providerDisplayName: `User ${idx}`,
              properties: { Mail: { $value: filterValue } },
            },
          ],
        },
      }));
    });

    mockGitApi.createPullRequestReviewer.mock.mockImplementation((body) => {
      const idx = expectedIds.indexOf(body.id ?? '');
      const waitMs = 15 + (reviewerCount - idx) * 2;
      return track(waitMs, () => ({
        ...(body.id !== undefined ? { id: body.id } : {}),
        isRequired: Boolean(body.isRequired),
        vote: 0,
      }));
    });

    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'add',
      reviewers: inputs,
    });

    assert.equal(res.action, 'add');
    assert.equal(res.hasErrors, false);
    assert.equal(res.results.length, reviewerCount);
    assert.equal(res.succeeded.length, reviewerCount);
    assert.equal(res.failed.length, 0);
    assert.deepEqual(
      res.results.map((r) => r.input),
      inputs,
    );
    assert.deepEqual(
      res.results.map((r) => r.id),
      expectedIds,
    );
    assert.ok(
      peakInFlight >= 2 && peakInFlight <= 5,
      `Expected peakInFlight between 2 and 5, got ${peakInFlight}`,
    );
  });

  void it('prefetches existing reviewers once on multi-reviewer update with omitted isRequired', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const track = async <T>(ms: number, fn: () => T): Promise<T> => {
      inFlight += 1;
      if (inFlight > peakInFlight) {
        peakInFlight = inFlight;
      }
      try {
        await delay(ms);
        return fn();
      } finally {
        inFlight -= 1;
      }
    };

    const emails = [
      'alice@example.com',
      'bob@example.com',
      'charlie@example.com',
      'dave@example.com',
      'eve@example.com',
      'frank@example.com',
    ];
    const ids = [
      ALICE_ID,
      BOB_ID,
      CHARLIE_ID,
      '44444444-4444-4444-8444-444444444444',
      '55555555-5555-4555-8555-555555555555',
      '66666666-6666-4666-8666-666666666666',
    ];

    mockRequestAzureDevOps.mock.mockImplementation((opts) => {
      const filterValue = String(
        opts.query?.['filterValue'] ?? '',
      ).toLowerCase();
      const idx = emails.indexOf(filterValue);
      return track(15, () => ({
        status: 200,
        headers: {},
        data: {
          value: [
            {
              id: ids[idx],
              providerDisplayName: filterValue,
              properties: { Mail: { $value: filterValue } },
            },
          ],
        },
      }));
    });

    const daveId = ids[3];
    assert.ok(daveId);
    mockGitApi.getPullRequestReviewers.mock.mockImplementation(() =>
      track(15, () => [
        {
          id: ALICE_ID.toUpperCase(),
          displayName: 'Alice',
          isRequired: true,
          vote: 0,
        },
        { id: BOB_ID, displayName: 'Bob', isRequired: false, vote: 0 },
        { id: daveId, displayName: 'Dave', isRequired: true, vote: 0 },
      ]),
    );

    mockGitApi.createPullRequestReviewer.mock.mockImplementation((body) =>
      track(15, () => ({
        ...(body.id !== undefined ? { id: body.id } : {}),
        isRequired: Boolean(body.isRequired),
        vote: 0,
      })),
    );

    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'update',
      reviewers: emails,
    });

    assert.equal(res.action, 'update');
    assert.equal(res.hasErrors, false);
    assert.equal(res.succeeded.length, emails.length);
    assert.equal(mockGitApi.getPullRequestReviewers.mock.callCount(), 1);
    assert.equal(mockGitApi.getPullRequestReviewer.mock.callCount(), 0);
    assert.ok(
      peakInFlight <= 5,
      `Expected total upstream peakInFlight <= 5, got ${peakInFlight}`,
    );

    const requiredByInput = new Map(
      res.results.map((r) => [r.input, r.reviewer?.isRequired]),
    );
    assert.equal(requiredByInput.get('alice@example.com'), true);
    assert.equal(requiredByInput.get('bob@example.com'), false);
    assert.equal(requiredByInput.get('charlie@example.com'), false);
    assert.equal(requiredByInput.get('dave@example.com'), true);
    assert.equal(requiredByInput.get('eve@example.com'), false);
    assert.equal(requiredByInput.get('frank@example.com'), false);
  });

  void it('falls back to per-entry getPullRequestReviewer when bulk prefetch fails or returns nullish', async () => {
    mockGitApi.getPullRequestReviewers.mock.mockImplementationOnce(() =>
      Promise.reject(new Error('list endpoint unavailable')),
    );
    mockGitApi.getPullRequestReviewer.mock.mockImplementation(
      (_repoId, _prId, reviewerId) =>
        Promise.resolve({
          id: reviewerId,
          isRequired: reviewerId === ALICE_ID,
          vote: 0,
        }),
    );

    const resOnError = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'update',
      reviewers: [ALICE_ID, BOB_ID],
    });

    assert.equal(resOnError.action, 'update');
    assert.equal(resOnError.hasErrors, false);
    assert.equal(mockGitApi.getPullRequestReviewers.mock.callCount(), 1);
    assert.equal(mockGitApi.getPullRequestReviewer.mock.callCount(), 2);
    assert.equal(resOnError.results[0]?.reviewer?.isRequired, true);
    assert.equal(resOnError.results[1]?.reviewer?.isRequired, false);

    mockGitApi.getPullRequestReviewers.mock.mockImplementationOnce(() =>
      Promise.resolve(undefined as unknown as IdentityRefWithVote[]),
    );

    const resOnNullish = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'update',
      reviewers: [ALICE_ID, BOB_ID],
    });

    assert.equal(resOnNullish.action, 'update');
    assert.equal(resOnNullish.hasErrors, false);
    assert.equal(mockGitApi.getPullRequestReviewers.mock.callCount(), 2);
    assert.equal(mockGitApi.getPullRequestReviewer.mock.callCount(), 4);
    assert.equal(resOnNullish.results[0]?.reviewer?.isRequired, true);
    assert.equal(resOnNullish.results[1]?.reviewer?.isRequired, false);
  });

  void it('runs duplicate entries targeting the same resolved GUID sequentially in input order', async () => {
    const activePerGuid = new Map<string, number>();
    let maxConcurrentForCharlie = 0;
    const charlieEvents: string[] = [];

    mockGitApi.createPullRequestReviewer.mock.mockImplementation(
      async (body) => {
        const key = (body.id ?? '').toLowerCase();
        const active = (activePerGuid.get(key) ?? 0) + 1;
        activePerGuid.set(key, active);

        if (key === CHARLIE_ID) {
          if (active > maxConcurrentForCharlie) {
            maxConcurrentForCharlie = active;
          }
          charlieEvents.push(`start:${String(body.isRequired)}`);
        }

        // First duplicate takes longer to surface any accidental overlap
        const waitMs = key === CHARLIE_ID && body.isRequired === true ? 25 : 10;
        await delay(waitMs);

        if (key === CHARLIE_ID) {
          charlieEvents.push(`end:${String(body.isRequired)}`);
        }
        activePerGuid.set(key, (activePerGuid.get(key) ?? 1) - 1);

        return {
          ...(body.id !== undefined ? { id: body.id } : {}),
          isRequired: Boolean(body.isRequired),
          vote: 0,
        };
      },
    );

    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'add',
      reviewers: [
        { reviewer: 'charlie@example.com', isRequired: true },
        { id: ALICE_ID, isRequired: true },
        { id: CHARLIE_ID.toUpperCase(), isRequired: false },
        { id: BOB_ID, isRequired: false },
        { id: CHARLIE_ID, isRequired: true },
      ],
    });

    assert.equal(res.action, 'add');
    assert.equal(res.hasErrors, false);
    assert.equal(res.results.length, 5);
    assert.equal(maxConcurrentForCharlie, 1);
    assert.deepEqual(charlieEvents, [
      'start:true',
      'end:true',
      'start:false',
      'end:false',
      'start:true',
      'end:true',
    ]);
    assert.deepEqual(
      res.results.map((r) => r.input),
      [
        'charlie@example.com',
        ALICE_ID,
        CHARLIE_ID.toUpperCase(),
        BOB_ID,
        CHARLIE_ID,
      ],
    );
  });

  void it('preserves deterministic ordering for partial failures across identity resolution and mutation', async () => {
    mockGitApi.createPullRequestReviewer.mock.mockImplementation(
      async (body) => {
        if (body.id === BOB_ID) {
          await delay(5);
          throw Object.assign(new Error('Permission denied'), {
            statusCode: 403,
          });
        }
        await delay(20);
        return {
          ...(body.id !== undefined ? { id: body.id } : {}),
          isRequired: Boolean(body.isRequired),
          vote: 0,
        };
      },
    );

    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'add',
      reviewers: [
        'nobody@example.com',
        ALICE_ID,
        BOB_ID,
        'ambiguous@example.com',
        'charlie@example.com',
      ],
    });

    assert.equal(res.action, 'add');
    assert.equal(res.hasErrors, true);
    assert.deepEqual(
      res.results.map((r) => ({ input: r.input, status: r.status })),
      [
        { input: 'nobody@example.com', status: 'failed' },
        { input: ALICE_ID, status: 'succeeded' },
        { input: BOB_ID, status: 'failed' },
        { input: 'ambiguous@example.com', status: 'failed' },
        { input: 'charlie@example.com', status: 'succeeded' },
      ],
    );
    assert.deepEqual(
      res.succeeded.map((r) => r.input),
      [ALICE_ID, 'charlie@example.com'],
    );
    assert.deepEqual(
      res.failed.map((r) => r.input),
      ['nobody@example.com', BOB_ID, 'ambiguous@example.com'],
    );
    assert.equal(res.failed[0]?.id, undefined);
    assert.equal(res.failed[1]?.id, BOB_ID);
    assert.equal(res.failed[2]?.id, undefined);

    // Also verify all-fail aggregated error preserves deterministic input order
    await assert.rejects(
      () =>
        managePullRequestReviewers(mockCtx, {
          projectId: 'DemoProject',
          repositoryId: 'DemoRepo',
          pullRequestId: 42,
          action: 'add',
          reviewers: ['nobody@example.com', BOB_ID, 'ambiguous@example.com'],
        }),
      (err: unknown) => {
        if (!(err instanceof Error)) {
          return false;
        }
        const nobodyIdx = err.message.indexOf('nobody@example.com');
        const bobIdx = err.message.indexOf(BOB_ID);
        const ambigIdx = err.message.indexOf('ambiguous@example.com');
        return nobodyIdx >= 0 && nobodyIdx < bobIdx && bobIdx < ambigIdx;
      },
    );
  });

  void it('benchmark: reduces 10-reviewer bulk update latency and GET calls compared to serial baseline', async () => {
    const reviewerCount = 10;
    const simulatedLatencyMs = 20;
    const emails = Array.from(
      { length: reviewerCount },
      (_, i) => `bench${i}@example.com`,
    );
    const ids = Array.from(
      { length: reviewerCount },
      (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );

    let inFlight = 0;
    let peakInFlight = 0;
    const simulateNetwork = async <T>(fn: () => T): Promise<T> => {
      inFlight += 1;
      if (inFlight > peakInFlight) {
        peakInFlight = inFlight;
      }
      try {
        await delay(simulatedLatencyMs);
        return fn();
      } finally {
        inFlight -= 1;
      }
    };

    mockRequestAzureDevOps.mock.mockImplementation((opts) => {
      const filterValue = String(
        opts.query?.['filterValue'] ?? '',
      ).toLowerCase();
      const idx = emails.indexOf(filterValue);
      return simulateNetwork(() => ({
        status: 200,
        headers: {},
        data: {
          value: [
            {
              id: ids[idx],
              providerDisplayName: `Bench ${idx}`,
              properties: { Mail: { $value: filterValue } },
            },
          ],
        },
      }));
    });

    mockGitApi.getPullRequestReviewers.mock.mockImplementation(() =>
      simulateNetwork(() =>
        ids.map((id, idx) => ({
          id,
          displayName: `Bench ${idx}`,
          isRequired: idx % 2 === 0,
          vote: 0,
        })),
      ),
    );

    mockGitApi.getPullRequestReviewer.mock.mockImplementation(
      (_repoId, _prId, reviewerId) =>
        simulateNetwork(() => ({
          id: reviewerId,
          isRequired: ids.indexOf(reviewerId) % 2 === 0,
          vote: 0,
        })),
    );

    mockGitApi.createPullRequestReviewer.mock.mockImplementation((body) =>
      simulateNetwork(() => ({
        ...(body.id !== undefined ? { id: body.id } : {}),
        isRequired: Boolean(body.isRequired),
        vote: 0,
      })),
    );

    // Baseline serial simulation: 10 reviewers x (identity + getPullRequestReviewer + createPullRequestReviewer)
    const serialStart = performance.now();
    for (const email of emails) {
      const idRes = await mockRequestAzureDevOps({
        url: 'https://vssps.dev.azure.com/contoso/_apis/identities',
        query: { filterValue: email },
        context: 'serial baseline',
      });
      const firstMatch = (idRes.data as { value: Array<{ id: string }> })
        .value[0];
      assert.ok(firstMatch);
      const resolvedId = firstMatch.id;
      const existing = await mockGitApi.getPullRequestReviewer(
        'DemoRepo',
        42,
        resolvedId,
        'DemoProject',
      );
      await mockGitApi.createPullRequestReviewer(
        { id: resolvedId, isRequired: Boolean(existing?.isRequired) },
        'DemoRepo',
        42,
        resolvedId,
        'DemoProject',
      );
    }
    const serialElapsedMs = performance.now() - serialStart;
    const serialGetCalls =
      mockGitApi.getPullRequestReviewer.mock.callCount() +
      mockGitApi.getPullRequestReviewers.mock.callCount();

    mockRequestAzureDevOps.mock.resetCalls();
    mockGitApi.getPullRequestReviewers.mock.resetCalls();
    mockGitApi.getPullRequestReviewer.mock.resetCalls();
    mockGitApi.createPullRequestReviewer.mock.resetCalls();
    peakInFlight = 0;

    // Post-fix concurrent pipeline
    const concurrentStart = performance.now();
    const res = await managePullRequestReviewers(mockCtx, {
      projectId: 'DemoProject',
      repositoryId: 'DemoRepo',
      pullRequestId: 42,
      action: 'update',
      reviewers: emails,
    });
    const concurrentElapsedMs = performance.now() - concurrentStart;
    const concurrentGetListCalls =
      mockGitApi.getPullRequestReviewers.mock.callCount();
    const concurrentGetSingleCalls =
      mockGitApi.getPullRequestReviewer.mock.callCount();

    assert.equal(res.action, 'update');
    assert.equal(res.hasErrors, false);
    assert.equal(res.succeeded.length, reviewerCount);
    assert.equal(serialGetCalls, reviewerCount);
    assert.equal(concurrentGetListCalls, 1);
    assert.equal(concurrentGetSingleCalls, 0);
    assert.ok(
      peakInFlight >= 2 && peakInFlight <= 5,
      `Expected peakInFlight in [2, 5], got ${peakInFlight}`,
    );
    assert.ok(
      serialElapsedMs >= 400,
      `Expected serial baseline >= 400ms, got ${serialElapsedMs.toFixed(1)}ms`,
    );
    assert.ok(
      concurrentElapsedMs < serialElapsedMs * 0.4,
      `Expected concurrent runtime (${concurrentElapsedMs.toFixed(1)}ms) to be <40% of serial baseline (${serialElapsedMs.toFixed(1)}ms)`,
    );
  });
});
