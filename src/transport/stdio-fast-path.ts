import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { getCallSites } from 'node:util';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { AuthenticationMethod } from '../shared/auth/auth-method.ts';
import { resolveAzureDevOpsBaseUrls } from '../shared/azure-devops-url.ts';
import { VERSION, resolveEnabledTools } from '../shared/config/index.ts';
import type { ToolLike, ToolsetName } from '../shared/config/index.ts';
import {
  AzureDevOpsValidationError,
  redactSecrets,
} from '../shared/errors/azure-devops-errors.ts';
import { logError, logInfo } from '../shared/logging.ts';
import {
  SERVER_DESCRIPTION,
  SERVER_NAME,
  SERVER_TITLE,
  SERVER_WEBSITE_URL,
  buildServerCapabilities,
  buildServerInstructionsText,
  negotiateMcpProtocolVersion,
} from '../shared/mcp-metadata.ts';
import type {
  AzureDevOpsConfig,
  ToolAnnotations,
} from '../shared/types/index.ts';

const MAX_STDIO_BUFFER_BYTES = 16 * 1024 * 1024;
const INIT_REPLAY_SENTINEL_ID = '__ado_mcp_fast_path_init__';

export interface ManifestToolEntry extends ToolLike {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly annotations: ToolAnnotations;
  readonly readOnly: boolean;
}

export interface ToolsIndexEntry extends ToolLike {
  readonly name: string;
  readonly readOnly: boolean;
}

export interface ToolsIndex {
  readonly version: string;
  readonly dynamicWorkItemSchemaTools: readonly string[];
  readonly toolsets: Partial<Record<ToolsetName, readonly ToolsIndexEntry[]>>;
}

export interface ToolsManifest {
  readonly version: string;
  readonly dynamicWorkItemSchemaTools: readonly string[];
  readonly toolsets: Partial<Record<ToolsetName, readonly ManifestToolEntry[]>>;
}

export interface FastManifestSources {
  readonly index: ToolsIndex;
  readonly readPreSerializedAllToolsList?: () => string | null;
  readonly loadFullManifest: () => ToolsManifest | null;
}

export interface FullMcpServerHandle {
  connect(transport: Transport): Promise<void>;
  close(): Promise<void>;
}

export interface FastStdioServerHandle {
  close(): Promise<void>;
  isUpgraded(): boolean;
}

