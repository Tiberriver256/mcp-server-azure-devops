import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { Mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import type { BuildArtifact } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import type { FileContainerItem } from 'azure-devops-node-api/interfaces/FileContainerInterfaces.js';
import {
  ContainerItemStatus,
  ContainerItemType,
} from 'azure-devops-node-api/interfaces/FileContainerInterfaces.js';
import {
  GetArtifactExpandOptions,
  RunResult,
  RunState,
} from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';
import { getPipelineRun } from './feature.ts';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { buildTestZip } from '../../../shared/test/zip-builder.ts';
import type { Run } from '../types.ts';

type RestGetFn = (
  url: string,
  options?: unknown,
) => Promise<{
  statusCode: number;
  result: unknown;
  headers: Record<string, string>;
}>;
type GetBuildFn = (projectId: string, runId: number) => Promise<unknown>;

void describe('getPipelineRun unit', () => {
  let mockConnection: WebApi;
  let mockRestGet: Mock<RestGetFn>;
  let mockGetBuild: Mock<GetBuildFn>;

  const baseRun: Run = {
    id: 200,
    name: 'Run 200',
    createdDate: new Date('2024-02-01T10:00:00Z'),
    state: RunState.Completed,
    result: RunResult.Succeeded,
    url: 'https://dev.azure.com/org/project/_apis/pipelines/runs/200',
    _links: {
      web: { href: 'https://dev.azure.com/org/project/pipelines/run/200' },
    },
    pipeline: { id: 42 },
  };

  beforeEach(() => {
    mockRestGet = mock.fn<RestGetFn>(() =>
      Promise.reject(new Error('Unexpected rest.get call')),
    );
    mockGetBuild = mock.fn<GetBuildFn>(() =>
      Promise.reject(new Error('not found')),
    );

    const mockPipelinesApi = {
      rest: { get: mockRestGet },
      createRequestOptions: mock.fn(() => ({
        acceptHeader: 'application/json',
      })),
      formatResponse: mock.fn((result: unknown) => result),
    };

    const mockBuildApi = {
      getBuild: mockGetBuild,
    };

    mockConnection = {
      serverUrl: 'https://dev.azure.com/testorg',
      getPipelinesApi: mock.fn(() => Promise.resolve(mockPipelinesApi)),
      getBuildApi: mock.fn(() => Promise.resolve(mockBuildApi)),
    } as unknown as WebApi;
  });

  void it('returns run details', async () => {
    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: baseRun,
        headers: {},
      }),
    );

    const run = await getPipelineRun(mockConnection, {
      projectId: 'test-project',
      runId: 200,
      pipelineId: 42,
    });

    assert.deepStrictEqual(run, baseRun);
    assert.strictEqual(mockRestGet.mock.callCount(), 1);
    const requestUrl = mockRestGet.mock.calls[0]?.arguments[0];
    assert.ok(requestUrl);
    assert.ok(requestUrl.includes('/_apis/pipelines/42/runs/200'));
    assert.ok(requestUrl.includes('api-version=7.1'));
  });

  void it('uses build API to resolve pipeline id when not provided', async () => {
    mockGetBuild.mock.mockImplementation(() =>
      Promise.resolve({ definition: { id: 123 } }),
    );
    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: baseRun,
        headers: {},
      }),
    );

    await getPipelineRun(mockConnection, {
      projectId: 'test-project',
      runId: 200,
    });

    assert.strictEqual(mockGetBuild.mock.callCount(), 1);
    assert.deepStrictEqual(mockGetBuild.mock.calls[0]?.arguments, [
      'test-project',
      200,
    ]);
    assert.strictEqual(mockRestGet.mock.callCount(), 1);
    const requestUrl = mockRestGet.mock.calls[0]?.arguments[0];
    assert.ok(requestUrl);
    assert.ok(requestUrl.includes('/pipelines/123/runs/200'));
  });

  void it('validates pipeline membership when provided', async () => {
    mockRestGet.mock.mockImplementationOnce(
      () =>
        Promise.resolve({
          statusCode: 200,
          result: { ...baseRun, pipeline: { id: '42' } },
          headers: {},
        }),
      0,
    );

    const run = await getPipelineRun(mockConnection, {
      projectId: 'test-project',
      runId: 200,
      pipelineId: 42,
    });

    assert.strictEqual(run.pipeline?.id, '42');
  });

  void it('throws resource not found when pipeline guard fails', async () => {
    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: { ...baseRun, pipeline: { id: 99 } },
        headers: {},
      }),
    );

    await assert.rejects(
      () =>
        getPipelineRun(mockConnection, {
          projectId: 'test-project',
          runId: 200,
          pipelineId: 42,
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('throws resource not found when pipeline information is missing but guard provided', async () => {
    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: { ...baseRun, pipeline: undefined },
        headers: {},
      }),
    );

    await assert.rejects(
      () =>
        getPipelineRun(mockConnection, {
          projectId: 'test-project',
          runId: 200,
          pipelineId: 42,
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('throws resource not found when API returns 404', async () => {
    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 404,
        result: null,
        headers: {},
      }),
    );

    await assert.rejects(
      () =>
        getPipelineRun(mockConnection, {
          projectId: 'test-project',
          runId: 404,
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('throws resource not found without calling non-spec /pipelines/runs/{runId} when pipelineId cannot be resolved', async () => {
    await assert.rejects(
      () =>
        getPipelineRun(mockConnection, {
          projectId: 'test-project',
          runId: 200,
        }),
      AzureDevOpsResourceNotFoundError,
    );
    assert.strictEqual(mockRestGet.mock.callCount(), 0);
  });

  void it('maps authentication errors', async () => {
    mockRestGet.mock.mockImplementation(() =>
      Promise.reject(new Error('Unauthorized 401')),
    );

    await assert.rejects(
      () =>
        getPipelineRun(mockConnection, {
          projectId: 'test-project',
          runId: 200,
          pipelineId: 42,
        }),
      AzureDevOpsAuthenticationError,
    );
  });

  void it('wraps unexpected errors', async () => {
    mockRestGet.mock.mockImplementation(() =>
      Promise.reject(new Error('Something went wrong')),
    );

    await assert.rejects(
      () =>
        getPipelineRun(mockConnection, {
          projectId: 'test-project',
          runId: 200,
          pipelineId: 42,
        }),
      AzureDevOpsError,
    );
  });

  void it('returns lightweight artifact metadata by default with 0 ZIP bytes transferred and zero enrichment calls', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'logs-container',
      source: 'source-container',
      resource: {
        type: 'Container',
        data: '#/101/logs-container',
        downloadUrl: 'https://dev.azure.com/testorg/logs-container.zip',
        url: 'https://dev.azure.com/testorg/logs-container',
      },
    };
    const pipelineArtifact: BuildArtifact = {
      name: 'build-drop',
      source: 'source-pipeline',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl: 'https://dev.azure.com/testorg/build-drop.zip',
        url: 'https://dev.azure.com/testorg/build-drop',
      },
    };

    const zipBuffer = buildTestZip([
      { name: 'build-drop/bundle.js', content: 'x'.repeat(4096) },
    ]);
    const arrayBuffer = zipBuffer.buffer.slice(
      zipBuffer.byteOffset,
      zipBuffer.byteOffset + zipBuffer.byteLength,
    );

    let transferredZipBytes = 0;
    const httpGet = mock.fn(() => {
      transferredZipBytes += arrayBuffer.byteLength;
      return Promise.resolve({
        status: 200,
        headers: {},
        data: arrayBuffer,
      });
    });
    const getArtifact = mock.fn(() => Promise.resolve({}));
    const getItems = mock.fn(() => Promise.resolve([]));
    const getFileContainerApi = mock.fn(() => Promise.resolve({ getItems }));

    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: baseRun,
        headers: {},
      }),
    );

    const mockPipelinesApi = {
      rest: { get: mockRestGet },
      createRequestOptions: mock.fn(() => ({
        acceptHeader: 'application/json',
      })),
      formatResponse: mock.fn((result: unknown) => result),
      getArtifact,
    };
    const mockBuildApi = {
      getBuild: mockGetBuild,
      getArtifacts: mock.fn(() =>
        Promise.resolve([containerArtifact, pipelineArtifact]),
      ),
    };
    const connectionWithArtifacts = {
      serverUrl: 'https://dev.azure.com/testorg',
      getPipelinesApi: mock.fn(() => Promise.resolve(mockPipelinesApi)),
      getBuildApi: mock.fn(() => Promise.resolve(mockBuildApi)),
      getFileContainerApi,
    } as unknown as WebApi;
    const mockCtx = {
      config: {},
      resolveProjectId: (id?: string) => id ?? 'test-project',
      http: { get: httpGet },
      getAuthHeader: mock.fn(() => Promise.resolve('Basic dGVzdA==')),
    } as unknown as ToolContext;

    const run = await getPipelineRun(
      connectionWithArtifacts,
      {
        projectId: 'test-project',
        runId: 200,
        pipelineId: 42,
      },
      mockCtx,
    );

    assert.strictEqual(transferredZipBytes, 0);
    assert.strictEqual(httpGet.mock.callCount(), 0);
    assert.strictEqual(getArtifact.mock.callCount(), 0);
    assert.strictEqual(getItems.mock.callCount(), 0);
    assert.strictEqual(getFileContainerApi.mock.callCount(), 0);
    assert.deepStrictEqual(run.artifacts, [
      {
        name: 'logs-container',
        type: 'Container',
        source: 'source-container',
        downloadUrl: 'https://dev.azure.com/testorg/logs-container.zip',
        resourceUrl: 'https://dev.azure.com/testorg/logs-container',
        containerId: 101,
        rootPath: 'logs-container',
      },
      {
        name: 'build-drop',
        type: 'PipelineArtifact',
        source: 'source-pipeline',
        downloadUrl: 'https://dev.azure.com/testorg/build-drop.zip',
        resourceUrl: 'https://dev.azure.com/testorg/build-drop',
        containerId: undefined,
        rootPath: undefined,
      },
    ]);
  });

  void it('populates Container and PipelineArtifact items when includeArtifactFiles is true without SignedContent on Container', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'logs-container',
      source: 'source-container',
      resource: {
        type: 'Container',
        data: '#/101/logs-container',
        downloadUrl: 'https://dev.azure.com/testorg/logs-container.zip',
      },
    };
    const pipelineArtifact: BuildArtifact = {
      name: 'build-drop',
      source: 'source-pipeline',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl: 'https://dev.azure.com/testorg/build-drop.zip',
      },
    };

    const zipBuffer = buildTestZip([
      { name: 'build-drop/dist/app.js', content: 'console.log(1);' },
    ]);
    const arrayBuffer = zipBuffer.buffer.slice(
      zipBuffer.byteOffset,
      zipBuffer.byteOffset + zipBuffer.byteLength,
    );

    const httpGet = mock.fn(() =>
      Promise.resolve({
        status: 200,
        headers: {},
        data: arrayBuffer,
      }),
    );
    const getArtifact = mock.fn(() =>
      Promise.resolve({
        signedContent: {
          url: 'https://artprodcus3.artifacts.visualstudio.com/build-drop.zip',
        },
      }),
    );
    const getItems = mock.fn(() =>
      Promise.resolve<FileContainerItem[]>([
        {
          containerId: 101,
          path: 'logs-container/output.log',
          itemType: ContainerItemType.File,
          status: ContainerItemStatus.Created,
          fileLength: 128,
        },
      ]),
    );

    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: baseRun,
        headers: {},
      }),
    );

    const mockPipelinesApi = {
      rest: { get: mockRestGet },
      createRequestOptions: mock.fn(() => ({
        acceptHeader: 'application/json',
      })),
      formatResponse: mock.fn((result: unknown) => result),
      getArtifact,
    };
    const mockBuildApi = {
      getBuild: mockGetBuild,
      getArtifacts: mock.fn(() =>
        Promise.resolve([containerArtifact, pipelineArtifact]),
      ),
    };
    const connectionWithArtifacts = {
      serverUrl: 'https://dev.azure.com/testorg',
      getPipelinesApi: mock.fn(() => Promise.resolve(mockPipelinesApi)),
      getBuildApi: mock.fn(() => Promise.resolve(mockBuildApi)),
      getFileContainerApi: mock.fn(() => Promise.resolve({ getItems })),
    } as unknown as WebApi;
    const mockCtx = {
      config: {},
      resolveProjectId: (id?: string) => id ?? 'test-project',
      http: { get: httpGet },
      getAuthHeader: mock.fn(() => Promise.resolve('Basic dGVzdA==')),
    } as unknown as ToolContext;

    const run = await getPipelineRun(
      connectionWithArtifacts,
      {
        projectId: 'test-project',
        runId: 200,
        pipelineId: 42,
        includeArtifactFiles: true,
      },
      mockCtx,
    );

    assert.strictEqual(getArtifact.mock.callCount(), 1);
    assert.deepStrictEqual(getArtifact.mock.calls[0]?.arguments, [
      'test-project',
      42,
      200,
      'build-drop',
      GetArtifactExpandOptions.SignedContent,
    ]);
    assert.strictEqual(httpGet.mock.callCount(), 1);
    assert.strictEqual(run.artifacts?.length, 2);
    assert.deepStrictEqual(run.artifacts?.[0].items, [
      { path: 'output.log', itemType: 'file', size: 128 },
    ]);
    assert.strictEqual(run.artifacts?.[0].signedContentUrl, undefined);
    assert.deepStrictEqual(run.artifacts?.[1].items, [
      { path: 'dist', itemType: 'folder' },
      { path: 'dist/app.js', itemType: 'file', size: 15 },
    ]);
    assert.strictEqual(
      run.artifacts?.[1].signedContentUrl,
      'https://artprodcus3.artifacts.visualstudio.com/build-drop.zip',
    );
  });
});
