import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import {
  buildMyApprovalsRequestUrl,
  normalizeMyApprovals,
  validateMyApprovalsTop,
} from './my-approvals.ts';

void describe('my-approvals pure core unit tests', () => {
  void it('validates top bounds cleanly', () => {
    assert.strictEqual(validateMyApprovalsTop(), 50);
    assert.strictEqual(validateMyApprovalsTop(100), 100);
    assert.throws(() => validateMyApprovalsTop(0), AzureDevOpsValidationError);
    assert.throws(
      () => validateMyApprovalsTop(101),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyApprovalsTop(2.5),
      AzureDevOpsValidationError,
    );
  });

  void it('builds encoded approvals query URL and rejects missing required parts', () => {
    const url = buildMyApprovalsRequestUrl({
      coreBaseUrl: 'https://ado.corp/tfs/DefaultCollection/',
      projectId: 'My Project',
      userId: 'user-guid-1',
      state: 'pending',
      top: 25,
      apiVersion: '7.0',
    });

    assert.strictEqual(
      url,
      'https://ado.corp/tfs/DefaultCollection/My%20Project/_apis/pipelines/approvals?userIds=user-guid-1&state=pending&$expand=steps&top=25&api-version=7.0',
    );

    assert.throws(
      () =>
        buildMyApprovalsRequestUrl({
          coreBaseUrl: '',
          projectId: 'Demo',
          userId: 'u1',
          state: 'pending',
          apiVersion: '7.1',
        }),
      AzureDevOpsValidationError,
    );
  });

  void it('normalizes approvals, extracts myStepStatus, filters by state, and orders oldest-first', () => {
    assert.throws(
      () =>
        normalizeMyApprovals([], {
          currentUserId: '   ',
          projectId: 'Demo',
          state: 'pending',
        }),
      AzureDevOpsValidationError,
    );

    const userId = '66666666-6666-4666-8666-666666666666';
    const payload = {
      value: [
        'not-an-object',
        { status: 'pending' }, // missing id
        {
          id: 'appr-b',
          status: 'pending',
          createdOn: '2026-12-12T10:00:00Z',
          lastModifiedOn: '2026-12-12T10:05:00Z',
          minRequiredApprovers: 2,
          executionOrder: 'anyOrder',
          instructions: 'Verify canary metrics',
          pipeline: {
            id: 42,
            name: 'Prod Deploy',
            owner: {
              id: 901,
              name: '20261212.1',
              url: 'https://dev.azure.com/org/Demo/_build/901',
            },
          },
          steps: [
            'skip-invalid-step',
            {
              assignedApprover: {},
              actualApprover: { uniqueName: 'other@contoso.com' },
              status: 'approved',
              comment: 'LGTM',
              initiatedOn: '2026-12-12T10:00:00Z',
              lastModifiedOn: '2026-12-12T10:01:00Z',
              order: 1,
            },
            {
              assignedApprover: {
                id: userId.toUpperCase(),
                displayName: 'Ada Lovelace',
                uniqueName: 'ada@contoso.com',
              },
              status: 'pending',
              order: 2,
            },
          ],
          _links: {
            self: {
              href: 'https://dev.azure.com/org/Demo/_apis/pipelines/approvals/appr-b',
            },
          },
        },
        {
          id: 'appr-a',
          status: 'pending',
          createdOn: '2026-12-12T10:00:00Z',
          pipeline: {},
          steps: [],
          _links: { self: {} },
          url: 'https://dev.azure.com/org/Demo/_apis/pipelines/approvals/appr-a',
        },
        {
          id: 'appr-oldest',
          status: 'pending',
          createdOn: '2026-12-10T09:00:00Z',
          instructions: '   ',
          pipeline: { owner: { id: 7 } },
          steps: [{}],
        },
        {
          id: 'appr-nodate-z',
          status: 'pending',
          createdOn: '   ',
        },
        {
          id: 'appr-nodate-a',
          status: 'pending',
          createdOn: 'not-a-date',
        },
        {
          id: 'appr-approved',
          status: 'approved',
          createdOn: '2026-12-09T00:00:00Z',
        },
        {
          id: 'appr-unknown-status',
        },
      ],
    };

    const pending = normalizeMyApprovals(payload, {
      currentUserId: userId,
      userDisplayName: 'Ada Lovelace',
      projectId: 'Demo',
      state: 'pending',
      top: 4,
    });

    assert.strictEqual(pending.userId, userId);
    assert.strictEqual(pending.userDisplayName, 'Ada Lovelace');
    assert.strictEqual(pending.state, 'pending');
    assert.strictEqual(pending.totalCount, 5);
    assert.strictEqual(pending.count, 4);
    assert.strictEqual(pending.hasMore, true);
    assert.deepStrictEqual(
      pending.approvals.map((a) => a.id),
      ['appr-oldest', 'appr-a', 'appr-b', 'appr-nodate-a'],
    );
    assert.strictEqual(pending.approvals[2]?.myStepStatus, 'pending');
    assert.strictEqual(pending.approvals[2]?.pipeline?.name, 'Prod Deploy');
    assert.strictEqual(pending.approvals[1]?.pipeline, undefined);
    assert.strictEqual(
      pending.approvals[1]?.url,
      'https://dev.azure.com/org/Demo/_apis/pipelines/approvals/appr-a',
    );

    const allArray = normalizeMyApprovals(
      [
        { id: 'x', status: 'approved', createdOn: '2026-12-10T00:00:00Z' },
        { id: 'x', status: 'approved', createdOn: '2026-12-10T00:00:00Z' },
        { id: 'y' },
      ],
      {
        currentUserId: userId,
        projectId: 'Demo',
        state: 'all',
        top: 10,
      },
    );
    assert.strictEqual(allArray.count, 3);
    assert.strictEqual(allArray.hasMore, false);
    assert.strictEqual(allArray.approvals[2]?.status, 'unknown');

    const emptyNull = normalizeMyApprovals(null, {
      currentUserId: userId,
      projectId: 'Demo',
      state: 'all',
    });
    assert.strictEqual(emptyNull.count, 0);
  });
});