interface JsonRpcIncomingObject {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is string | number {
  return typeof value === 'string' || typeof value === 'number';
}

function isToolsIndex(value: unknown): value is ToolsIndex {
  return (
    isPlainObject(value) &&
    typeof value['version'] === 'string' &&
    Array.isArray(value['dynamicWorkItemSchemaTools']) &&
    isPlainObject(value['toolsets'])
  );
}

function isToolsManifest(value: unknown): value is ToolsManifest {
  return (
    isPlainObject(value) &&
    typeof value['version'] === 'string' &&
    Array.isArray(value['dynamicWorkItemSchemaTools']) &&
    isPlainObject(value['toolsets'])
  );
}

function isJsonRpcMessage(value: unknown): value is JSONRPCMessage {
  return isPlainObject(value) && value['jsonrpc'] === '2.0';
}

function getCurrentModuleDir(): string {
  const globalDirname: unknown = Object.getOwnPropertyDescriptor(
    globalThis,
    '__dirname',
  )?.value;
  if (typeof __dirname === 'string' && __dirname !== globalDirname) {
    return __dirname;
  }
  const scriptName = getCallSites(1)[0]?.scriptName;
  if (scriptName) {
    const filePath = scriptName.startsWith('file://')
      ? fileURLToPath(scriptName)
      : scriptName;
    return dirname(filePath);
  }
  return resolve(process.cwd(), 'src/transport');
}

function resolveDistArtifactCandidates(fileName: string): string[] {
  const dir = getCurrentModuleDir();
  return [
    resolve(dir, '..', fileName),
    resolve(dir, fileName),
    resolve(dir, '../..', fileName),
  ];
}

function readFirstExistingFile(candidates: readonly string[]): {
  readonly path: string;
  readonly content: string;
} | null {
  for (const candidate of candidates) {
    try {
      return { path: candidate, content: readFileSync(candidate, 'utf8') };
    } catch {
      // Try next candidate
    }
  }
  return null;
}

let cachedManifestDir: string | null | undefined;
let cachedToolsIndex: ToolsIndex | null | undefined;
let cachedFullManifest: ToolsManifest | null | undefined;
let cachedPreSerializedAllTools: string | null | undefined;

/**
 * Load the lightweight `dist/tools-index.json` (~2 KB) for zero-SDK startup
 * validation and `initialize`, deferring full `tools-manifest.json` or
 * pre-serialized `tools-list-all.json` reads until `tools/list` arrives.
 */
export function loadFastManifestSources(
  explicitDistDir?: string,
): FastManifestSources | null {
  if (!explicitDistDir && cachedToolsIndex !== undefined) {
    if (!cachedToolsIndex || !cachedManifestDir) {
      return null;
    }
    const dir = cachedManifestDir;
    return {
      index: cachedToolsIndex,
      readPreSerializedAllToolsList: () => readAllToolsListFromDir(dir),
      loadFullManifest: () => loadFullManifestFromDir(dir),
    };
  }

  const indexCandidates = explicitDistDir
    ? [resolve(explicitDistDir, 'tools-index.json')]
    : resolveDistArtifactCandidates('tools-index.json');
  const found = readFirstExistingFile(indexCandidates);
  if (!found) {
    if (!explicitDistDir) {
      cachedToolsIndex = null;
      cachedManifestDir = null;
    }
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(found.content);
    if (!isToolsIndex(parsed)) {
      return null;
    }
    const dir = dirname(found.path);
    if (!explicitDistDir) {
      cachedToolsIndex = parsed;
      cachedManifestDir = dir;
    }
    return {
      index: parsed,
      readPreSerializedAllToolsList: () =>
        readAllToolsListFromDir(dir, Boolean(explicitDistDir)),
      loadFullManifest: () =>
        loadFullManifestFromDir(dir, Boolean(explicitDistDir)),
    };
  } catch {
    return null;
  }
}

function readAllToolsListFromDir(
  dir: string,
  bypassCache = false,
): string | null {
  if (!bypassCache && cachedPreSerializedAllTools !== undefined) {
    return cachedPreSerializedAllTools;
  }
  try {
    const raw = readFileSync(resolve(dir, 'tools-list-all.json'), 'utf8');
    if (!bypassCache) {
      cachedPreSerializedAllTools = raw;
    }
    return raw;
  } catch {
    if (!bypassCache) {
      cachedPreSerializedAllTools = null;
    }
    return null;
  }
}

function loadFullManifestFromDir(
  dir: string,
  bypassCache = false,
): ToolsManifest | null {
  if (!bypassCache && cachedFullManifest !== undefined) {
    return cachedFullManifest;
  }
  try {
    const raw = readFileSync(resolve(dir, 'tools-manifest.json'), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (isToolsManifest(parsed)) {
      if (!bypassCache) {
        cachedFullManifest = parsed;
      }
      return parsed;
    }
  } catch {
    // Manifest absent or invalid
  }
  if (!bypassCache) {
    cachedFullManifest = null;
  }
  return null;
}

function writeRawLine(stdout: Writable, line: string): Promise<void> {
  return new Promise((resolveWrite) => {
    if (stdout.write(line)) {
      resolveWrite();
    } else {
      stdout.once('drain', resolveWrite);
    }
  });
}

function writeJsonLine(stdout: Writable, message: unknown): Promise<void> {
  return writeRawLine(stdout, `${JSON.stringify(message)}\n`);
}

function validateFastStdioConfig(config: AzureDevOpsConfig): {
  readonly organizationUrl: string;
  readonly defaultProject?: string | undefined;
  readonly baseUrlType: 'services' | 'server';
  readonly spotlighting: boolean;
  readonly supportsTasks: boolean;
  readonly dynamicWorkItemSchemas: boolean;
} {
  const organizationUrl = config.organizationUrl?.trim() ?? '';
  if (!organizationUrl) {
    throw new AzureDevOpsValidationError('Organization URL is required');
  }

  const authMethod = config.authMethod ?? AuthenticationMethod.AzureIdentity;
  if (
    authMethod === AuthenticationMethod.PersonalAccessToken &&
    !config.personalAccessToken
  ) {
    throw new AzureDevOpsValidationError(
      'Personal access token is required when using PAT authentication',
    );
  }

  const baseUrls = resolveAzureDevOpsBaseUrls(organizationUrl);

  const trimmedProject = config.defaultProject?.trim();
  const defaultProject =
    trimmedProject &&
    trimmedProject.length > 0 &&
    trimmedProject !== 'no default project'
      ? trimmedProject
      : undefined;

  return {
    organizationUrl,
    defaultProject,
    baseUrlType: baseUrls.type,
    spotlighting: config.spotlighting !== false,
    supportsTasks: config.supportsTasks !== false,
    dynamicWorkItemSchemas: config.dynamicWorkItemSchemas !== false,
  };
}

function isUnfilteredDefaultCatalog(
  config: AzureDevOpsConfig,
  supportsTasks: boolean,
): boolean {
  return (
    supportsTasks &&
    config.readOnly !== true &&
    (!config.toolsets || config.toolsets.length === 0) &&
    (!config.enabledTools || config.enabledTools.length === 0) &&
    (!config.disabledTools || config.disabledTools.length === 0)
  );
}

class StdioBridgeTransport implements Transport {
  private readonly stdout: Writable;
  private readonly onCloseHook: () => void;
  private suppressedResponseId: string | undefined;
  private suppressedResponseResolve: (() => void) | undefined;

  public onclose?: () => void;
  public onerror?: (error: Error) => void;
  public onmessage?: <T extends JSONRPCMessage>(message: T) => void;

  constructor(stdout: Writable, onCloseHook: () => void) {
    this.stdout = stdout;
    this.onCloseHook = onCloseHook;
  }

  async start(): Promise<void> {
    // Listener is managed by the fast-path stdio driver.
  }

  expectSuppressedResponse(id: string): Promise<void> {
    this.suppressedResponseId = id;
    return new Promise<void>((resolveWait) => {
      this.suppressedResponseResolve = resolveWait;
    });
  }

  deliver(message: JSONRPCMessage): void {
    this.onmessage?.(message);
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (
      this.suppressedResponseId !== undefined &&
      'id' in message &&
      message.id === this.suppressedResponseId &&
      ('result' in message || 'error' in message)
    ) {
      this.suppressedResponseId = undefined;
      const done = this.suppressedResponseResolve;
      this.suppressedResponseResolve = undefined;
      done?.();
      return;
    }
    await writeJsonLine(this.stdout, message);
  }

  async close(): Promise<void> {
    this.onCloseHook();
    this.onclose?.();
  }
}

/**
 * Lightweight stdio JSON-RPC fast-path that answers `initialize`,
 * `notifications/initialized`, `ping`, and static `tools/list` directly from
 * build-time manifests without importing `@modelcontextprotocol/sdk` or `zod`.
 * Lazily upgrades to the full SDK `Server` on `tools/call` or any other MCP
 * request, replaying `initialize` transparently with strict FIFO ordering.
 */
export function startFastStdioServer(options: {
  readonly config: AzureDevOpsConfig;
  readonly sources: FastManifestSources;
  readonly createFullServer: () => Promise<{
    readonly server: FullMcpServerHandle;
    readonly closeExtras?: (() => void) | undefined;
  }>;
  readonly stdin?: Readable | undefined;
  readonly stdout?: Writable | undefined;
}): FastStdioServerHandle {
  const { config, sources, createFullServer } = options;
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;

  const validated = validateFastStdioConfig(config);
  const indexCatalog = resolveEnabledTools(sources.index.toolsets, {
    toolsets: config.toolsets,
    enabledTools: config.enabledTools,
    disabledTools: config.disabledTools,
    readOnly: config.readOnly === true,
  });

  const eventToolNames =
    sources.index.toolsets.events?.map((t) => t.name) ?? [];
  const eventsEnabled = eventToolNames.some((name) =>
    indexCatalog.enabledToolNames.has(name),
  );
  const dynamicTargets = new Set(sources.index.dynamicWorkItemSchemaTools);
  const hasDynamicWorkItemSchemaTargets = indexCatalog.tools.some((tool) =>
    dynamicTargets.has(tool.name),
  );

  const capabilities = buildServerCapabilities({
    eventsEnabled,
    supportsTasks: validated.supportsTasks,
  });
  const instructions = buildServerInstructionsText({
    ...(validated.defaultProject !== undefined
      ? { defaultProject: validated.defaultProject }
      : {}),
    baseUrlType: validated.baseUrlType,
    spotlighting: validated.spotlighting,
  });

  const usePreSerializedAllTools = isUnfilteredDefaultCatalog(
    config,
    validated.supportsTasks,
  );
  let cachedStaticToolsResultJson: string | null = null;
  const getStaticListToolsResultJson = (): string | null => {
    if (cachedStaticToolsResultJson !== null) {
      return cachedStaticToolsResultJson;
    }
    if (usePreSerializedAllTools && sources.readPreSerializedAllToolsList) {
      const preSerialized = sources.readPreSerializedAllToolsList();
      if (preSerialized !== null) {
        cachedStaticToolsResultJson = preSerialized;
        return preSerialized;
      }
    }
    const manifest = sources.loadFullManifest();
    if (!manifest) {
      return null;
    }
    const fullCatalog = resolveEnabledTools(manifest.toolsets, {
      toolsets: config.toolsets,
      enabledTools: config.enabledTools,
      disabledTools: config.disabledTools,
      readOnly: config.readOnly === true,
    });
    const payload = {
      tools: fullCatalog.tools.map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
        ...(validated.supportsTasks
          ? { execution: { taskSupport: 'optional' as const } }
          : {}),
        annotations: tool.annotations,
      })),
    };
    cachedStaticToolsResultJson = JSON.stringify(payload);
    return cachedStaticToolsResultJson;
  };

  let closed = false;
  let readBuffer: Buffer = Buffer.alloc(0);
  let savedInitializeParams: Record<string, unknown> | undefined;
  let sawInitialize = false;
  let sawInitializedNotification = false;
  let clientSupportsRoots = false;

  let bridge: StdioBridgeTransport | null = null;
  let fullServer: FullMcpServerHandle | null = null;
  let closeExtras: (() => void) | undefined;
  let upgradePromise: Promise<void> | null = null;
  const pendingMessages: JSONRPCMessage[] = [];

  const detachStdin = (): void => {
    stdin.off('data', onData);
    stdin.off('error', onError);
    if (stdin.listenerCount('data') === 0) {
      stdin.pause();
    }
    readBuffer = Buffer.alloc(0);
  };

  const triggerUpgrade = (): Promise<void> => {
    if (!upgradePromise) {
      upgradePromise = (async () => {
        const created = await createFullServer();
        if (closed) {
          created.closeExtras?.();
          await created.server.close();
          return;
        }
        fullServer = created.server;
        closeExtras = created.closeExtras;

        const nextBridge = new StdioBridgeTransport(stdout, detachStdin);
        await fullServer.connect(nextBridge);

        if (sawInitialize) {
          const replayWait = nextBridge.expectSuppressedResponse(
            INIT_REPLAY_SENTINEL_ID,
          );
          nextBridge.deliver({
            jsonrpc: '2.0',
            id: INIT_REPLAY_SENTINEL_ID,
            method: 'initialize',
            ...(savedInitializeParams !== undefined
              ? { params: savedInitializeParams }
              : {}),
          });
          await replayWait;

          if (sawInitializedNotification) {
            nextBridge.deliver({
              jsonrpc: '2.0',
              method: 'notifications/initialized',
            });
          }
        }

        bridge = nextBridge;
        while (pendingMessages.length > 0 && !closed) {
          const nextMsg = pendingMessages.shift();
          if (nextMsg !== undefined) {
            bridge.deliver(nextMsg);
          }
        }
      })().catch((error: unknown) => {
        const safeMsg = redactSecrets(
          error instanceof Error ? error.message : String(error),
        );
        logError(`Failed to initialize MCP server runtime: ${safeMsg}`);
        while (pendingMessages.length > 0) {
          const queued = pendingMessages.shift();
          if (
            queued !== undefined &&
            'id' in queued &&
            isJsonRpcId(queued.id) &&
            'method' in queued &&
            typeof queued.method === 'string'
          ) {
            void writeJsonLine(stdout, {
              jsonrpc: '2.0',
              id: queued.id,
              error: {
                code: -32603,
                message: safeMsg,
              },
            });
          }
        }
        upgradePromise = null;
      });
    }
    return upgradePromise;
  };

  const handleParsedMessage = (raw: unknown): void => {
    if (closed) {
      return;
    }

    if (!isJsonRpcMessage(raw)) {
      const err = new Error('Invalid JSON-RPC 2.0 message on stdio');
      if (bridge) {
        bridge.onerror?.(err);
      } else {
        logError(err.message);
      }
      return;
    }

    if (bridge) {
      bridge.deliver(raw);
      return;
    }

    if (upgradePromise) {
      pendingMessages.push(raw);
      return;
    }

    const msg: JsonRpcIncomingObject = raw;
    const method = typeof msg.method === 'string' ? msg.method : undefined;

    if (method === 'initialize' && isJsonRpcId(msg.id)) {
      sawInitialize = true;
      savedInitializeParams = isPlainObject(msg.params)
        ? msg.params
        : undefined;
      if (
        savedInitializeParams &&
        isPlainObject(savedInitializeParams['capabilities'])
      ) {
        clientSupportsRoots = Boolean(
          savedInitializeParams['capabilities']['roots'],
        );
      }
      const requestedVersion = savedInitializeParams
        ? savedInitializeParams['protocolVersion']
        : undefined;
      const protocolVersion = negotiateMcpProtocolVersion(requestedVersion);
      void writeJsonLine(stdout, {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion,
          capabilities,
          serverInfo: {
            name: SERVER_NAME,
            title: SERVER_TITLE,
            description: SERVER_DESCRIPTION,
            websiteUrl: SERVER_WEBSITE_URL,
            version: VERSION,
          },
          instructions,
        },
      });
      return;
    }

    if (method === 'notifications/initialized' && msg.id === undefined) {
      sawInitializedNotification = true;
      return;
    }

    if (method === 'ping' && isJsonRpcId(msg.id)) {
      void writeJsonLine(stdout, {
        jsonrpc: '2.0',
        id: msg.id,
        result: {},
      });
      return;
    }

    if (method === 'tools/list' && isJsonRpcId(msg.id)) {
      const needsDynamicSchemas =
        validated.dynamicWorkItemSchemas &&
        hasDynamicWorkItemSchemaTargets &&
        (Boolean(validated.defaultProject) || clientSupportsRoots);
      if (!needsDynamicSchemas) {
        const resultJson = getStaticListToolsResultJson();
        if (resultJson !== null) {
          void writeRawLine(
            stdout,
            `{"jsonrpc":"2.0","id":${JSON.stringify(msg.id)},"result":${resultJson}}\n`,
          );
          return;
        }
      }
    }

    pendingMessages.push(raw);
    void triggerUpgrade();
  };

  const processBuffer = (): void => {
    while (true) {
      const newlineIdx = readBuffer.indexOf(0x0a);
      if (newlineIdx === -1) {
        break;
      }
      const lineBuf = readBuffer.subarray(0, newlineIdx);
      readBuffer = readBuffer.subarray(newlineIdx + 1);

      const line = lineBuf.toString('utf8').replace(/\r$/, '');
      if (line.length === 0) {
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(line);
        handleParsedMessage(parsed);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        if (bridge) {
          bridge.onerror?.(err);
        } else {
          logError(
            `Invalid JSON-RPC message on stdio: ${redactSecrets(err.message)}`,
          );
        }
      }
    }
  };

  const onData = (chunk: Buffer | string): void => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    if (readBuffer.length + buf.length > MAX_STDIO_BUFFER_BYTES) {
      const err = new Error(
        `Stdio message exceeded maximum buffer size (${MAX_STDIO_BUFFER_BYTES} bytes)`,
      );
      if (bridge) {
        bridge.onerror?.(err);
      } else {
        logError(err.message);
      }
      detachStdin();
      return;
    }
    readBuffer =
      readBuffer.length === 0 ? buf : Buffer.concat([readBuffer, buf]);
    processBuffer();
  };

  const onError = (error: Error): void => {
    if (bridge) {
      bridge.onerror?.(error);
    } else {
      logError(`Stdio input error: ${redactSecrets(error.message)}`);
    }
  };

  stdin.on('data', onData);
  stdin.on('error', onError);
  logInfo('Azure DevOps MCP Server running on stdio');

  return {
    isUpgraded: () => bridge !== null || upgradePromise !== null,
    close: async () => {
      if (closed) {
        return;
      }
      closed = true;
      detachStdin();
      if (upgradePromise) {
        await upgradePromise;
      }
      closeExtras?.();
      if (fullServer) {
        await fullServer.close();
      }
    },
  };
}
