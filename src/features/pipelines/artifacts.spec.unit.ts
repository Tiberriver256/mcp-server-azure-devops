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
import { GetArtifactExpandOptions } from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';
import { fetchRunArtifacts, MAX_ARTIFACT_ZIP_BYTES } from './artifacts.ts';
import { buildTestZip } from '../../shared/test/zip-builder.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';

void describe('fetchRunArtifacts', () => {
  const projectId = 'test-project';
  const runId = 123;

  let getBuildApi: Mock<() => Promise<unknown>>;
  let getFileContainerApi: Mock<() => Promise<unknown>>;
  let getPipelinesApi: Mock<() => Promise<unknown>>;
  let connection: WebApi;

  beforeEach(() => {
    getBuildApi = mock.fn<() => Promise<unknown>>(() =>
      Promise.resolve(undefined),
    );
    getFileContainerApi = mock.fn<() => Promise<unknown>>(() =>
      Promise.resolve(undefined),
    );
    getPipelinesApi = mock.fn<() => Promise<unknown>>(() =>
      Promise.resolve(undefined),
    );
    connection = {
      serverUrl: 'https://dev.azure.com/test-org',
      getBuildApi,
      getFileContainerApi,
      getPipelinesApi,
    } as unknown as WebApi;
  });

  void it('returns lightweight artifact summaries by default without listing files or fetching SignedContent', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'embedding-metrics',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/39106000/embedding-metrics',
        downloadUrl: 'https://dev.azure.com/test-org/container.zip',
        url: 'https://dev.azure.com/test-org/container',
      },
    };
    const pipelineArtifact: BuildArtifact = {
      name: 'embedding-batch',
      source: 'source-2',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl: 'https://dev.azure.com/test-org/pipeline-artifact.zip',
        url: 'https://dev.azure.com/test-org/pipeline-artifact',
      },
    };

    const getItems = mock.fn(() => Promise.resolve([]));
    const getArtifact = mock.fn(() => Promise.resolve({}));
    const httpGet = mock.fn(() =>
      Promise.reject(new Error('httpClient.get should not be called')),
    );
    const mockCtx = {
      http: { get: httpGet },
      getAuthHeader: mock.fn(() => Promise.resolve('Basic dGVzdA==')),
    } as unknown as ToolContext;

    getBuildApi.mock.mockImplementation(() =>
      Promise.resolve({
        getArtifacts: mock.fn(() =>
          Promise.resolve([containerArtifact, pipelineArtifact]),
        ),
      }),
    );
    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({ getItems }),
    );
    getPipelinesApi.mock.mockImplementation(() =>
      Promise.resolve({ getArtifact }),
    );

    const artifacts = await fetchRunArtifacts(
      connection,
      projectId,
      runId,
      42,
      mockCtx,
    );

    assert.strictEqual(artifacts.length, 2);
    assert.deepStrictEqual(artifacts[0], {
      name: 'embedding-metrics',
      type: 'Container',
      source: 'source-1',
      downloadUrl: 'https://dev.azure.com/test-org/container.zip',
      resourceUrl: 'https://dev.azure.com/test-org/container',
      containerId: 39106000,
      rootPath: 'embedding-metrics',
    });
    assert.deepStrictEqual(artifacts[1], {
      name: 'embedding-batch',
      type: 'PipelineArtifact',
      source: 'source-2',
      downloadUrl: 'https://dev.azure.com/test-org/pipeline-artifact.zip',
      resourceUrl: 'https://dev.azure.com/test-org/pipeline-artifact',
      containerId: undefined,
      rootPath: undefined,
    });
    assert.strictEqual(getPipelinesApi.mock.callCount(), 0);
    assert.strictEqual(getArtifact.mock.callCount(), 0);
    assert.strictEqual(getFileContainerApi.mock.callCount(), 0);
    assert.strictEqual(getItems.mock.callCount(), 0);
    assert.strictEqual(httpGet.mock.callCount(), 0);
  });

  void it('lists container artifact items with relative paths when includeArtifactFiles is true', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'embedding-metrics',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/39106000/embedding-metrics',
        downloadUrl: 'https://dev.azure.com/test-org/artifact.zip',
        url: 'https://dev.azure.com/test-org/artifact',
      },
    };

    const items: FileContainerItem[] = [
      {
        containerId: 39106000,
        path: 'embedding-metrics',
        itemType: ContainerItemType.Folder,
        status: ContainerItemStatus.Created,
      },
      {
        containerId: 39106000,
        path: 'embedding-metrics/data',
        itemType: ContainerItemType.Folder,
        status: ContainerItemStatus.Created,
      },
      {
        containerId: 39106000,
        path: 'embedding-metrics/data/metrics.json',
        itemType: ContainerItemType.File,
        status: ContainerItemStatus.Created,
        fileLength: 2048,
      },
    ];

    getBuildApi.mock.mockImplementation(() =>
      Promise.resolve({
        getArtifacts: mock.fn(() => Promise.resolve([containerArtifact])),
      }),
    );

    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({
        getItems: mock.fn(() => Promise.resolve(items)),
      }),
    );

    const artifacts = await fetchRunArtifacts(
      connection,
      projectId,
      runId,
      undefined,
      undefined,
      true,
    );

    assert.strictEqual(artifacts.length, 1);
    assert.deepStrictEqual(artifacts[0].items, [
      { path: 'data', itemType: 'folder', size: undefined },
      { path: 'data/metrics.json', itemType: 'file', size: 2048 },
    ]);
    assert.strictEqual(artifacts[0].itemsTruncated, undefined);
  });

  void it('skips SignedContent requests for Container artifacts and artifacts with a numeric containerId when includeArtifactFiles is true', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'container-drop',
      source: 'source-container',
      resource: {
        type: 'Container',
        data: '#/39106000/container-drop',
        downloadUrl: 'https://dev.azure.com/test-org/container-drop.zip',
      },
    };
    const hybridArtifact: BuildArtifact = {
      name: 'hybrid-drop',
      source: 'source-hybrid',
      resource: {
        type: 'PipelineArtifact',
        data: '#/39106001/hybrid-drop',
        downloadUrl: 'https://dev.azure.com/test-org/hybrid-drop.zip',
      },
    };
    const pipelineArtifact: BuildArtifact = {
      name: 'pipeline-drop',
      source: 'source-pipeline',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl: 'https://dev.azure.com/test-org/pipeline-drop.zip',
      },
    };

    const zipBuffer = buildTestZip([
      { name: 'pipeline-drop/report.txt', content: 'ok' },
    ]);
    const arrayBuffer = zipBuffer.buffer.slice(
      zipBuffer.byteOffset,
      zipBuffer.byteOffset + zipBuffer.byteLength,
    );

    const getArtifact = mock.fn(
      (
        _project: string,
        _pipelineId: number,
        _runId: number,
        artifactName: string,
        _expand?: number,
      ) =>
        Promise.resolve({
          name: artifactName,
          signedContent: {
            url: `https://artprodcus3.artifacts.visualstudio.com/${artifactName}.zip`,
          },
        }),
    );
    const getItems = mock.fn(() =>
      Promise.resolve<FileContainerItem[]>([
        {
          containerId: 39106000,
          path: 'container-drop/info.txt',
          itemType: ContainerItemType.File,
          status: ContainerItemStatus.Created,
          fileLength: 10,
        },
      ]),
    );
    const httpGet = mock.fn(() =>
      Promise.resolve({
        status: 200,
        headers: {},
        data: arrayBuffer,
      }),
    );
    const mockCtx = {
      http: { get: httpGet },
      getAuthHeader: mock.fn(() => Promise.resolve('Basic dGVzdA==')),
    } as unknown as ToolContext;

    getBuildApi.mock.mockImplementation(() =>
      Promise.resolve({
        getArtifacts: mock.fn(() =>
          Promise.resolve([
            containerArtifact,
            hybridArtifact,
            pipelineArtifact,
          ]),
        ),
      }),
    );
    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({ getItems }),
    );
    getPipelinesApi.mock.mockImplementation(() =>
      Promise.resolve({ getArtifact }),
    );

    const artifacts = await fetchRunArtifacts(
      connection,
      projectId,
      runId,
      42,
      mockCtx,
      true,
    );

    assert.strictEqual(artifacts.length, 3);
    assert.strictEqual(getArtifact.mock.callCount(), 1);
    assert.deepStrictEqual(getArtifact.mock.calls[0]?.arguments, [
      projectId,
      42,
      runId,
      'pipeline-drop',
      GetArtifactExpandOptions.SignedContent,
    ]);
    assert.strictEqual(artifacts[0].signedContentUrl, undefined);
    assert.strictEqual(artifacts[1].signedContentUrl, undefined);
    assert.strictEqual(
      artifacts[2].signedContentUrl,
      'https://artprodcus3.artifacts.visualstudio.com/pipeline-drop.zip',
    );
  });

  void it('makes zero pipelinesApi.getArtifact calls when includeArtifactFiles is true and run only has Container artifacts', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'only-container',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/39106000/only-container',
      },
    };
    const getArtifact = mock.fn(() => Promise.resolve({}));
    getBuildApi.mock.mockImplementation(() =>
      Promise.resolve({
        getArtifacts: mock.fn(() => Promise.resolve([containerArtifact])),
      }),
    );
    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({
        getItems: mock.fn(() =>
          Promise.resolve<FileContainerItem[]>([
            {
              containerId: 39106000,
              path: 'only-container/file.txt',
              itemType: ContainerItemType.File,
              status: ContainerItemStatus.Created,
              fileLength: 4,
            },
          ]),
        ),
      }),
    );
    getPipelinesApi.mock.mockImplementation(() =>
      Promise.resolve({ getArtifact }),
    );

    const artifacts = await fetchRunArtifacts(
      connection,
      projectId,
      runId,
      42,
      undefined,
      true,
    );

    assert.strictEqual(artifacts.length, 1);
    assert.strictEqual(getPipelinesApi.mock.callCount(), 0);
    assert.strictEqual(getArtifact.mock.callCount(), 0);
    assert.deepStrictEqual(artifacts[0].items, [
      { path: 'file.txt', itemType: 'file', size: 4 },
    ]);
  });

  void it('lists pipeline artifact entries from zip content and sends auth only for same-origin URLs when includeArtifactFiles is true', async () => {
    const pipelineArtifact: BuildArtifact = {
      name: 'embedding-batch',
      source: 'source-2',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl:
          'https://dev.azure.com/test-org/_apis/resources/pipeline-artifact.zip',
        url: 'https://dev.azure.com/test-org/_apis/resources/pipeline-artifact',
      },
    };

    const zipBuffer = buildTestZip([
      { name: 'embedding-batch/logs/summary.json', content: '{"ok":true}' },
    ]);
    const arrayBuffer = zipBuffer.buffer.slice(
      zipBuffer.byteOffset,
      zipBuffer.byteOffset + zipBuffer.byteLength,
    );

    const httpGet = mock.fn(
      (_url: string, _options?: Record<string, unknown>) =>
        Promise.resolve({
          status: 200,
          headers: {},
          data: arrayBuffer,
        }),
    );
    const getAuthHeader = mock.fn(() => Promise.resolve('Basic dGVzdA=='));
    const mockCtx = {
      http: { get: httpGet },
      getAuthHeader,
    } as unknown as ToolContext;

    getBuildApi.mock.mockImplementation(() =>
      Promise.resolve({
        getArtifacts: mock.fn(() => Promise.resolve([pipelineArtifact])),
      }),
    );

    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({
        getItems: mock.fn(() => Promise.resolve([])),
      }),
    );

    const artifacts = await fetchRunArtifacts(
      connection,
      projectId,
      runId,
      undefined,
      mockCtx,
      true,
    );

    assert.strictEqual(getAuthHeader.mock.callCount(), 1);
    assert.strictEqual(httpGet.mock.callCount(), 1);
    const callArgs = httpGet.mock.calls[0]?.arguments;
    assert.ok(callArgs);
    assert.strictEqual(callArgs.length, 2);
    assert.strictEqual(
      callArgs[0],
      'https://dev.azure.com/test-org/_apis/resources/pipeline-artifact.zip',
    );
    assert.ok(callArgs[1]);
    assert.deepStrictEqual(callArgs[1].headers, {
      Authorization: 'Basic dGVzdA==',
    });
    assert.strictEqual(callArgs[1].responseType, 'arraybuffer');
    assert.strictEqual(callArgs[1].maxResponseBytes, MAX_ARTIFACT_ZIP_BYTES);

    assert.strictEqual(artifacts.length, 1);
    assert.deepStrictEqual(artifacts[0].items, [
      { path: 'logs', itemType: 'folder' },
      { path: 'logs/summary.json', itemType: 'file', size: 11 },
    ]);
    assert.strictEqual(artifacts[0].itemsTruncated, undefined);
  });

  void it('omits Authorization header when downloading from external signed URLs when includeArtifactFiles is true', async () => {
    const pipelineArtifact: BuildArtifact = {
      name: 'drop',
      source: 'source-3',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl: 'https://artprodcus3.artifacts.visualstudio.com/drop.zip',
      },
    };

    const zipBuffer = buildTestZip([{ name: 'drop/app.js', content: '1' }]);
    const arrayBuffer = zipBuffer.buffer.slice(
      zipBuffer.byteOffset,
      zipBuffer.byteOffset + zipBuffer.byteLength,
    );

    const httpGet = mock.fn(
      (_url: string, _options?: Record<string, unknown>) =>
        Promise.resolve({
          status: 200,
          headers: {},
          data: arrayBuffer,
        }),
    );
    const getAuthHeader = mock.fn(() => Promise.resolve('Basic c2VjcmV0'));
    const mockCtx = {
      http: { get: httpGet },
      getAuthHeader,
    } as unknown as ToolContext;

    getBuildApi.mock.mockImplementation(() =>
      Promise.resolve({
        getArtifacts: mock.fn(() => Promise.resolve([pipelineArtifact])),
      }),
    );

    const artifacts = await fetchRunArtifacts(
      connection,
      projectId,
      runId,
      undefined,
      mockCtx,
      true,
    );

    assert.strictEqual(getAuthHeader.mock.callCount(), 0);
    assert.strictEqual(httpGet.mock.callCount(), 1);
    const callArgs = httpGet.mock.calls[0]?.arguments;
    assert.ok(callArgs);
    assert.strictEqual(callArgs.length, 2);
    assert.strictEqual(
      callArgs[0],
      'https://artprodcus3.artifacts.visualstudio.com/drop.zip',
    );
    assert.ok(callArgs[1]);
    assert.deepStrictEqual(callArgs[1].headers, {});
    assert.strictEqual(callArgs[1].responseType, 'arraybuffer');
    assert.strictEqual(callArgs[1].maxResponseBytes, MAX_ARTIFACT_ZIP_BYTES);
    assert.deepStrictEqual(artifacts[0].items, [
      { path: 'app.js', itemType: 'file', size: 1 },
    ]);
  });
});
