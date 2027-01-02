import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import {
  AzureDevOpsError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import {
  PIPELINE_APPROVALS_LOCATION_ID,
  clearPipelineApiVersionCache,
} from '../api-version.ts';
import { listMyPendingApprovals } from './feature.ts';

void describe('listMyPendingApprovals handler unit tests', () => {
  const userId = '88888888-8888-4888-8888-888888888888';

  beforeEach(() => {
    clearPipelineApiVersionCache();
  });

  function makeContext(params: {
    orgUrl: string;
    optionsLocations?: unknown[];
    requestData?: unknown;
    requestError?: Error;
    pipelinesApiError?: Error;
  }) {
    const pipelinesApi = {
      vsoClient: {
        restClient: {
          options: mock.fn(() =>
            Promise.resolve({
              statusCode: 200,
              result: { value: params.optionsLocations ?? [] },
            }),
          ),
        },
      },
    };
    const mockWebApi = {
      connect: mock.fn(() =>
        Promise.resolve({
          authenticatedUser: {
            id: userId,
            providerDisplayName: 'Ada',
          },
        }),
      ),
      getPipelinesApi: mock.fn(() =>
        params.pipelinesApiError
          ? Promise.reject(params.pipelinesApiError)
          : Promise.resolve(pipelinesApi),
      ),
    } as unknown as WebApi;

    const baseCtx = createAzureDevOpsSession(
      {
        organizationUrl: params.orgUrl,
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        defaultProject: 'Demo',
      },
      { webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)) },
    );

    const requestAzureDevOps = mock.fn(async <T = unknown>() => {
      if (params.requestError) {
        throw params.requestError;
      }
      return {
        status: 200,
        headers: {},
        data: (params.requestData ?? { value: [] }) as T,
      };
    });

    return {
      ctx: {
        ...baseCtx,
        requestAzureDevOps:
          requestAzureDevOps as unknown as typeof baseCtx.requestAzureDevOps,
      },
      requestAzureDevOps,
    };
  }

  void it('negotiates approvals api-version via OPTIONS /_apis/pipelines and orders pending approvals oldest-first', async () => {
    const { ctx, requestAzureDevOps } = makeContext({
      orgUrl: 'https://ado.corp/tfs/DefaultCollection',
      optionsLocations: [
        {
          id: PIPELINE_APPROVALS_LOCATION_ID,
          area: 'pipelines',
          resourceName: 'approvals',
          resourceVersion: 1,
          minVersion: '6.0',
          maxVersion: '6.0',
          releasedVersion: '0.0',
        },
      ],
      requestData: {
        value: [
          {
            id: 'appr-newer',
            status: 'pending',
            createdOn: '2026-12-12T12:00:00Z',
          },
          {
            id: 'appr-older',
            status: 'pending',
            createdOn: '2026-12-10T08:00:00Z',
          },
        ],
      },
    });

    const result = await listMyPendingApprovals(ctx, {
      state: 'pending',
      top: 50,
    });

    assert.strictEqual(requestAzureDevOps.mock.callCount(), 1);
    const reqArg = (
      requestAzureDevOps.mock.calls[0]?.arguments as unknown as Array<{
        url: string;
      }>
    )?.[0];
    assert.ok(reqArg);
    assert.ok(
      reqArg.url.includes('api-version=6.0-preview.1'),
      `Expected Server 2020 preview api-version, got: ${reqArg.url}`,
    );
    assert.ok(reqArg.url.includes(`userIds=${userId}`));
    assert.ok(reqArg.url.includes('state=pending'));
    assert.ok(reqArg.url.includes('$expand=steps'));

    assert.deepStrictEqual(
      result.approvals.map((a) => a.id),
      ['appr-older', 'appr-newer'],
    );
  });

  void it('throws clear AzureDevOpsValidationError on Server 2019 RTM when _apis/pipelines is absent', async () => {
    const { ctx } = makeContext({
      orgUrl: 'https://ado2019.corp/tfs/DefaultCollection',
      optionsLocations: [],
    });

    await assert.rejects(
      () => listMyPendingApprovals(ctx),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsValidationError);
        assert.match(err.message, /Server 2019/i);
        return true;
      },
    );
  });

  void it('maps VsoClient missing-location errors and generic failures cleanly', async () => {
    const { ctx: vsoErrCtx } = makeContext({
      orgUrl: 'https://ado2019b.corp/tfs/DefaultCollection',
      pipelinesApiError: new Error(
        `Failed to find api location for area: pipelines id: ${PIPELINE_APPROVALS_LOCATION_ID}`,
      ),
    });

    await assert.rejects(
      () => listMyPendingApprovals(vsoErrCtx),
      AzureDevOpsValidationError,
    );

    const { ctx: genericCtx } = makeContext({
      orgUrl: 'https://dev.azure.com/org',
      optionsLocations: [
        {
          id: PIPELINE_APPROVALS_LOCATION_ID,
          area: 'pipelines',
          resourceName: 'approvals',
          resourceVersion: 1,
          minVersion: '6.0',
          maxVersion: '7.1',
          releasedVersion: '7.1',
        },
      ],
      requestError: new Error('socket hang up'),
    });

    await assert.rejects(
      () => listMyPendingApprovals(genericCtx),
      AzureDevOpsError,
    );
  });
});
