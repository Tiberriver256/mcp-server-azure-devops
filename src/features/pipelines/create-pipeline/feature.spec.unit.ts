import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import {
  PIPELINES_LOCATION_ID,
  clearPipelineApiVersionCache,
} from '../api-version.ts';
import { createPipeline } from './feature.ts';

const REPO_UUID = '11111111-2222-3333-4444-555555555555';
const CONN_UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

void describe('createPipeline handler unit tests', () => {
  beforeEach(() => {
    clearPipelineApiVersionCache();
  });

  void it('resolves non-UUID azureReposGit repo name via gitApi.getRepository and negotiates api-version', async () => {
    const getRepository = mock.fn(async () => ({
      id: REPO_UUID,
      name: 'my-service',
    }));
    const requestAzureDevOps = mock.fn(async (..._args: unknown[]) => ({
      status: 200,
      headers: {},
      data: {
        id: 88,
        name: 'Service-CI',
        folder: '\\apps',
        revision: 1,
        url: 'https://dev.azure.com/org/MyProj/_apis/pipelines/88',
      },
    }));

    const ctx = {
      config: { apiVersion: '7.1' },
      baseUrls: { coreBaseUrl: 'https://dev.azure.com/org' },
      resolveProjectId: (p?: string) => p ?? 'MyProj',
      getWebApi: async () => ({
        getGitApi: async () => ({ getRepository }),
        getPipelinesApi: async () => ({
          vsoClient: {
            restClient: {
              options: async () => ({
                statusCode: 200,
                result: {
                  value: [
                    {
                      id: PIPELINES_LOCATION_ID,
                      area: 'pipelines',
                      resourceName: 'pipelines',
                      minVersion: '6.0',
                      maxVersion: '7.1',
                      releasedVersion: '7.1',
                      resourceVersion: 1,
                    },
                  ],
                },
              }),
            },
          },
        }),
      }),
      requestAzureDevOps,
    } as unknown as ToolContext;

    const result = await createPipeline(ctx, {
      name: 'Service-CI',
      folder: 'apps',
      yamlPath: '/azure-pipelines.yml',
      repositoryId: 'my-service',
    });

    assert.strictEqual(getRepository.mock.callCount(), 1);
    assert.strictEqual(requestAzureDevOps.mock.callCount(), 1);
    const firstCall = requestAzureDevOps.mock.calls[0];
    assert.ok(firstCall);
    const reqArg = firstCall.arguments[0] as {
      method: string;
      url: string;
      body: { configuration: { repository: { id: string; name: string } } };
    };
    assert.strictEqual(reqArg.method, 'POST');
    assert.strictEqual(
      reqArg.url,
      'https://dev.azure.com/org/MyProj/_apis/pipelines?api-version=7.1',
    );
    assert.strictEqual(reqArg.body.configuration.repository.id, REPO_UUID);
    assert.strictEqual(reqArg.body.configuration.repository.name, 'my-service');
    assert.strictEqual(result.id, 88);
    assert.strictEqual(result.repositoryName, 'my-service');
  });

  void it('throws clear AzureDevOpsValidationError on Server 2019 RTM (5.0) where _apis/pipelines is missing', async () => {
    const ctx = {
      config: { apiVersion: '5.0' },
      baseUrls: { coreBaseUrl: 'https://ado.corp/tfs/DefaultCollection' },
      resolveProjectId: () => 'Proj',
      getWebApi: async () => ({
        getPipelinesApi: async () => ({
          vsoClient: {
            restClient: {
              options: async () => ({
                statusCode: 200,
                result: { value: [] },
              }),
            },
          },
        }),
      }),
      requestAzureDevOps: async () => {
        throw new Error('should not be called');
      },
    } as unknown as ToolContext;

    await assert.rejects(
      () =>
        createPipeline(ctx, {
          name: 'CI',
          yamlPath: '/azure-pipelines.yml',
          repositoryId: REPO_UUID,
        }),
      (err: unknown) =>
        err instanceof AzureDevOpsValidationError &&
        err.message.includes('Server 2019'),
    );
  });

  void it('creates external GitHub pipeline without calling gitApi.getRepository', async () => {
    const requestAzureDevOps = mock.fn(async () => ({
      status: 200,
      headers: {},
      data: { id: 91, name: 'GH-CI', folder: '\\' },
    }));

    const ctx = {
      config: {},
      baseUrls: { coreBaseUrl: 'https://dev.azure.com/org' },
      resolveProjectId: () => 'Proj',
      getWebApi: async () => ({
        getPipelinesApi: async () => ({}),
      }),
      requestAzureDevOps,
    } as unknown as ToolContext;

    const result = await createPipeline(ctx, {
      name: 'GH-CI',
      yamlPath: '.azure/ci.yml',
      repositoryType: 'gitHub',
      repositoryId: 'owner/repo',
      serviceConnectionId: CONN_UUID,
    });

    assert.strictEqual(result.id, 91);
    assert.strictEqual(result.repositoryType, 'gitHub');
  });

  void it('throws AzureDevOpsResourceNotFoundError when repo lookup returns null and wraps unknown errors', async () => {
    const ctxMissingRepo = {
      config: {},
      baseUrls: { coreBaseUrl: 'https://dev.azure.com/org' },
      resolveProjectId: () => 'Proj',
      getWebApi: async () => ({
        getGitApi: async () => ({ getRepository: async () => null }),
      }),
    } as unknown as ToolContext;

    await assert.rejects(
      () =>
        createPipeline(ctxMissingRepo, {
          name: 'CI',
          yamlPath: 'ci.yml',
          repositoryId: 'missing-repo',
        }),
      AzureDevOpsResourceNotFoundError,
    );

    const ctxError = {
      config: {},
      baseUrls: { coreBaseUrl: 'https://dev.azure.com/org' },
      resolveProjectId: () => 'Proj',
      getWebApi: async () => ({
        getPipelinesApi: async () => ({}),
      }),
      requestAzureDevOps: async () => {
        throw new Error('unexpected 502');
      },
    } as unknown as ToolContext;

    await assert.rejects(
      () =>
        createPipeline(ctxError, {
          name: 'CI',
          yamlPath: 'ci.yml',
          repositoryId: REPO_UUID,
        }),
      (err: unknown) =>
        err instanceof AzureDevOpsError &&
        err.message.includes('unexpected 502'),
    );
  });
});
