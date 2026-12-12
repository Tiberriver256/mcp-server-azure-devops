import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CallToolResultSchema,
  CancelTaskResultSchema,
  CreateTaskResultSchema,
  GetTaskResultSchema,
  ListTasksResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { createAzureDevOpsServerFromModules } from '../../server-core.ts';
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
      assert.deepStrictEqual(listedTools.tools[0].execution, {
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
      assert.strictEqual(listedTasks.tasks[0].taskId, created.task.taskId);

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
});
