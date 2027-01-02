import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, mock } from 'node:test';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { loadFeatureModules } from '../features/toolset-loader.ts';
import { AuthenticationMethod } from '../shared/auth/auth-method.ts';
import { TOOLSET_NAMES } from '../shared/config/tool-filter.ts';
import { AzureDevOpsValidationError } from '../shared/errors/azure-devops-errors.ts';
import type {
  FastManifestSources,
  ManifestToolEntry,
  ToolsIndex,
  ToolsManifest,
} from './stdio-fast-path.ts';
import {
  loadFastManifestSources,
  startFastStdioServer,
} from './stdio-fast-path.ts';

function makeSampleSources(): FastManifestSources {
  const workItemTool: ManifestToolEntry = {
    name: 'get_work_item',
    title: 'Get Work Item',
    description: 'Read a work item by ID.',
    inputSchema: {
      type: 'object',
      properties: { workItemId: { type: 'number' } },
    },
    annotations: {
      title: 'Get Work Item',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    readOnly: true,
  };
  const writeTool: ManifestToolEntry = {
    name: 'create_work_item',
    title: 'Create Work Item',
    description: 'Create a work item.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
    annotations: {
      title: 'Create Work Item',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    readOnly: false,
  };
  const eventTool: ManifestToolEntry = {
    name: 'list_event_types',
    title: 'List Event Types',
    description: 'List event types.',
    inputSchema: { type: 'object', properties: {} },
    annotations: {
      title: 'List Event Types',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    readOnly: true,
  };

  const manifest: ToolsManifest = {
    version: '0.2.13',
    dynamicWorkItemSchemaTools: ['get_work_item', 'create_work_item'],
    toolsets: {
      'work-items': [workItemTool, writeTool],
      events: [eventTool],
    },
  };
  const index: ToolsIndex = {
    version: manifest.version,
    dynamicWorkItemSchemaTools: manifest.dynamicWorkItemSchemaTools,
    toolsets: {
      'work-items': [
        { name: 'get_work_item', readOnly: true },
        { name: 'create_work_item', readOnly: false },
      ],
      events: [{ name: 'list_event_types', readOnly: true }],
    },
  };

  return {
    index,
    loadFullManifest: () => manifest,
  };
}

function collectJsonLines(stream: PassThrough): {
  lines: Array<Record<string, unknown>>;
  waitForCount: (n: number) => Promise<void>;
} {
  const lines: Array<Record<string, unknown>> = [];
  const waiters: Array<{ count: number; resolve: () => void }> = [];
  let buf = '';
  stream.on('data', (chunk: Buffer | string) => {
    buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.length > 0) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      }
      nl = buf.indexOf('\n');
    }
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter && lines.length >= waiter.count) {
        waiter.resolve();
        waiters.splice(i, 1);
      }
    }
  });
  return {
    lines,
    waitForCount: (n: number) =>
      lines.length >= n
        ? Promise.resolve()
        : new Promise<void>((resolveWait) => {
            waiters.push({ count: n, resolve: resolveWait });
          }),
  };
}

