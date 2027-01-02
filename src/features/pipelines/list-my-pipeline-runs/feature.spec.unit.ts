import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { listMyPipelineRuns } from './feature.ts';

void describe('listMyPipelineRuns handler unit tests', () => {
  function makeSession(buildApi: Record<string, unknown>) {
    const mockWebApi = {
      connect: mock.fn(() =>
        Promise.resolve({
          authenticatedUser: {
            id: '55555555-5555-4555-8555-555555555555',
            providerDisplayName: 'Ada Lovelace',
            properties: { Account: { $value: 'ada@contoso.com' } },
          },
        }),
      ),
      getBuildApi: mock.fn(() => Promise.resolve(buildApi)),
    } as unknown as WebApi;

    return createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        defaultProject: 'Demo',
      },
      { webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)) },
    );
  }

  void it('passes requestedFor, pipelineIds, status, result, branch, and continuationToken to buildApi.getBuilds', async () => {
    const getBuilds = mock.fn((..._args: unknown[]) =>
      Promise.resolve(
        Object.assign(
          [
            {
              id: 700,
              buildNumber: '20261212.7',
              definition: { id: 3, name: 'Deploy' },
              status: 2,
              result: 8,
              sourceBranch: 'refs/heads/main',
              queueTime: new Date('2026-12-12T12:00:00Z'),
            },
          ],
          { continuationToken: 'next-tok' },
        ),
      ),
    );

    const ctx = makeSession({ getBuilds });
    const res = await listMyPipelineRuns(ctx, {
      pipelineIds: [3, 4],
      branch: 'main',
      status: 'completed',
      result: 'failed',
      top: 15,
      continuationToken: 'prev-tok',
    });

    assert.strictEqual(getBuilds.mock.callCount(), 1);
    const args = getBuilds.mock.calls[0]?.arguments;
    assert.strictEqual(args?.[0], 'Demo');
    assert.deepStrictEqual(args?.[1], [3, 4]);
    assert.strictEqual(args?.[6], 'ada@contoso.com');
    assert.strictEqual(args?.[8], 2);
    assert.strictEqual(args?.[9], 8);
    assert.strictEqual(args?.[12], 15);
    assert.strictEqual(args?.[13], 'prev-tok');
    assert.strictEqual(args?.[16], 4);
    assert.strictEqual(args?.[17], 'refs/heads/main');

    assert.strictEqual(res.count, 1);
    assert.strictEqual(res.hasMore, true);
    assert.strictEqual(res.continuationToken, 'next-tok');
    assert.strictEqual(res.runs[0]?.result, 'failed');
  });

  void it('maps authentication, not-found, and generic errors to AzureDevOpsError subclasses', async () => {
    const authCtx = makeSession({
      getBuilds: mock.fn(() => Promise.reject(new Error('401 Unauthorized'))),
    });
    await assert.rejects(
      () => listMyPipelineRuns(authCtx),
      AzureDevOpsAuthenticationError,
    );

    const notFoundCtx = makeSession({
      getBuilds: mock.fn(() => Promise.reject(new Error('404 not found'))),
    });
    await assert.rejects(
      () => listMyPipelineRuns(notFoundCtx),
      AzureDevOpsResourceNotFoundError,
    );

    const genericCtx = makeSession({
      getBuilds: mock.fn(() => Promise.reject(new Error('boom'))),
    });
    await assert.rejects(
      () => listMyPipelineRuns(genericCtx),
      AzureDevOpsError,
    );
  });
});
