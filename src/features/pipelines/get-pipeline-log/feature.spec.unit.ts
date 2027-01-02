import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { Mock } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../../shared/auth/index.ts';
import { createAzureDevOpsSession } from '../../../shared/session/azure-devops-session.ts';
import { pipelinesFeature } from '../index.ts';
import { getPipelineLog } from './feature.ts';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';

type RestGetFn = (
  url: string,
  options?: unknown,
) => Promise<{
  statusCode: number;
  result: unknown;
  headers: Record<string, string>;
}>;
type CreateRequestOptionsFn = (
  acceptHeader: string,
  apiVersion: string,
) => { acceptHeader: string };
type GetBuildLogLinesFn = (
  projectId: string,
  runId: number,
  logId: number,
  startLine?: number,
  endLine?: number,
) => Promise<string[] | undefined>;

void describe('getPipelineLog unit', () => {
  let mockConnection: WebApi;
  let mockRestGet: Mock<RestGetFn>;
  let mockCreateRequestOptions: Mock<CreateRequestOptionsFn>;
  let mockGetBuildLogLines: Mock<GetBuildLogLinesFn>;

  beforeEach(() => {
    mockRestGet = mock.fn<RestGetFn>(() =>
      Promise.reject(new Error('Unexpected rest.get call')),
    );
    mockCreateRequestOptions = mock.fn<CreateRequestOptionsFn>(() => ({
      acceptHeader: 'application/json',
    }));
    mockGetBuildLogLines = mock.fn<GetBuildLogLinesFn>(() =>
      Promise.reject(new Error('Unexpected getBuildLogLines call')),
    );

    const mockBuildApi = {
      rest: { get: mockRestGet },
      createRequestOptions: mockCreateRequestOptions,
      getBuildLogLines: mockGetBuildLogLines,
    };

    mockConnection = {
      serverUrl: 'https://dev.azure.com/testorg',
      getBuildApi: mock.fn(() => Promise.resolve(mockBuildApi)),
    } as unknown as WebApi;
  });

  void it('retrieves the pipeline log with query parameters', async () => {
    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: 'log content',
        headers: {},
      }),
    );

    const result = await getPipelineLog(mockConnection, {
      projectId: 'test-project',
      runId: 101,
      logId: 7,
      format: 'json',
      startLine: 10,
      endLine: 20,
    });

    assert.strictEqual(result, 'log content');
    assert.strictEqual(mockCreateRequestOptions.mock.callCount(), 1);
    assert.deepStrictEqual(mockCreateRequestOptions.mock.calls[0]?.arguments, [
      'application/json',
      '7.1',
    ]);
    assert.strictEqual(mockRestGet.mock.callCount(), 1);
    const requestUrl = mockRestGet.mock.calls[0]?.arguments[0];
    assert.ok(requestUrl);
    const url = new URL(requestUrl);
    assert.ok(url.pathname.includes('/build/builds/101/logs/7'));
    assert.strictEqual(url.searchParams.get('format'), null);
    assert.strictEqual(url.searchParams.get('startLine'), '10');
    assert.strictEqual(url.searchParams.get('endLine'), '20');
  });

  void it('defaults to plain text when format not provided', async () => {
    mockGetBuildLogLines.mock.mockImplementation(() =>
      Promise.resolve(['line1', 'line2']),
    );

    await getPipelineLog(mockConnection, {
      projectId: 'test-project',
      runId: 101,
      logId: 7,
    });

    assert.strictEqual(mockGetBuildLogLines.mock.callCount(), 1);
    assert.deepStrictEqual(mockGetBuildLogLines.mock.calls[0]?.arguments, [
      'test-project',
      101,
      7,
      undefined,
      undefined,
    ]);
  });

  void it('throws resource not found when API returns 404', async () => {
    mockGetBuildLogLines.mock.mockImplementation(() =>
      Promise.resolve(undefined),
    );

    await assert.rejects(
      () =>
        getPipelineLog(mockConnection, {
          projectId: 'test-project',
          runId: 101,
          logId: 7,
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('maps authentication errors', async () => {
    mockGetBuildLogLines.mock.mockImplementation(() =>
      Promise.reject(new Error('401 Unauthorized')),
    );

    await assert.rejects(
      () =>
        getPipelineLog(mockConnection, {
          projectId: 'test-project',
          runId: 101,
          logId: 7,
        }),
      AzureDevOpsAuthenticationError,
    );
  });

  void it('wraps unexpected errors', async () => {
    mockGetBuildLogLines.mock.mockImplementation(() =>
      Promise.reject(new Error('Boom')),
    );

    await assert.rejects(
      () =>
        getPipelineLog(mockConnection, {
          projectId: 'test-project',
          runId: 101,
          logId: 7,
        }),
      AzureDevOpsError,
    );
  });

  void it('emits AJV-valid structuredContent for get_pipeline_log in both plain and json modes including empty logs', async () => {
    const tool = pipelinesFeature.tools.find(
      (t) => t.name === 'get_pipeline_log',
    );
    assert.ok(tool !== undefined);
    const outputSchema = tool.toDefinition().outputSchema;
    assert.ok(outputSchema !== undefined);
    const validate = new AjvJsonSchemaValidator().getValidator(outputSchema);

    const ctx = createAzureDevOpsSession(
      {
        organizationUrl: 'https://dev.azure.com/test-org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
        defaultProject: 'test-project',
      },
      { webApiFactory: () => Promise.resolve(mockConnection) },
    );

    // 1. Plain mode with multiple lines
    mockGetBuildLogLines.mock.mockImplementation(() =>
      Promise.resolve(['line 1', 'line 2']),
    );
    const plainRes = await tool.execute(ctx, {
      runId: 101,
      logId: 7,
      format: 'plain',
    });
    assert.strictEqual(plainRes.content[0]?.text, 'line 1\nline 2');
    assert.deepStrictEqual(plainRes.structuredContent, {
      logId: 7,
      content: 'line 1\nline 2',
      lineCount: 2,
    });
    assert.strictEqual(validate(plainRes.structuredContent).valid, true);

    // 2. Plain mode with empty log
    mockGetBuildLogLines.mock.mockImplementation(() => Promise.resolve([]));
    const emptyPlainRes = await tool.execute(ctx, {
      runId: 101,
      logId: 8,
      format: 'plain',
    });
    assert.strictEqual(emptyPlainRes.content[0]?.text, '');
    assert.deepStrictEqual(emptyPlainRes.structuredContent, {
      logId: 8,
      content: '',
      lineCount: 0,
    });
    assert.strictEqual(validate(emptyPlainRes.structuredContent).valid, true);

    // 3. JSON mode with lines
    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: { count: 2, value: ['alpha', 'beta'] },
        headers: {},
      }),
    );
    const jsonRes = await tool.execute(ctx, {
      runId: 101,
      logId: 9,
      format: 'json',
    });
    const jsonFirstContent = jsonRes.content[0];
    assert.ok(jsonFirstContent);
    assert.deepStrictEqual(JSON.parse(jsonFirstContent.text), {
      count: 2,
      value: ['alpha', 'beta'],
    });
    assert.deepStrictEqual(jsonRes.structuredContent, {
      count: 2,
      value: ['alpha', 'beta'],
      logId: 9,
      content: 'alpha\nbeta',
      lineCount: 2,
    });
    assert.strictEqual(validate(jsonRes.structuredContent).valid, true);

    // 4. JSON mode with empty value array
    mockRestGet.mock.mockImplementation(() =>
      Promise.resolve({
        statusCode: 200,
        result: { count: 0, value: [] },
        headers: {},
      }),
    );
    const emptyJsonRes = await tool.execute(ctx, {
      runId: 101,
      logId: 10,
      format: 'json',
    });
    assert.deepStrictEqual(emptyJsonRes.structuredContent, {
      count: 0,
      value: [],
      logId: 10,
      content: '',
      lineCount: 0,
    });
    assert.strictEqual(validate(emptyJsonRes.structuredContent).valid, true);
  });
});
