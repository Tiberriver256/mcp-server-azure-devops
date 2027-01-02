import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  EmptyResultSchema,
  ErrorCode,
  ListToolsResultSchema,
  LoggingMessageNotificationSchema,
  McpError,
  ProgressNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { WebApi } from 'azure-devops-node-api';
import type { HttpClient } from './shared/http/http-client.ts';
import { createAzureDevOpsServer } from './server.ts';
import { AuthenticationMethod } from './shared/auth/index.ts';
import { listWorkItems } from './features/work-items/list-work-items/feature.ts';
import { getAllRepositoriesTree } from './features/repositories/get-all-repositories-tree/feature.ts';
import { getPipelineLog } from './features/pipelines/get-pipeline-log/feature.ts';
import { AzureDevOpsError } from './shared/errors/index.ts';
import { createAzureDevOpsSession } from './shared/session/azure-devops-session.ts';

async function connectTestPair(
  server: ReturnType<typeof createAzureDevOpsServer>,
) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

void describe('MCP 2025-11-25 server metadata, tool titles, resource_link, logging, and progress/cancellation', () => {
  const cloudConfig = {
    organizationUrl: 'https://dev.azure.com/contoso',
    authMethod: AuthenticationMethod.PersonalAccessToken,
    personalAccessToken: 'test-pat-secret-value-123456',
    defaultProject: 'DemoProject',
  };

  void it('exposes serverInfo metadata, deterministic instructions (Cloud/Server, defaultProject, Spotlighting), logging capability, and top-level tool titles', async () => {
    const cloudServer = createAzureDevOpsServer({
      ...cloudConfig,
      toolsets: ['projects', 'users'],
    });
    const pair = await connectTestPair(cloudServer);
    try {
      const serverVersion = pair.client.getServerVersion();
      assert.strictEqual(serverVersion?.name, 'azure-devops-mcp');
      assert.strictEqual(serverVersion?.title, 'Azure DevOps MCP Server');
      assert.strictEqual(
        serverVersion?.description,
        'Azure DevOps reference server for the Model Context Protocol (MCP)',
      );
      assert.strictEqual(
        serverVersion?.websiteUrl,
        'https://github.com/Tiberriver256/mcp-server-azure-devops',
      );

      const caps = pair.client.getServerCapabilities();
      assert.deepStrictEqual(caps?.logging, {});

      const instructions = pair.client.getInstructions() ?? '';
      assert.match(instructions, /Default project is "DemoProject"/);
      assert.match(instructions, /Azure DevOps Services \(cloud\)/);
      assert.match(instructions, /UNTRUSTED/);

      const listed = await pair.client.listTools();
      const parsed = ListToolsResultSchema.parse(listed);
      assert.ok(parsed.tools.length > 0);
      for (const tool of parsed.tools) {
        assert.strictEqual(typeof tool.title, 'string');
        assert.strictEqual(tool.title, tool.annotations?.title);
      }
    } finally {
      await pair.close();
    }

    // On-premises Server without defaultProject and with Spotlighting disabled
    const onPremServer = createAzureDevOpsServer({
      organizationUrl: 'https://ado.corp:8080/tfs/DefaultCollection',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat-secret-value-123456',
      spotlighting: false,
      toolsets: ['projects'],
    });
    const onPremPair = await connectTestPair(onPremServer);
    try {
      const instructions = onPremPair.client.getInstructions() ?? '';
      assert.match(instructions, /No default project is configured/);
      assert.match(instructions, /Azure DevOps Server \(on-premises/);
      assert.match(instructions, /Spotlighting delimiters are disabled/);
    } finally {
      await onPremPair.close();
    }
  });

  void it('emits valid resource_link content blocks after spotlighted text on resource-backed tool calls', async () => {
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItem: mock.fn(() =>
            Promise.resolve({
              id: 101,
              fields: {
                'System.TeamProject': 'DemoProject',
                'System.Title': 'Fix auth',
                'System.WorkItemType': 'Bug',
              },
            }),
          ),
          getWorkItemTypeFieldsWithReferences: mock.fn(() =>
            Promise.resolve([]),
          ),
        }),
      ),
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getPullRequestById: mock.fn(() =>
            Promise.resolve({
              pullRequestId: 42,
              title: 'Add MCP logging',
              repository: {
                id: 'repo-1',
                name: 'DemoRepo',
                project: { name: 'DemoProject' },
              },
            }),
          ),
          getItems: mock.fn(() => Promise.resolve([])),
          getItemContent: mock.fn(() => Readable.from(['export const x = 1;'])),
        }),
      ),
      getPipelinesApi: mock.fn(() =>
        Promise.resolve({
          createRequestOptions: () => ({}),
          formatResponse: (v: unknown) => v,
          rest: {
            get: mock.fn(() =>
              Promise.resolve({
                statusCode: 200,
                result: { id: 500, name: '20261212.1', pipeline: { id: 7 } },
              }),
            ),
            options: mock.fn(() =>
              Promise.resolve({ statusCode: 200, result: { value: [] } }),
            ),
          },
        }),
      ),
      getBuildApi: mock.fn(() =>
        Promise.resolve({
          getBuild: mock.fn(() => Promise.resolve({ definition: { id: 7 } })),
          getArtifacts: mock.fn(() => Promise.resolve([])),
          rest: {
            options: mock.fn(() =>
              Promise.resolve({ statusCode: 200, result: { value: [] } }),
            ),
          },
        }),
      ),
    } as unknown as WebApi;

    const wikiResponse = Promise.resolve({
      status: 200,
      headers: {},
      data: { content: '# Home Page' },
    });
    const httpClient = {
      request: mock.fn(() => wikiResponse) as unknown as HttpClient['request'],
      get: mock.fn(() => wikiResponse) as unknown as HttpClient['get'],
      post: mock.fn(() => wikiResponse) as unknown as HttpClient['post'],
      put: mock.fn(() => wikiResponse) as unknown as HttpClient['put'],
    };

    const server = createAzureDevOpsServer(cloudConfig, {
      webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)),
      httpClient,
    });
    const pair = await connectTestPair(server);
    try {
      // 1. get_work_item
      const wiRes = CallToolResultSchema.parse(
        await pair.client.callTool({
          name: 'get_work_item',
          arguments: { workItemId: 101 },
        }),
      );
      assert.strictEqual(wiRes.content.length, 2);
      const wiFirst = wiRes.content[0];
      assert.ok(wiFirst && wiFirst.type === 'text');
      assert.match(wiFirst.text, /^<<[0-9a-f]{32}>>/);
      assert.deepStrictEqual(wiRes.content[1], {
        type: 'resource_link',
        uri: 'ado://contoso/DemoProject/events/work-items/101',
        name: 'Work Item #101 Events',
        mimeType: 'application/json',
      });

      // 2. get_pull_request
      const prRes = CallToolResultSchema.parse(
        await pair.client.callTool({
          name: 'get_pull_request',
          arguments: { projectId: 'DemoProject', pullRequestId: 42 },
        }),
      );
      assert.strictEqual(prRes.content.length, 3);
      const prFirst = prRes.content[0];
      assert.ok(prFirst);
      assert.strictEqual(prFirst.type, 'text');
      assert.deepStrictEqual(prRes.content[1], {
        type: 'resource_link',
        uri: 'ado://contoso/DemoProject/DemoRepo/pullrequests/42/contents',
        name: 'Pull Request #42',
        mimeType: 'application/json',
      });
      assert.deepStrictEqual(prRes.content[2], {
        type: 'resource_link',
        uri: 'ado://contoso/DemoProject/events/pull-requests/42',
        name: 'Pull Request #42 Events',
        mimeType: 'application/json',
      });

      // 3. get_file_content
      const fileRes = CallToolResultSchema.parse(
        await pair.client.callTool({
          name: 'get_file_content',
          arguments: {
            projectId: 'DemoProject',
            repositoryId: 'DemoRepo',
            path: '/src/app.ts',
            versionType: 'branch',
            version: 'feature/mcp',
          },
        }),
      );
      assert.strictEqual(fileRes.content.length, 2);
      assert.deepStrictEqual(fileRes.content[1], {
        type: 'resource_link',
        uri: 'ado://contoso/DemoProject/DemoRepo/branches/feature/mcp/contents/src/app.ts',
        name: 'DemoRepo/src/app.ts',
        mimeType: 'application/typescript',
      });

      // 4. get_wiki_page
      const wikiRes = CallToolResultSchema.parse(
        await pair.client.callTool({
          name: 'get_wiki_page',
          arguments: {
            projectId: 'DemoProject',
            wikiId: 'DemoProject.wiki',
            pagePath: '/Home',
          },
        }),
      );
      assert.strictEqual(wikiRes.content.length, 2);
      assert.deepStrictEqual(wikiRes.content[1], {
        type: 'resource_link',
        uri: 'ado://contoso/DemoProject/DemoProject.wiki/contents/Home',
        name: 'DemoProject.wiki/Home',
        mimeType: 'text/markdown',
      });

      // 5. get_pipeline_run
      const runRes = CallToolResultSchema.parse(
        await pair.client.callTool({
          name: 'get_pipeline_run',
          arguments: {
            projectId: 'DemoProject',
            pipelineId: 7,
            runId: 500,
          },
        }),
      );
      assert.strictEqual(runRes.content.length, 2);
      assert.deepStrictEqual(runRes.content[1], {
        type: 'resource_link',
        uri: 'ado://contoso/DemoProject/events/pipelines/500',
        name: 'Pipeline Run #500 Events',
        mimeType: 'application/json',
      });
    } finally {
      await pair.close();
    }
  });

  void it('handles logging/setLevel per-session filtering, redacts secrets in notifications/message, and rejects invalid levels', async () => {
    const mockWebApi = {
      getCoreApi: mock.fn(() =>
        Promise.resolve({
          getProjects: mock.fn(() =>
            Promise.reject(
              new Error(
                'Upstream failed with Authorization: Bearer superSecretJwtToken1234567890',
              ),
            ),
          ),
        }),
      ),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(
      { ...cloudConfig, toolsets: ['projects'] },
      { webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)) },
    );

    const receivedLogs: Array<{
      level: string;
      logger?: string | undefined;
      data: unknown;
    }> = [];
    const pair = await connectTestPair(server);
    pair.client.setNotificationHandler(
      LoggingMessageNotificationSchema,
      (notification) => {
        receivedLogs.push(notification.params);
      },
    );

    try {
      // Default threshold is 'warning': debug is filtered out, error is emitted and redacted
      await pair.client.callTool({ name: 'list_projects', arguments: {} });
      await delay(20);
      assert.strictEqual(receivedLogs.length, 1);
      const firstLog = receivedLogs[0];
      assert.ok(firstLog);
      assert.strictEqual(firstLog.level, 'error');
      assert.strictEqual(firstLog.logger, 'tools');
      const serializedError = JSON.stringify(firstLog.data);
      assert.strictEqual(
        serializedError.includes('superSecretJwtToken1234567890'),
        false,
      );
      assert.ok(serializedError.includes('[REDACTED]'));

      // Lower threshold to 'debug': both debug tool start and error logs are emitted
      receivedLogs.length = 0;
      await pair.client.setLoggingLevel('debug');
      await pair.client.callTool({ name: 'list_projects', arguments: {} });
      await delay(20);
      assert.deepStrictEqual(
        receivedLogs.map((l) => l.level),
        ['debug', 'error'],
      );

      // Raise threshold to 'critical': neither debug nor error logs are emitted
      receivedLogs.length = 0;
      await pair.client.setLoggingLevel('critical');
      await pair.client.callTool({ name: 'list_projects', arguments: {} });
      await delay(20);
      assert.strictEqual(receivedLogs.length, 0);

      // Invalid level over the wire returns JSON-RPC InvalidParams (-32602)
      await assert.rejects(
        async () =>
          await pair.client.request(
            {
              method: 'logging/setLevel',
              params: { level: 'bogus' as 'debug' },
            },
            EmptyResultSchema,
          ),
        (err: unknown) => {
          assert.ok(err instanceof McpError);
          assert.strictEqual(err.code, ErrorCode.InvalidParams);
          return true;
        },
      );
    } finally {
      await pair.close();
    }
  });

  void it('streams notifications/progress and respects AbortSignal on list_work_items, get_all_repositories_tree, and get_pipeline_log', async () => {
    // 1. Multi-batch list_work_items (> 200 IDs -> 2 batches) through real MCP client with progressToken
    const workItemRefs = Array.from({ length: 205 }, (_, i) => ({ id: i + 1 }));
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          queryByWiql: mock.fn(() =>
            Promise.resolve({ workItems: workItemRefs }),
          ),
          getWorkItems: mock.fn((ids: number[]) =>
            Promise.resolve(ids.map((id) => ({ id, fields: {} }))),
          ),
        }),
      ),
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getRepositories: mock.fn(() =>
            Promise.resolve([
              { id: 'r1', name: 'RepoOne', defaultBranch: 'refs/heads/main' },
              { id: 'r2', name: 'RepoTwo', defaultBranch: 'refs/heads/main' },
            ]),
          ),
          getItems: mock.fn(() =>
            Promise.resolve([{ path: '/README.md', isFolder: false }]),
          ),
        }),
      ),
      getBuildApi: mock.fn(() =>
        Promise.resolve({
          getBuildLogLines: mock.fn(() =>
            Promise.resolve(['line 1', 'line 2']),
          ),
        }),
      ),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(
      {
        ...cloudConfig,
        toolsets: ['work-items', 'repositories', 'pipelines'],
      },
      { webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)) },
    );

    const progressEvents: Array<{
      progressToken: string | number;
      progress: number;
      total?: number | undefined;
      message?: string | undefined;
    }> = [];
    const pair = await connectTestPair(server);
    pair.client.setNotificationHandler(
      ProgressNotificationSchema,
      (notification) => {
        progressEvents.push(notification.params);
      },
    );

    try {
      await pair.client.request(
        {
          method: 'tools/call',
          params: {
            name: 'list_work_items',
            arguments: { projectId: 'DemoProject', top: 205 },
            _meta: { progressToken: 'wi-token-1' },
          },
        },
        CallToolResultSchema,
      );
      const wiProgress = progressEvents.filter(
        (e) => e.progressToken === 'wi-token-1',
      );
      assert.strictEqual(wiProgress.length, 2);
      const [wi0, wi1] = wiProgress;
      assert.ok(wi0);
      assert.ok(wi1);
      assert.strictEqual(wi0.progress, 1);
      assert.strictEqual(wi0.total, 2);
      assert.strictEqual(wi1.progress, 2);
      assert.strictEqual(wi1.total, 2);

      await pair.client.request(
        {
          method: 'tools/call',
          params: {
            name: 'get_all_repositories_tree',
            arguments: { projectId: 'DemoProject' },
            _meta: { progressToken: 'repo-token-2' },
          },
        },
        CallToolResultSchema,
      );
      const repoProgress = progressEvents.filter(
        (e) => e.progressToken === 'repo-token-2',
      );
      assert.strictEqual(repoProgress.length, 2);
      const [repo0, repo1] = repoProgress;
      assert.ok(repo0);
      assert.ok(repo1);
      assert.strictEqual(repo0.progress, 1);
      assert.strictEqual(repo0.total, 2);
      assert.strictEqual(repo1.progress, 2);
      assert.strictEqual(repo1.total, 2);

      await pair.client.request(
        {
          method: 'tools/call',
          params: {
            name: 'get_pipeline_log',
            arguments: { projectId: 'DemoProject', runId: 500, logId: 1 },
            _meta: { progressToken: 42 },
          },
        },
        CallToolResultSchema,
      );
      const logProgress = progressEvents.filter((e) => e.progressToken === 42);
      assert.deepStrictEqual(
        logProgress.map((e) => [e.progress, e.total]),
        [
          [0, 2],
          [1, 2],
          [2, 2],
        ],
      );

      // Pre-aborted signal on CallToolRequestSchema fails cleanly before executing tool
      const handlers = (
        server as unknown as {
          _requestHandlers: Map<
            string,
            (req: unknown, extra: unknown) => Promise<unknown>
          >;
        }
      )._requestHandlers;
      const callHandler = handlers.get(
        CallToolRequestSchema.shape.method.value,
      );
      assert.ok(callHandler);
      const ac = new AbortController();
      ac.abort();
      const cancelledRes = (await callHandler(
        {
          method: 'tools/call',
          params: { name: 'list_work_items', arguments: {} },
        },
        { signal: ac.signal },
      )) as { isError?: boolean; content: Array<{ text: string }> };
      assert.strictEqual(cancelledRes.isError, true);
      const cancelledFirst = cancelledRes.content[0];
      assert.ok(cancelledFirst);
      assert.match(cancelledFirst.text, /Operation cancelled/);
    } finally {
      await pair.close();
    }
  });

  void it('aborts mid-execution cleanly in listWorkItems, getAllRepositoriesTree, and getPipelineLog', async () => {
    // listWorkItems cancellation between batches
    const wiAc = new AbortController();
    let batchCount = 0;
    const wiConn = {
      getWorkItemTrackingApi: () =>
        Promise.resolve({
          queryByWiql: () =>
            Promise.resolve({
              workItems: Array.from({ length: 205 }, (_, i) => ({ id: i + 1 })),
            }),
          getWorkItems: (ids: number[]) => {
            batchCount += 1;
            wiAc.abort();
            return Promise.resolve(ids.map((id) => ({ id })));
          },
        }),
    } as unknown as WebApi;
    await assert.rejects(
      listWorkItems(
        wiConn,
        { projectId: 'p', top: 205 },
        { signal: wiAc.signal },
      ),
      AzureDevOpsError,
    );
    assert.strictEqual(batchCount, 1);

    // getAllRepositoriesTree cancellation between repositories
    const repoAc = new AbortController();
    let reposScanned = 0;
    const repoConn = {
      getGitApi: () =>
        Promise.resolve({
          getRepositories: () =>
            Promise.resolve([
              { id: 'r1', name: 'One', defaultBranch: 'refs/heads/main' },
              { id: 'r2', name: 'Two', defaultBranch: 'refs/heads/main' },
            ]),
          getItems: () => {
            reposScanned += 1;
            repoAc.abort();
            return Promise.resolve([]);
          },
        }),
    } as unknown as WebApi;
    await assert.rejects(
      getAllRepositoriesTree(
        repoConn,
        { organizationId: 'o', projectId: 'p' },
        { signal: repoAc.signal },
      ),
      AzureDevOpsError,
    );
    assert.strictEqual(reposScanned, 1);

    // getPipelineLog cancellation in JSON mode
    const logAc = new AbortController();
    logAc.abort();
    const baseSession = createAzureDevOpsSession(cloudConfig);
    const logConn = {
      serverUrl: 'https://dev.azure.com/contoso',
      getBuildApi: () =>
        Promise.resolve({
          getBuildLogLines: () => Promise.resolve(['a']),
        }),
    } as unknown as WebApi;
    await assert.rejects(
      getPipelineLog(
        logConn,
        { projectId: 'DemoProject', runId: 1, logId: 1 },
        { ...baseSession, signal: logAc.signal },
      ),
      AzureDevOpsError,
    );
  });
});
