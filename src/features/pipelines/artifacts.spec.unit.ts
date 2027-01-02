import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { Mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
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

  void it('lists container artifact items with relative paths', async () => {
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

    const getItems = mock.fn(() => Promise.resolve(items));
    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({
        getItems,
      }),
    );

    const artifacts = await fetchRunArtifacts(connection, projectId, runId);

    assert.strictEqual(getItems.mock.callCount(), 1);
    assert.deepStrictEqual(getItems.mock.calls[0]?.arguments, [
      39106000,
      projectId,
      'embedding-metrics',
    ]);
    assert.strictEqual(artifacts.length, 1);
    assert.deepStrictEqual(artifacts[0]?.items, [
      { path: 'data', itemType: 'folder', size: undefined },
      { path: 'data/metrics.json', itemType: 'file', size: 2048 },
    ]);
    assert.strictEqual(artifacts[0]?.itemsTruncated, undefined);
  });

  void it('probes fallback container item paths concurrently with bounded concurrency when primary misses or fails', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'embedding-metrics',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/39106000/custom-root',
      },
    };

    const perCallDelayMs = 35;
    let inFlight = 0;
    let peakInFlight = 0;

    const getItems = mock.fn(
      async (
        _containerId: number,
        scope: string | undefined,
        itemPath: string | undefined,
      ): Promise<FileContainerItem[]> => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          await delay(perCallDelayMs);
          if (scope === projectId && itemPath === 'custom-root') {
            throw new Error('400 Bad Request');
          }
          if (scope === undefined && itemPath === undefined) {
            return [
              {
                containerId: 39106000,
                path: 'embedding-metrics/summary.json',
                itemType: ContainerItemType.File,
                status: ContainerItemStatus.Created,
                fileLength: 128,
              },
            ];
          }
          return [];
        } finally {
          inFlight -= 1;
        }
      },
    );

    getBuildApi.mock.mockImplementation(() =>
      Promise.resolve({
        getArtifacts: mock.fn(() => Promise.resolve([containerArtifact])),
      }),
    );
    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({ getItems }),
    );

    const start = performance.now();
    const artifacts = await fetchRunArtifacts(connection, projectId, runId);
    const elapsedMs = performance.now() - start;

    assert.strictEqual(getItems.mock.callCount(), 6);
    assert.ok(
      peakInFlight >= 2 && peakInFlight <= 3,
      `Expected bounded concurrency between 2 and 3, got ${peakInFlight}`,
    );
    // 6 serial calls at 35ms would take >= 210ms; 1 primary + 2 parallel waves takes ~105ms
    assert.ok(
      elapsedMs < perCallDelayMs * 5,
      `Expected bounded parallel fallback to beat serial latency, took ${elapsedMs.toFixed(1)}ms`,
    );
    assert.deepStrictEqual(artifacts[0]?.items, [
      { path: 'summary.json', itemType: 'file', size: 128 },
    ]);
  });

  void it('selects the highest-priority container listing deterministically when multiple fallback probes succeed', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'embedding-metrics',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/39106000/custom-root',
      },
    };

    const getItems = mock.fn(
      async (
        _containerId: number,
        scope: string | undefined,
        itemPath: string | undefined,
      ): Promise<FileContainerItem[]> => {
        if (scope === projectId && itemPath === 'custom-root') {
          return [];
        }
        // Higher-priority fallback (projectId, artifact.name) resolves slower
        if (scope === projectId && itemPath === 'embedding-metrics') {
          await delay(40);
          return [
            {
              containerId: 39106000,
              path: 'embedding-metrics/priority-winner.json',
              itemType: ContainerItemType.File,
              status: ContainerItemStatus.Created,
              fileLength: 64,
            },
          ];
        }
        // Lower-priority fallback (projectId, undefined) resolves faster
        if (scope === projectId && itemPath === undefined) {
          await delay(5);
          return [
            {
              containerId: 39106000,
              path: 'embedding-metrics/lower-priority.json',
              itemType: ContainerItemType.File,
              status: ContainerItemStatus.Created,
              fileLength: 32,
            },
          ];
        }
        return [];
      },
    );

    getBuildApi.mock.mockImplementation(() =>
      Promise.resolve({
        getArtifacts: mock.fn(() => Promise.resolve([containerArtifact])),
      }),
    );
    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({ getItems }),
    );

    const artifacts = await fetchRunArtifacts(connection, projectId, runId);

    assert.deepStrictEqual(artifacts[0]?.items, [
      { path: 'priority-winner.json', itemType: 'file', size: 64 },
    ]);
  });

  void it('lists pipeline artifact entries from zip content and sends auth only for same-origin URLs', async () => {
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
    assert.deepStrictEqual(callArgs[1]['headers'], {
      Authorization: 'Basic dGVzdA==',
    });
    assert.strictEqual(callArgs[1]['responseType'], 'arraybuffer');
    assert.strictEqual(callArgs[1]['maxResponseBytes'], MAX_ARTIFACT_ZIP_BYTES);

    assert.strictEqual(artifacts.length, 1);
    assert.deepStrictEqual(artifacts[0]?.items, [
      { path: 'logs', itemType: 'folder' },
      { path: 'logs/summary.json', itemType: 'file', size: 11 },
    ]);
    assert.strictEqual(artifacts[0]?.itemsTruncated, undefined);
  });

  void it('omits Authorization header when downloading from external signed URLs', async () => {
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
    assert.deepStrictEqual(callArgs[1]['headers'], {});
    assert.strictEqual(callArgs[1]['responseType'], 'arraybuffer');
    assert.strictEqual(callArgs[1]['maxResponseBytes'], MAX_ARTIFACT_ZIP_BYTES);
    assert.deepStrictEqual(artifacts[0]?.items, [
      { path: 'app.js', itemType: 'file', size: 1 },
    ]);
  });

  void it('returns mapped summaries without signed URLs, container queries, or ZIP downloads when includeItems is false', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'drop',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/39106000/drop',
        downloadUrl: 'https://dev.azure.com/test-org/drop.zip',
      },
    };
    const pipelineArtifact: BuildArtifact = {
      name: 'bundle',
      source: 'source-2',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl: 'https://dev.azure.com/test-org/bundle.zip',
      },
    };

    const getArtifact = mock.fn(() =>
      Promise.resolve({ signedContent: { url: 'https://signed.example/b' } }),
    );
    const getItems = mock.fn(() => Promise.resolve([]));
    const httpGet = mock.fn(() =>
      Promise.reject(new Error('Unexpected http.get call')),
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
    getPipelinesApi.mock.mockImplementation(() =>
      Promise.resolve({ getArtifact }),
    );
    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({ getItems }),
    );

    const artifacts = await fetchRunArtifacts(
      connection,
      projectId,
      runId,
      42,
      mockCtx,
      { includeItems: false },
    );

    assert.strictEqual(artifacts.length, 2);
    assert.strictEqual(artifacts[0]?.name, 'drop');
    assert.strictEqual(artifacts[0]?.items, undefined);
    assert.strictEqual(artifacts[1]?.name, 'bundle');
    assert.strictEqual(artifacts[1]?.items, undefined);
    assert.strictEqual(artifacts[1]?.signedContentUrl, undefined);
    assert.strictEqual(getPipelinesApi.mock.callCount(), 0);
    assert.strictEqual(getArtifact.mock.callCount(), 0);
    assert.strictEqual(getFileContainerApi.mock.callCount(), 0);
    assert.strictEqual(getItems.mock.callCount(), 0);
    assert.strictEqual(httpGet.mock.callCount(), 0);
  });

  void it('skips pipelinesApi.getArtifact SignedContent requests for Container artifacts when includeItems is true', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'container-only',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/39106000/container-only',
        downloadUrl: 'https://dev.azure.com/test-org/container-only.zip',
      },
    };

    const items: FileContainerItem[] = [
      {
        containerId: 39106000,
        path: 'container-only/readme.txt',
        itemType: ContainerItemType.File,
        status: ContainerItemStatus.Created,
        fileLength: 42,
      },
    ];

    const getArtifact = mock.fn(() =>
      Promise.resolve({ signedContent: { url: 'https://signed.example/c' } }),
    );

    getBuildApi.mock.mockImplementation(() =>
      Promise.resolve({
        getArtifacts: mock.fn(() => Promise.resolve([containerArtifact])),
      }),
    );
    getPipelinesApi.mock.mockImplementation(() =>
      Promise.resolve({ getArtifact }),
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
      42,
      undefined,
      { includeItems: true },
    );

    assert.strictEqual(getPipelinesApi.mock.callCount(), 0);
    assert.strictEqual(getArtifact.mock.callCount(), 0);
    assert.strictEqual(artifacts.length, 1);
    assert.deepStrictEqual(artifacts[0]?.items, [
      { path: 'readme.txt', itemType: 'file', size: 42 },
    ]);
  });

  void it('requests SignedContent only for PipelineArtifact items in mixed artifact runs', async () => {
    const containerArtifact: BuildArtifact = {
      name: 'drop',
      source: 'source-1',
      resource: {
        type: 'Container',
        data: '#/101/drop',
      },
    };
    const pipelineArtifact: BuildArtifact = {
      name: 'pkg',
      source: 'source-2',
      resource: {
        type: 'PipelineArtifact',
        downloadUrl: 'https://dev.azure.com/test-org/pkg.zip',
      },
    };

    const zipBuffer = buildTestZip([{ name: 'pkg/index.js', content: 'hi' }]);
    const arrayBuffer = zipBuffer.buffer.slice(
      zipBuffer.byteOffset,
      zipBuffer.byteOffset + zipBuffer.byteLength,
    );

    const getArtifact = mock.fn(() =>
      Promise.resolve({
        signedContent: { url: 'https://signed.example/pkg.zip' },
      }),
    );
    const httpGet = mock.fn(() =>
      Promise.resolve({ status: 200, headers: {}, data: arrayBuffer }),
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
    getPipelinesApi.mock.mockImplementation(() =>
      Promise.resolve({ getArtifact }),
    );
    getFileContainerApi.mock.mockImplementation(() =>
      Promise.resolve({
        getItems: mock.fn(() =>
          Promise.resolve([
            {
              containerId: 101,
              path: 'drop/out.txt',
              itemType: ContainerItemType.File,
              status: ContainerItemStatus.Created,
              fileLength: 5,
            },
          ]),
        ),
      }),
    );

    const artifacts = await fetchRunArtifacts(
      connection,
      projectId,
      runId,
      42,
      mockCtx,
      { includeItems: true },
    );

    assert.strictEqual(getArtifact.mock.callCount(), 1);
    assert.deepStrictEqual(getArtifact.mock.calls[0]?.arguments, [
      projectId,
      42,
      runId,
      'pkg',
      GetArtifactExpandOptions.SignedContent,
    ]);
    assert.strictEqual(artifacts[0]?.signedContentUrl, undefined);
    assert.deepStrictEqual(artifacts[0]?.items, [
      { path: 'out.txt', itemType: 'file', size: 5 },
    ]);
    assert.strictEqual(
      artifacts[1]?.signedContentUrl,
      'https://signed.example/pkg.zip',
    );
    assert.deepStrictEqual(artifacts[1]?.items, [
      { path: 'index.js', itemType: 'file', size: 2 },
    ]);
  });
});
