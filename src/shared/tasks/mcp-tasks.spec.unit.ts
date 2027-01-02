import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CallToolResultSchema,
  CancelTaskResultSchema,
  CreateTaskResultSchema,
  ErrorCode,
  GetTaskResultSchema,
  ListTasksResultSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { createAzureDevOpsServerFromModules } from '../../server-core.ts';
import { startStreamableHttpServer } from '../../transport/http.ts';
import { createHttpServerFactory } from '../../transport/http-server-factory.ts';
import { EventEngine } from '../events/event-engine.ts';
import { AuthenticationMethod } from '../auth/index.ts';
import { defineTool } from '../registry/tool-registry.ts';
import type { FeatureModule } from '../registry/tool-registry.ts';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

void describe('MCP Tasks protocol integration over InMemoryTransport', () => {
  void it('advertises capabilities.tasks and execution.taskSupport, executes task-augmented tools/call, and returns Spotlighted structuredContent via tasks/result', async () => {
    const gate = createDeferred<void>();
    const testModule: FeatureModule = {
      toolset: 'users',
      tools: [
        defineTool({
          name: 'get_me',
          description: 'Delayed get_me for task testing',
          schema: z.object({}),
          outputSchema: z.object({
            id: z.string(),
            displayName: z.string(),
          }),
          readOnly: true,
          handler: async () => {
            await gate.promise;
            return { id: 'u-1', displayName: 'Ada Lovelace' };
          },
        }),
      ],
    };

    const server = createAzureDevOpsServerFromModules(
      {
        organizationUrl: 'https://dev.azure.com/tasks-org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['users'],
      },
      [testModule],
      undefined,
      new Set(['get_me']),
    );

    const client = new Client({ name: 'tasks-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      const capabilities = client.getServerCapabilities();
      assert.deepStrictEqual(capabilities?.tasks, {
        list: {},
        cancel: {},
        requests: { tools: { call: {} } },
      });

      const listedTools = await client.listTools();
      assert.strictEqual(listedTools.tools.length, 1);
      assert.deepStrictEqual(listedTools.tools[0]?.execution, {
        taskSupport: 'optional',
      });

      const created = await client.request(
        {
          method: 'tools/call',
          params: {
            name: 'get_me',
            arguments: {},
            task: { ttl: 30_000 },
          },
        },
        CreateTaskResultSchema,
      );
      assert.strictEqual(created.task.status, 'working');
      assert.strictEqual(created.task.ttl, 30_000);

      const polled = await client.request(
        {
          method: 'tasks/get',
          params: { taskId: created.task.taskId },
        },
        GetTaskResultSchema,
      );
      assert.strictEqual(polled.taskId, created.task.taskId);
      assert.strictEqual(polled.status, 'working');

      const listedTasks = await client.request(
        { method: 'tasks/list', params: {} },
        ListTasksResultSchema,
      );
      assert.strictEqual(listedTasks.tasks.length, 1);
      assert.strictEqual(listedTasks.tasks[0]?.taskId, created.task.taskId);

      // Start awaiting tasks/result while still working, then release gate
      const resultPromise = client.request(
        {
          method: 'tasks/result',
          params: { taskId: created.task.taskId },
        },
        CallToolResultSchema,
      );
      gate.resolve();

      const finalResult = await resultPromise;
      assert.strictEqual(finalResult.isError, undefined);
      assert.deepStrictEqual(finalResult.structuredContent, {
        id: 'u-1',
        displayName: 'Ada Lovelace',
      });
      const firstBlock = finalResult.content[0];
      assert.ok(firstBlock !== undefined);
      assert.strictEqual(firstBlock.type, 'text');
      if (firstBlock.type === 'text') {
        assert.ok(firstBlock.text.includes('UNTRUSTED AZURE DEVOPS TOOL'));
        assert.ok(firstBlock.text.includes('Ada Lovelace'));
      }
      assert.deepStrictEqual(finalResult._meta, {
        'io.modelcontextprotocol/related-task': {
          taskId: created.task.taskId,
        },
      });

      const completedGet = await client.request(
        {
          method: 'tasks/get',
          params: { taskId: created.task.taskId },
        },
        GetTaskResultSchema,
      );
      assert.strictEqual(completedGet.status, 'completed');

      // Cancelling an already-completed task must fail cleanly
      await assert.rejects(
        () =>
          client.request(
            {
              method: 'tasks/cancel',
              params: { taskId: created.task.taskId },
            },
            CancelTaskResultSchema,
          ),
        /already in terminal status|Cannot cancel task/,
      );
    } finally {
      await client.close();
      await server.close();
    }
  });

  void it('cancels an in-flight task via AbortSignal, isolates sessions, and aborts active tasks on server close', async () => {
    let observedAbort = false;
    let closeObservedAbort = false;
    const started = createDeferred<void>();
    const closeStarted = createDeferred<void>();

    const makeModule = (
      onAbort: () => void,
      onStart: () => void,
    ): FeatureModule => ({
      toolset: 'users',
      tools: [
        defineTool({
          name: 'get_me',
          description: 'Cancellable get_me',
          schema: z.object({}),
          outputSchema: z.object({ ok: z.boolean() }),
          readOnly: true,
          handler: (ctx) =>
            new Promise((resolve, reject) => {
              onStart();
              ctx.signal?.addEventListener('abort', () => {
                onAbort();
                reject(new Error('Aborted'));
              });
              void resolve;
            }),
        }),
      ],
    });

    const serverA = createAzureDevOpsServerFromModules(
      {
        organizationUrl: 'https://dev.azure.com/tasks-org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['users'],
      },
      [
        makeModule(
          () => {
            observedAbort = true;
          },
          () => started.resolve(),
        ),
      ],
      undefined,
      new Set(['get_me']),
    );

    const serverB = createAzureDevOpsServerFromModules(
      {
        organizationUrl: 'https://dev.azure.com/tasks-org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['users'],
      },
      [
        makeModule(
          () => {
            closeObservedAbort = true;
          },
          () => closeStarted.resolve(),
        ),
      ],
      undefined,
      new Set(['get_me']),
    );

    const clientA = new Client({ name: 'client-a', version: '1.0.0' });
    const clientB = new Client({ name: 'client-b', version: '1.0.0' });
    const [ctA, stA] = InMemoryTransport.createLinkedPair();
    const [ctB, stB] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      serverA.connect(stA),
      clientA.connect(ctA),
      serverB.connect(stB),
      clientB.connect(ctB),
    ]);

    try {
      const createdA = await clientA.request(
        {
          method: 'tools/call',
          params: { name: 'get_me', arguments: {}, task: { ttl: 30_000 } },
        },
        CreateTaskResultSchema,
      );
      await started.promise;

      // Session B cannot see Session A's task
      await assert.rejects(
        () =>
          clientB.request(
            {
              method: 'tasks/get',
              params: { taskId: createdA.task.taskId },
            },
            GetTaskResultSchema,
          ),
        /not found/,
      );

      // Cancel in Session A aborts the AbortController
      const cancelled = await clientA.request(
        {
          method: 'tasks/cancel',
          params: { taskId: createdA.task.taskId },
        },
        CancelTaskResultSchema,
      );
      assert.strictEqual(cancelled.status, 'cancelled');
      assert.strictEqual(observedAbort, true);

      // tasks/result on a cancelled task rejects cleanly
      await assert.rejects(
        () =>
          clientA.request(
            {
              method: 'tasks/result',
              params: { taskId: createdA.task.taskId },
            },
            CallToolResultSchema,
          ),
        /did not produce a result/,
      );

      // Closing serverB aborts its in-flight task
      await clientB.request(
        {
          method: 'tools/call',
          params: { name: 'get_me', arguments: {}, task: { ttl: 30_000 } },
        },
        CreateTaskResultSchema,
      );
      await closeStarted.promise;
      await serverB.close();
      assert.strictEqual(closeObservedAbort, true);
    } finally {
      await clientA.close();
      await clientB.close();
      await serverA.close();
    }
  });

  void it('omits tasks capability and execution.taskSupport, rejects params.task, and rejects tasks/* when supportsTasks is false', async () => {
    const testModule: FeatureModule = {
      toolset: 'users',
      tools: [
        defineTool({
          name: 'get_me',
          description: 'Simple get_me',
          schema: z.object({}),
          outputSchema: z.object({ ok: z.boolean() }),
          readOnly: true,
          handler: () => Promise.resolve({ ok: true }),
        }),
      ],
    };

    const server = createAzureDevOpsServerFromModules(
      {
        organizationUrl: 'https://dev.azure.com/tasks-org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['users'],
        supportsTasks: false,
      },
      [testModule],
      undefined,
      new Set(['get_me']),
    );

    const client = new Client({ name: 'stateless-client', version: '1.0.0' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      const capabilities = client.getServerCapabilities();
      assert.strictEqual(capabilities?.tasks, undefined);

      const listedTools = await client.listTools();
      assert.strictEqual(listedTools.tools.length, 1);
      const firstTool = listedTools.tools[0];
      assert.ok(firstTool !== undefined);
      assert.strictEqual(firstTool.execution, undefined);

      await assert.rejects(
        () =>
          client.request(
            {
              method: 'tools/call',
              params: {
                name: 'get_me',
                arguments: {},
                task: { ttl: 30_000 },
              },
            },
            CreateTaskResultSchema,
          ),
        (error: unknown) =>
          error instanceof McpError &&
          error.code === ErrorCode.InvalidParams &&
          /not supported in stateless HTTP mode/.test(error.message),
      );

      await assert.rejects(
        () =>
          client.request(
            { method: 'tasks/list', params: {} },
            ListTasksResultSchema,
          ),
        (error: unknown) =>
          error instanceof McpError && error.code === ErrorCode.MethodNotFound,
      );
    } finally {
      await client.close();
      await server.close();
    }
  });

  void it('disables MCP Tasks over stateless HTTP transport while keeping them enabled over stateful HTTP transport', async () => {
    const testModule: FeatureModule = {
      toolset: 'users',
      tools: [
        defineTool({
          name: 'get_me',
          description: 'Simple get_me for HTTP transport task test',
          schema: z.object({}),
          outputSchema: z.object({ ok: z.boolean() }),
          readOnly: true,
          handler: () => Promise.resolve({ ok: true }),
        }),
      ],
    };

    const baseConfig = {
      organizationUrl: 'https://dev.azure.com/tasks-org',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat',
      toolsets: ['users'] as const,
      spotlighting: false,
    };
    const runtime = {
      allowPerRequestPat: false,
      eventBufferSize: 100,
      eventPollIntervalMs: 30_000,
    };
    const createServer = (
      cfg: Parameters<typeof createAzureDevOpsServerFromModules>[0],
      deps: Parameters<typeof createAzureDevOpsServerFromModules>[2],
    ) =>
      createAzureDevOpsServerFromModules(
        cfg,
        [testModule],
        deps,
        new Set(['get_me']),
      );

    const statelessEvents = new EventEngine({
      bufferSize: 100,
      pollIntervalMs: 30_000,
    });
    const statelessHttp = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      createServer: createHttpServerFactory(
        baseConfig,
        runtime,
        statelessEvents,
        createServer,
      ),
    });

    const statefulEvents = new EventEngine({
      bufferSize: 100,
      pollIntervalMs: 30_000,
    });
    const statefulHttp = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateful',
      enableJsonResponse: true,
      version: '1.0.0',
      createServer: createHttpServerFactory(
        baseConfig,
        runtime,
        statefulEvents,
        createServer,
      ),
    });

    const postMcp = async (
      url: string,
      body: Record<string, unknown>,
      sessionId?: string,
    ) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      };
      if (sessionId) {
        headers['Mcp-Session-Id'] = sessionId;
      }
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as Record<string, unknown>;
      return {
        status: res.status,
        sessionId: res.headers.get('mcp-session-id') ?? undefined,
        json,
      };
    };

    try {
      // Stateless HTTP: initialize omits capabilities.tasks
      const statelessInit = await postMcp(statelessHttp.url, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '1.0.0' },
        },
      });
      assert.strictEqual(statelessInit.status, 200);
      const statelessCaps = (
        statelessInit.json['result'] as {
          capabilities?: Record<string, unknown>;
        }
      ).capabilities;
      assert.strictEqual(statelessCaps?.['tasks'], undefined);

      // Stateless HTTP: tools/list omits execution.taskSupport
      const statelessTools = await postMcp(statelessHttp.url, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      });
      const toolsArr = (
        statelessTools.json['result'] as {
          tools: Array<Record<string, unknown>>;
        }
      ).tools;
      const firstStatelessTool = toolsArr[0];
      assert.ok(firstStatelessTool !== undefined);
      assert.strictEqual(firstStatelessTool['execution'], undefined);

      // Stateless HTTP: tools/call with params.task returns InvalidParams error
      const statelessTaskCall = await postMcp(statelessHttp.url, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_me', arguments: {}, task: { ttl: 10_000 } },
      });
      const statelessError = statelessTaskCall.json['error'] as {
        code: number;
        message: string;
      };
      assert.strictEqual(statelessError.code, ErrorCode.InvalidParams);
      assert.match(statelessError.message, /stateless HTTP mode/);

      // Stateful HTTP: initialize advertises capabilities.tasks and executes task
      const statefulInit = await postMcp(statefulHttp.url, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '1.0.0' },
        },
      });
      assert.strictEqual(statefulInit.status, 200);
      assert.ok(statefulInit.sessionId);
      const statefulCaps = (
        statefulInit.json['result'] as {
          capabilities?: Record<string, unknown>;
        }
      ).capabilities;
      assert.deepStrictEqual(statefulCaps?.['tasks'], {
        list: {},
        cancel: {},
        requests: { tools: { call: {} } },
      });

      const createdTaskRes = await postMcp(
        statefulHttp.url,
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_me', arguments: {}, task: { ttl: 10_000 } },
        },
        statefulInit.sessionId,
      );
      const taskId = (
        createdTaskRes.json['result'] as { task: { taskId: string } }
      ).task.taskId;
      assert.ok(taskId);

      const taskResultRes = await postMcp(
        statefulHttp.url,
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tasks/result',
          params: { taskId },
        },
        statefulInit.sessionId,
      );
      const structured = (
        taskResultRes.json['result'] as { structuredContent?: { ok?: boolean } }
      ).structuredContent;
      assert.deepStrictEqual(structured, { ok: true });
    } finally {
      await statelessHttp.close();
      await statefulHttp.close();
      statelessEvents.close();
      statefulEvents.close();
    }
  });

  void it('immediately unblocks a waiting tasks/result call on tasks/cancel and on client signal abort even when tool ignores AbortSignal', async () => {
    const started = createDeferred<void>();
    const testModule: FeatureModule = {
      toolset: 'users',
      tools: [
        defineTool({
          name: 'get_me',
          description: 'Never-resolving tool ignoring AbortSignal',
          schema: z.object({}),
          outputSchema: z.object({ ok: z.boolean() }),
          readOnly: true,
          handler: () => {
            started.resolve();
            return new Promise<never>(() => {
              // Intentionally never settles and ignores AbortSignal (simulating non-cancellable SDK call).
            });
          },
        }),
      ],
    };

    const server = createAzureDevOpsServerFromModules(
      {
        organizationUrl: 'https://dev.azure.com/tasks-org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['users'],
      },
      [testModule],
      undefined,
      new Set(['get_me']),
    );

    const client = new Client({ name: 'unblock-client', version: '1.0.0' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);

    try {
      // Case 1: tasks/cancel unblocks waiting tasks/result immediately
      const created = await client.request(
        {
          method: 'tools/call',
          params: { name: 'get_me', arguments: {}, task: { ttl: 30_000 } },
        },
        CreateTaskResultSchema,
      );
      await started.promise;

      const waitingResult = client.request(
        {
          method: 'tasks/result',
          params: { taskId: created.task.taskId },
        },
        CallToolResultSchema,
      );

      // Give tasks/result a tick to enter the waiter branch before cancelling
      await new Promise<void>((r) => {
        setTimeout(r, 15);
      });

      const cancelled = await client.request(
        {
          method: 'tasks/cancel',
          params: { taskId: created.task.taskId },
        },
        CancelTaskResultSchema,
      );
      assert.strictEqual(cancelled.status, 'cancelled');

      await assert.rejects(
        () => waitingResult,
        /did not produce a result \(status: cancelled\)/,
      );

      // Case 2: aborting extra.signal unblocks waiting tasks/result immediately
      const created2 = await client.request(
        {
          method: 'tools/call',
          params: { name: 'get_me', arguments: {}, task: { ttl: 30_000 } },
        },
        CreateTaskResultSchema,
      );

      const abortController = new AbortController();
      const waitingResult2 = client.request(
        {
          method: 'tasks/result',
          params: { taskId: created2.task.taskId },
        },
        CallToolResultSchema,
        { signal: abortController.signal },
      );

      await new Promise<void>((r) => {
        setTimeout(r, 15);
      });
      abortController.abort();

      await assert.rejects(() => waitingResult2);
    } finally {
      await client.close();
      await server.close();
    }
  });

  void it('aborts expired Task B AbortController when Task A completes in background', async () => {
    const taskAGate = createDeferred<void>();
    let taskBAborted = false;
    const taskBStarted = createDeferred<void>();

    const testModule: FeatureModule = {
      toolset: 'users',
      tools: [
        defineTool({
          name: 'get_me',
          description: 'Dual-behavior task tool',
          schema: z.object({ mode: z.enum(['a', 'b']) }),
          outputSchema: z.object({ mode: z.string() }),
          readOnly: true,
          handler: async (ctx, args) => {
            if (args.mode === 'a') {
              await taskAGate.promise;
              return { mode: 'a' };
            }
            return await new Promise<{ mode: string }>((_resolve, reject) => {
              taskBStarted.resolve();
              ctx.signal?.addEventListener('abort', () => {
                taskBAborted = true;
                reject(new Error('Task B aborted'));
              });
            });
          },
        }),
      ],
    };

    const server = createAzureDevOpsServerFromModules(
      {
        organizationUrl: 'https://dev.azure.com/tasks-org',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['users'],
      },
      [testModule],
      undefined,
      new Set(['get_me']),
    );

    const client = new Client({ name: 'prune-client', version: '1.0.0' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);

    const realDateNow = Date.now;
    let fakeNow = 1_700_000_000_000;
    Date.now = () => fakeNow;

    try {
      // Create Task B with minimum TTL (1_000ms) and Task A with a long TTL (30_000ms)
      await client.request(
        {
          method: 'tools/call',
          params: {
            name: 'get_me',
            arguments: { mode: 'b' },
            task: { ttl: 1_000 },
          },
        },
        CreateTaskResultSchema,
      );
      await taskBStarted.promise;

      const taskA = await client.request(
        {
          method: 'tools/call',
          params: {
            name: 'get_me',
            arguments: { mode: 'a' },
            task: { ttl: 30_000 },
          },
        },
        CreateTaskResultSchema,
      );

      // Advance clock past Task B's TTL, then let Task A complete in background
      fakeNow += 2_000;
      assert.strictEqual(taskBAborted, false);
      taskAGate.resolve();

      // Let Task A's background completion handler run BEFORE any tasks/* RPC arrives
      await new Promise<void>((r) => {
        setTimeout(r, 20);
      });
      assert.strictEqual(taskBAborted, true);

      // Verify Task A's result is still retrievable
      const resA = await client.request(
        {
          method: 'tasks/result',
          params: { taskId: taskA.task.taskId },
        },
        CallToolResultSchema,
      );
      assert.deepStrictEqual(resA.structuredContent, { mode: 'a' });
    } finally {
      Date.now = realDateNow;
      await client.close();
      await server.close();
    }
  });
});
