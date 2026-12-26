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
import { GetPipelineRunSchema } from './schema.ts';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { buildTestZip } from '../../../shared/test/zip-builder.ts';
import { MAX_ITEMS_PER_ARTIFACT } from '../artifact-mapping.ts';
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

  void it('defaults includeArtifactFiles to false in GetPipelineRunSchema', () => {
    const parsed = GetPipelineRunSchema.parse({ runId: 200 });
    assert.strictEqual(parsed.includeArtifactFiles, false);

    const optIn = GetPipelineRunSchema.parse({
      runId: 200,
      includeArtifactFiles: true,
    });
    assert.strictEqual(optIn.includeArtifactFiles, true);
  });

  void it('returns artifact summaries without ZIP downloads or signed-URL calls by default', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'drop',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/100/drop',
        downloadUrl: 'https://dev.azure.com/testorg/drop.zip',
        url: 'https://dev.azure.com/testorg/drop',
      },
    };
    const pipelineArtifact: BuildArtifact = {
      name: 'bundle',
      source: 'source-2',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl: 'https://dev.azure.com/testorg/bundle.zip',
        url: 'https://dev.azure.com/testorg/bundle',
      },
    };

    const mockGetArtifacts = mock.fn(() =>
      Promise.resolve([containerArtifact, pipelineArtifact]),
    );
    const mockGetArtifact = mock.fn(() =>
      Promise.resolve({ signedContent: { url: 'https://signed.example/z' } }),
    );
    const mockGetContainerItems = mock.fn(() => Promise.resolve([]));
    const mockHttpGet = mock.fn(() =>
      Promise.reject(new Error('Unexpected http.get call')),
    );

    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: baseRun,
        headers: {},
      }),
    );

    const connectionWithArtifacts = {
      serverUrl: 'https://dev.azure.com/testorg',
      getPipelinesApi: mock.fn(() =>
        Promise.resolve({
          rest: { get: mockRestGet },
          createRequestOptions: mock.fn(() => ({
            acceptHeader: 'application/json',
          })),
          formatResponse: mock.fn((result: unknown) => result),
          getArtifact: mockGetArtifact,
        }),
      ),
      getBuildApi: mock.fn(() =>
        Promise.resolve({
          getBuild: mockGetBuild,
          getArtifacts: mockGetArtifacts,
        }),
      ),
      getFileContainerApi: mock.fn(() =>
        Promise.resolve({
          getItems: mockGetContainerItems,
        }),
      ),
    } as unknown as WebApi;

    const mockCtx = {
      resolveProjectId: (id?: string) => id ?? 'test-project',
      config: {},
      http: { get: mockHttpGet },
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

    assert.strictEqual(mockGetArtifacts.mock.callCount(), 1);
    assert.strictEqual(mockGetArtifact.mock.callCount(), 0);
    assert.strictEqual(mockGetContainerItems.mock.callCount(), 0);
    assert.strictEqual(mockHttpGet.mock.callCount(), 0);
    assert.strictEqual(run.artifacts?.length, 2);
    assert.strictEqual(run.artifacts?.[0]?.name, 'drop');
    assert.strictEqual(run.artifacts?.[0]?.items, undefined);
    assert.strictEqual(run.artifacts?.[1]?.name, 'bundle');
    assert.strictEqual(run.artifacts?.[1]?.items, undefined);
    assert.strictEqual(run.artifacts?.[1]?.signedContentUrl, undefined);
  });

  void it('checks pipelineId ownership before fetching artifacts so mismatched runs make zero artifact calls', async () => {
    const mockGetArtifacts = mock.fn(() => Promise.resolve([]));
    const mockGetArtifact = mock.fn(() => Promise.resolve({}));
    const mockHttpGet = mock.fn(() =>
      Promise.reject(new Error('Unexpected http.get call')),
    );

    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: { ...baseRun, pipeline: { id: 99 } },
        headers: {},
      }),
    );

    const connectionWithArtifacts = {
      serverUrl: 'https://dev.azure.com/testorg',
      getPipelinesApi: mock.fn(() =>
        Promise.resolve({
          rest: { get: mockRestGet },
          createRequestOptions: mock.fn(() => ({
            acceptHeader: 'application/json',
          })),
          formatResponse: mock.fn((result: unknown) => result),
          getArtifact: mockGetArtifact,
        }),
      ),
      getBuildApi: mock.fn(() =>
        Promise.resolve({
          getBuild: mockGetBuild,
          getArtifacts: mockGetArtifacts,
        }),
      ),
    } as unknown as WebApi;

    const mockCtx = {
      resolveProjectId: (id?: string) => id ?? 'test-project',
      config: {},
      http: { get: mockHttpGet },
      getAuthHeader: mock.fn(() => Promise.resolve('Basic dGVzdA==')),
    } as unknown as ToolContext;

    await assert.rejects(
      () =>
        getPipelineRun(
          connectionWithArtifacts,
          {
            projectId: 'test-project',
            runId: 200,
            pipelineId: 42,
            includeArtifactFiles: true,
          },
          mockCtx,
        ),
      AzureDevOpsResourceNotFoundError,
    );

    assert.strictEqual(mockGetArtifacts.mock.callCount(), 0);
    assert.strictEqual(mockGetArtifact.mock.callCount(), 0);
    assert.strictEqual(mockHttpGet.mock.callCount(), 0);
  });

  void it('expands Container and PipelineArtifact items and itemsTruncated when includeArtifactFiles is true', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'container-drop',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/500/container-drop',
        downloadUrl: 'https://dev.azure.com/testorg/container-drop.zip',
      },
    };
    const pipelineArtifact: BuildArtifact = {
      name: 'zip-bundle',
      source: 'source-2',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl: 'https://dev.azure.com/testorg/zip-bundle.zip',
      },
    };

    const containerItems: FileContainerItem[] = Array.from(
      { length: MAX_ITEMS_PER_ARTIFACT + 5 },
      (_, idx) => ({
        containerId: 500,
        path: `container-drop/file-${String(idx).padStart(3, '0')}.txt`,
        itemType: ContainerItemType.File,
        status: ContainerItemStatus.Created,
        fileLength: 10,
      }),
    );

    const zipEntries = Array.from(
      { length: MAX_ITEMS_PER_ARTIFACT + 2 },
      (_, idx) => ({
        name: `zip-bundle/entry-${String(idx).padStart(3, '0')}.log`,
        content: 'ok',
      }),
    );
    const zipBuffer = buildTestZip(zipEntries);
    const zipArrayBuffer = zipBuffer.buffer.slice(
      zipBuffer.byteOffset,
      zipBuffer.byteOffset + zipBuffer.byteLength,
    );

    const mockGetArtifacts = mock.fn(() =>
      Promise.resolve([containerArtifact, pipelineArtifact]),
    );
    const mockGetArtifact = mock.fn(
      (
        _projectId: string,
        _pipelineId: number,
        _runId: number,
        artifactName: string,
        _expandOptions: unknown,
      ) =>
        Promise.resolve({
          signedContent: {
            url: `https://signed.artifacts.example/${artifactName}.zip`,
          },
        }),
    );
    const mockGetContainerItems = mock.fn(() =>
      Promise.resolve(containerItems),
    );
    const mockHttpGet = mock.fn(() =>
      Promise.resolve({
        status: 200,
        headers: {},
        data: zipArrayBuffer,
      }),
    );

    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: baseRun,
        headers: {},
      }),
    );

    const connectionWithArtifacts = {
      serverUrl: 'https://dev.azure.com/testorg',
      getPipelinesApi: mock.fn(() =>
        Promise.resolve({
          rest: { get: mockRestGet },
          createRequestOptions: mock.fn(() => ({
            acceptHeader: 'application/json',
          })),
          formatResponse: mock.fn((result: unknown) => result),
          getArtifact: mockGetArtifact,
        }),
      ),
      getBuildApi: mock.fn(() =>
        Promise.resolve({
          getBuild: mockGetBuild,
          getArtifacts: mockGetArtifacts,
        }),
      ),
      getFileContainerApi: mock.fn(() =>
        Promise.resolve({
          getItems: mockGetContainerItems,
        }),
      ),
    } as unknown as WebApi;

    const mockCtx = {
      resolveProjectId: (id?: string) => id ?? 'test-project',
      config: {},
      http: { get: mockHttpGet },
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

    assert.strictEqual(mockGetArtifacts.mock.callCount(), 1);
    // Only PipelineArtifact should request SignedContent; Container is skipped.
    assert.strictEqual(mockGetArtifact.mock.callCount(), 1);
    assert.deepStrictEqual(mockGetArtifact.mock.calls[0]?.arguments, [
      'test-project',
      42,
      200,
      'zip-bundle',
      GetArtifactExpandOptions.SignedContent,
    ]);
    assert.strictEqual(mockGetContainerItems.mock.callCount(), 1);
    assert.strictEqual(mockHttpGet.mock.callCount(), 1);

    assert.strictEqual(run.artifacts?.length, 2);
    const containerResult = run.artifacts?.[0];
    const pipelineResult = run.artifacts?.[1];
    assert.strictEqual(containerResult?.name, 'container-drop');
    assert.strictEqual(containerResult?.items?.length, MAX_ITEMS_PER_ARTIFACT);
    assert.strictEqual(containerResult?.itemsTruncated, true);
    assert.strictEqual(containerResult?.signedContentUrl, undefined);

    assert.strictEqual(pipelineResult?.name, 'zip-bundle');
    assert.strictEqual(pipelineResult?.items?.length, MAX_ITEMS_PER_ARTIFACT);
    assert.strictEqual(pipelineResult?.itemsTruncated, true);
    assert.strictEqual(
      pipelineResult?.signedContentUrl,
      'https://signed.artifacts.example/zip-bundle.zip',
    );
  });
});