void describe('startFastStdioServer', () => {
  void it('fails fast at startup on invalid config or unknown toolsets', () => {
    const sources = makeSampleSources();
    const createFullServer = mock.fn(() =>
      Promise.reject(new Error('should not be called')),
    );

    assert.throws(
      () =>
        startFastStdioServer({
          config: {
            organizationUrl: '',
            authMethod: AuthenticationMethod.PersonalAccessToken,
            personalAccessToken: 'pat',
          },
          sources,
          createFullServer,
          stdin: new PassThrough(),
          stdout: new PassThrough(),
        }),
      AzureDevOpsValidationError,
    );

    assert.throws(
      () =>
        startFastStdioServer({
          config: {
            organizationUrl: 'https://dev.azure.com/org',
            authMethod: AuthenticationMethod.PersonalAccessToken,
          },
          sources,
          createFullServer,
          stdin: new PassThrough(),
          stdout: new PassThrough(),
        }),
      AzureDevOpsValidationError,
    );

    assert.throws(
      () =>
        startFastStdioServer({
          config: {
            organizationUrl: 'https://dev.azure.com/org',
            authMethod: AuthenticationMethod.PersonalAccessToken,
            personalAccessToken: 'pat',
            toolsets: ['nonexistent-toolset'],
          },
          sources,
          createFullServer,
          stdin: new PassThrough(),
          stdout: new PassThrough(),
        }),
      AzureDevOpsValidationError,
    );

    assert.strictEqual(createFullServer.mock.callCount(), 0);
  });

  void it('answers initialize, ping, and filtered tools/list without loading the SDK server', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const out = collectJsonLines(stdout);
    const createFullServer = mock.fn(() =>
      Promise.reject(new Error('SDK must not load on fast path')),
    );

    const handle = startFastStdioServer({
      config: {
        organizationUrl: 'https://dev.azure.com/example',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
        readOnly: true,
      },
      sources: makeSampleSources(),
      createFullServer,
      stdin,
      stdout,
    });

    stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test', version: '1.0' },
        },
      })}\n`,
    );
    stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    );
    stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`,
    );
    stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} })}\n`,
    );

    await out.waitForCount(3);
    assert.strictEqual(createFullServer.mock.callCount(), 0);
    assert.strictEqual(handle.isUpgraded(), false);

    const initResp = out.lines[0] as {
      id: number;
      result: {
        protocolVersion: string;
        capabilities: Record<string, unknown>;
        serverInfo: { name: string };
      };
    };
    assert.strictEqual(initResp.id, 1);
    assert.strictEqual(initResp.result.protocolVersion, '2025-06-18');
    assert.strictEqual(initResp.result.serverInfo.name, 'azure-devops-mcp');
    assert.ok('extensions' in initResp.result.capabilities);

    const pingResp = out.lines[1] as {
      id: number;
      result: Record<string, unknown>;
    };
    assert.strictEqual(pingResp.id, 2);
    assert.deepStrictEqual(pingResp.result, {});

    const listResp = out.lines[2] as {
      id: number;
      result: { tools: Array<{ name: string; readOnly?: boolean }> };
    };
    assert.strictEqual(listResp.id, 3);
    assert.deepStrictEqual(
      listResp.result.tools.map((t) => t.name),
      ['get_work_item', 'list_event_types'],
    );
    const firstTool = listResp.result.tools[0];
    assert.ok(firstTool);
    assert.strictEqual('readOnly' in firstTool, false);

    await handle.close();
  });

  void it('upgrades lazily on tools/call, replays initialize once with suppressed response, and preserves FIFO order', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const out = collectJsonLines(stdout);
    const receivedBySdk: JSONRPCMessage[] = [];

    const createFullServer = mock.fn(async () => ({
      server: {
        connect: async (transport: Transport) => {
          transport.onmessage = (msg) => {
            receivedBySdk.push(msg);
            if ('id' in msg && 'method' in msg) {
              if (msg.method === 'initialize') {
                void transport.send({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: { protocolVersion: '2025-11-25' },
                });
              } else {
                void transport.send({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: { echoedMethod: msg.method },
                });
              }
            }
          };
          await transport.start();
        },
        close: async () => {},
      },
    }));

    const handle = startFastStdioServer({
      config: {
        organizationUrl: 'https://dev.azure.com/example',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
      },
      sources: makeSampleSources(),
      createFullServer,
      stdin,
      stdout,
    });

    stdin.write(
      [
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-11-25', capabilities: {} },
        }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
          params: {},
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'get_work_item', arguments: {} },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'prompts/list',
          params: {},
        }),
      ].join('\n') + '\n',
    );

    await out.waitForCount(4);
    assert.strictEqual(createFullServer.mock.callCount(), 1);
    assert.strictEqual(handle.isUpgraded(), true);

    assert.deepStrictEqual(
      out.lines.map((l) => l['id']),
      [1, 2, 3, 4],
    );
    assert.deepStrictEqual(
      receivedBySdk.map((m) => ('method' in m ? m.method : 'resp')),
      ['initialize', 'notifications/initialized', 'tools/call', 'prompts/list'],
    );

    await handle.close();
  });

  void it('delegates tools/list to full SDK when defaultProject enables dynamic work-item schemas', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const out = collectJsonLines(stdout);
    const createFullServer = mock.fn(async () => ({
      server: {
        connect: async (transport: Transport) => {
          transport.onmessage = (msg) => {
            if ('id' in msg && 'method' in msg) {
              void transport.send({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  tools: [{ name: 'dynamic_from_sdk' }],
                },
              });
            }
          };
          await transport.start();
        },
        close: async () => {},
      },
    }));

    const handle = startFastStdioServer({
      config: {
        organizationUrl: 'https://dev.azure.com/example',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
        defaultProject: 'MyProject',
      },
      sources: makeSampleSources(),
      createFullServer,
      stdin,
      stdout,
    });

    stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {} },
      })}\n${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      })}\n`,
    );

    await out.waitForCount(2);
    assert.strictEqual(createFullServer.mock.callCount(), 1);
    const listResp = out.lines[1] as {
      id: number;
      result: { tools: Array<{ name: string }> };
    };
    assert.strictEqual(listResp.id, 2);
    assert.strictEqual(listResp.result.tools[0]?.name, 'dynamic_from_sdk');

    await handle.close();
  });

  void it('keeps generated dist/tools-manifest.json in exact parity with live tool definitions when dist/ is built', async (t) => {
    const distDir = resolve(process.cwd(), 'dist');
    if (!existsSync(resolve(distDir, 'tools-manifest.json'))) {
      t.skip('dist/tools-manifest.json not built yet');
      return;
    }

    const sources = loadFastManifestSources(distDir);
    assert.ok(sources, 'Expected dist/tools-index.json to load cleanly');
    const manifest = sources.loadFullManifest();
    assert.ok(manifest, 'Expected dist/tools-manifest.json to load cleanly');

    const modules = await loadFeatureModules(TOOLSET_NAMES);
    for (const mod of modules) {
      const liveTools = mod.tools;
      const manifestTools: readonly ManifestToolEntry[] =
        manifest.toolsets[mod.toolset] ?? [];
      assert.strictEqual(
        manifestTools.length,
        liveTools.length,
        `Toolset '${mod.toolset}' count mismatch`,
      );
      for (let i = 0; i < liveTools.length; i += 1) {
        const liveTool = liveTools[i];
        const entry = manifestTools[i];
        assert.ok(liveTool);
        assert.ok(entry);
        const liveDef = liveTool.toDefinition();
        assert.strictEqual(entry.name, liveDef.name);
        assert.strictEqual(entry.title, liveDef.annotations.title);
        assert.strictEqual(entry.description, liveDef.description);
        assert.strictEqual(entry.readOnly, liveTool.readOnly === true);
        assert.deepStrictEqual(entry.inputSchema, liveDef.inputSchema);
        assert.deepStrictEqual(entry.annotations, liveDef.annotations);
        assert.deepStrictEqual(entry.outputSchema, liveDef.outputSchema);
      }
    }
  });
});
