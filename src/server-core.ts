import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { ServerOptions } from '@modelcontextprotocol/sdk/server/index.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import {
  CallToolRequestSchema,
  CancelTaskRequestSchema,
  CompleteRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  GetTaskPayloadRequestSchema,
  GetTaskRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListTasksRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  RootsListChangedNotificationSchema,
  SetLevelRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  ALL_KNOWN_TOOL_NAMES,
  KNOWN_TOOLS_BY_TOOLSET,
} from './features/toolset-loader.ts';
import type {
  ResolvedToolCatalog,
  ToolsetName,
} from './shared/config/index.ts';
import { VERSION, resolveEnabledTools } from './shared/config/index.ts';
import type {
  AzureDevOpsConfig,
  ToolAnnotations,
} from './shared/types/index.ts';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
  handleResponseError,
  redactSecrets,
} from './shared/errors/index.ts';
import { logError } from './shared/logging.ts';
import {
  DEFAULT_MCP_LOG_LEVEL,
  formatMcpLogNotification,
  parseMcpLogLevel,
  shouldEmitMcpLog,
} from './shared/mcp-logging.ts';
import type { McpLogLevel } from './shared/mcp-logging.ts';
import {
  SERVER_DESCRIPTION,
  SERVER_NAME,
  SERVER_TITLE,
  SERVER_WEBSITE_URL,
  buildServerCapabilities,
  buildServerInstructionsText,
} from './shared/mcp-metadata.ts';
import { createLazyLoader, loadLazy } from './shared/lazy-load.ts';
import {
  formatToolSourceLabel,
  wrapToolResultWithSpotlighting,
} from './shared/security/spotlighting.ts';
import {
  coalesceInFlight,
  createAzureDevOpsSession,
  disposeAzureDevOpsSession,
  throwIfAborted,
  withToolExecutionContext,
} from './shared/session/azure-devops-session.ts';
import type {
  CreateSessionOptions,
  ReportProgressFn,
  ToolContext,
} from './shared/session/azure-devops-session.ts';
import type {
  FeatureModule,
  McpCallToolResult,
  RegisteredTool,
} from './shared/registry/tool-registry.ts';
import {
  ADO_RESOURCE_TEMPLATES,
  getMimeType,
  isAdoEventResourceUri,
  isAdoWorkItemTypeResourceUri,
  parseAdoResourceUri,
  parseAdoWorkItemTypeResourceUri,
} from './shared/resources/ado-resource-uri.ts';
import { deriveToolResourceLinks } from './shared/resources/tool-resource-links.ts';
import { ADO_EVENT_RESOURCE_TEMPLATES } from './shared/events/event-uri.ts';
import type { EventEngine } from './shared/events/event-engine.ts';
import { isEventsProtocolError } from './shared/events/errors.ts';
import {
  listPromptDefinitions,
  renderPrompt,
} from './shared/prompts/prompt-catalog.ts';
import {
  COMPLETION_CACHE_TTL_MS,
  buildCompletionCacheKey,
  filterAndBoundCompletions,
  isCompletionCacheFresh,
  resolveCompletionTarget,
} from './shared/completions/completion-core.ts';
import type {
  CompletionCacheEntry,
  CompletionTarget,
} from './shared/completions/completion-core.ts';
import {
  parseFileRootUris,
  selectMatchingWorkspaceHint,
} from './shared/roots/workspace-roots.ts';
import type {
  DetectedWorkspaceRemote,
  WorkspaceHint,
} from './shared/roots/workspace-roots.ts';
import {
  cancelTask,
  completeTask,
  createTask,
  createTaskStoreState,
  getTask,
  isTerminalTaskStatus,
  listTasksPage,
  pruneExpiredTasks,
  toMcpTaskWire,
} from './shared/tasks/task-store-core.ts';
import type { TaskStoreError } from './shared/tasks/task-store-core.ts';
import {
  DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES,
  applyDynamicWorkItemOutputSchemas,
  buildProjectWorkItemFieldCatalog,
} from './features/work-items/dynamic-output-schema.ts';
import { buildFormLayoutCacheKey } from './features/work-items/form-layout.ts';

export type AzureDevOpsServer = Server;

/**
 * Mirrors `GitVersionType` from `azure-devops-node-api/interfaces/GitInterfaces.js`
 * without paying the startup cost of loading the full Git interfaces bundle.
 */
const GIT_VERSION_TYPE = {
  Branch: 0,
  Tag: 1,
  Commit: 2,
} as const;

const EventsListRequestSchema = z.object({
  method: z.literal('events/list'),
  params: z.record(z.string(), z.unknown()).optional(),
});

const EventsPollRequestSchema = z.object({
  method: z.literal('events/poll'),
  params: z.record(z.string(), z.unknown()).optional(),
});

const EventsStreamRequestSchema = z.object({
  method: z.literal('events/stream'),
  params: z.record(z.string(), z.unknown()).optional(),
});

const EventsSubscribeRequestSchema = z.object({
  method: z.literal('events/subscribe'),
  params: z.record(z.string(), z.unknown()).optional(),
});

const EventsUnsubscribeRequestSchema = z.object({
  method: z.literal('events/unsubscribe'),
  params: z.record(z.string(), z.unknown()).optional(),
});

const LoggingSetLevelRequestSchema = z.object({
  method: z.literal(SetLevelRequestSchema.shape.method.value),
  params: z.record(z.string(), z.unknown()).optional(),
});

const loadEventEngineModule = createLazyLoader(
  './shared/events/event-engine.js',
  () => import('./shared/events/event-engine.ts'),
);

const EVENTS_DISABLED_MESSAGE =
  "Events functionality is disabled because the 'events' toolset is not enabled";

const DYNAMIC_WORK_ITEM_SCHEMA_TIMEOUT_MS = 2_000;
const DYNAMIC_WORK_ITEM_TOOLS_CACHE_PREFIX = 'dynamicWorkItemTools:';
const MAX_MEMOIZED_TOOL_CATALOGS = 64;

type StaticListToolsResult = {
  tools: Array<{
    name: string;
    title: string;
    description: string;
    inputSchema: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
    execution?: { taskSupport: 'optional' };
    annotations: ToolAnnotations;
  }>;
};

interface MemoizedToolCatalogEntry {
  readonly toolCatalog: ResolvedToolCatalog<RegisteredTool>;
  readonly enabledToolMap: ReadonlyMap<string, RegisteredTool>;
  readonly eventsEnabled: boolean;
  readonly hasDynamicWorkItemSchemaTargets: boolean;
  staticListToolsResult: StaticListToolsResult | null;
}

const toolCatalogMemoCache = new WeakMap<
  readonly FeatureModule[],
  WeakMap<ReadonlySet<string>, Map<string, MemoizedToolCatalogEntry>>
>();

function buildToolCatalogCacheKey(options: {
  readonly toolsets?: readonly string[] | undefined;
  readonly enabledTools?: readonly string[] | undefined;
  readonly disabledTools?: readonly string[] | undefined;
  readonly readOnly: boolean;
  readonly supportsTasks: boolean;
}): string {
  return JSON.stringify([
    options.toolsets ?? null,
    options.enabledTools ?? null,
    options.disabledTools ?? null,
    options.readOnly,
    options.supportsTasks,
  ]);
}

function getOrResolveMemoizedToolCatalog(
  featureModules: readonly FeatureModule[],
  allKnownToolNames: ReadonlySet<string>,
  options: {
    readonly toolsets?: readonly string[] | undefined;
    readonly enabledTools?: readonly string[] | undefined;
    readonly disabledTools?: readonly string[] | undefined;
    readonly readOnly: boolean;
    readonly supportsTasks: boolean;
  },
): { readonly cacheKey: string; readonly entry: MemoizedToolCatalogEntry } {
  const cacheKey = buildToolCatalogCacheKey(options);

  let byKnownNames = toolCatalogMemoCache.get(featureModules);
  if (!byKnownNames) {
    byKnownNames = new WeakMap();
    toolCatalogMemoCache.set(featureModules, byKnownNames);
  }

  let entries = byKnownNames.get(allKnownToolNames);
  if (!entries) {
    entries = new Map();
    byKnownNames.set(allKnownToolNames, entries);
  }

  const existing = entries.get(cacheKey);
  if (existing) {
    // Refresh LRU order
    entries.delete(cacheKey);
    entries.set(cacheKey, existing);
    return { cacheKey, entry: existing };
  }

  const registry: Partial<Record<ToolsetName, readonly RegisteredTool[]>> = {};
  for (const mod of featureModules) {
    registry[mod.toolset] = mod.tools;
  }

  const toolCatalog = resolveEnabledTools(
    registry,
    {
      toolsets: options.toolsets,
      enabledTools: options.enabledTools,
      disabledTools: options.disabledTools,
      readOnly: options.readOnly,
    },
    allKnownToolNames,
  );

  const enabledToolMap = new Map<string, RegisteredTool>();
  for (const tool of toolCatalog.tools) {
    enabledToolMap.set(tool.name, tool);
  }

  const eventsEnabled = KNOWN_TOOLS_BY_TOOLSET.events.some((toolName) =>
    enabledToolMap.has(toolName),
  );

  const hasDynamicWorkItemSchemaTargets = toolCatalog.tools.some((tool) =>
    DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES.has(tool.name),
  );

  const created: MemoizedToolCatalogEntry = {
    toolCatalog,
    enabledToolMap,
    eventsEnabled,
    hasDynamicWorkItemSchemaTargets,
    staticListToolsResult: null,
  };

  if (entries.size >= MAX_MEMOIZED_TOOL_CATALOGS) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) {
      entries.delete(oldest);
    }
  }
  entries.set(cacheKey, created);

  return { cacheKey, entry: created };
}

async function withStrictTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Dynamic work item schema lookup timed out'));
    }, timeoutMs);
  });
  promise.catch(() => {});
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

const EVENT_TEMPLATE_URIS = new Set(
  ADO_EVENT_RESOURCE_TEMPLATES.map((template) => template.uriTemplate),
);

/**
 * Lazily instantiated shared AJV validator provider.
 * Avoids constructing a new `Ajv` compiler (~330 us) on every `new Server()`
 * call (for example, per stateless HTTP request) while remaining 100%
 * spec-compliant if elicitation schema validation is ever invoked.
 */
type JsonSchemaValidatorProvider = NonNullable<
  ServerOptions['jsonSchemaValidator']
>;
let cachedAjvValidator: AjvJsonSchemaValidator | undefined;
const SHARED_JSON_SCHEMA_VALIDATOR: JsonSchemaValidatorProvider = {
  getValidator<T>(
    schema: Parameters<JsonSchemaValidatorProvider['getValidator']>[0],
  ) {
    cachedAjvValidator ??= new AjvJsonSchemaValidator();
    return cachedAjvValidator.getValidator<T>(schema);
  },
};

const STATELESS_TASKS_UNSUPPORTED_MESSAGE =
  'MCP Tasks are not supported in stateless HTTP mode; use stateful HTTP or stdio transport.';

class StatelessTaskGuardServer extends Server {
  protected override assertTaskHandlerCapability(_method: string): void {
    throw new McpError(
      ErrorCode.InvalidParams,
      STATELESS_TASKS_UNSUPPORTED_MESSAGE,
    );
  }
}

function buildServerInstructions(session: ToolContext): string {
  return buildServerInstructionsText({
    ...(session.config.defaultProject !== undefined
      ? { defaultProject: session.config.defaultProject }
      : {}),
    baseUrlType: session.baseUrls.type,
    spotlighting: session.config.spotlighting !== false,
  });
}

function toMcpProtocolError(error: unknown): never {
  if (isEventsProtocolError(error)) {
    throw new McpError(error.code, error.message, error.data);
  }
  if (error instanceof McpError) {
    throw error;
  }
  const safeMessage = redactSecrets(
    error instanceof Error ? error.message : String(error),
  );
  throw new McpError(-32603, safeMessage);
}

/**
 * Create an Azure DevOps MCP Server from an explicit list of loaded feature
 * modules without eagerly importing unselected toolsets.
 */
export function createAzureDevOpsServerFromModules(
  config: AzureDevOpsConfig,
  featureModules: readonly FeatureModule[],
  sessionDeps?: CreateSessionOptions,
  allKnownToolNames: ReadonlySet<string> = ALL_KNOWN_TOOL_NAMES,
): Server {
  const sessionId = sessionDeps?.sessionId ?? `session-${randomUUID()}`;
  const supportsTasks = config.supportsTasks !== false;

  const { cacheKey: toolCatalogCacheKey, entry: memoizedCatalog } =
    getOrResolveMemoizedToolCatalog(featureModules, allKnownToolNames, {
      toolsets: config.toolsets,
      enabledTools: config.enabledTools,
      disabledTools: config.disabledTools,
      readOnly: config.readOnly === true,
      supportsTasks,
    });

  const {
    toolCatalog,
    enabledToolMap,
    eventsEnabled,
    hasDynamicWorkItemSchemaTargets,
  } = memoizedCatalog;

  const ownsEventEngine = eventsEnabled && !sessionDeps?.eventEngine;
  let eventEngine: EventEngine | undefined = eventsEnabled
    ? sessionDeps?.eventEngine
    : undefined;
  let eventEngineInitPromise: Promise<EventEngine> | undefined;
  let serverClosed = false;

  const getOrCreateEventEngine = async (): Promise<EventEngine | undefined> => {
    if (!eventsEnabled || serverClosed) {
      return undefined;
    }
    if (eventEngine) {
      return eventEngine;
    }
    if (!eventEngineInitPromise) {
      eventEngineInitPromise = loadEventEngineModule().then(
        ({ EventEngine: EventEngineCtor }) => {
          const created = new EventEngineCtor({
            ...(config.eventBufferSize !== undefined
              ? { bufferSize: config.eventBufferSize }
              : {}),
            ...(config.eventPollIntervalMs !== undefined
              ? { pollIntervalMs: config.eventPollIntervalMs }
              : {}),
          });
          eventEngine = created;
          if (serverClosed && ownsEventEngine) {
            created.close();
          }
          return created;
        },
        (err: unknown) => {
          eventEngineInitPromise = undefined;
          throw err;
        },
      );
    }
    const resolved = await eventEngineInitPromise;
    return serverClosed ? undefined : resolved;
  };

  const session = createAzureDevOpsSession(config, {
    ...sessionDeps,
    eventEngine,
    ...(eventsEnabled ? { getEventEngine: getOrCreateEventEngine } : {}),
    sessionId,
  });

  const requireEventEngine = async (): Promise<EventEngine> => {
    if (!eventsEnabled) {
      throw new McpError(ErrorCode.InvalidRequest, EVENTS_DISABLED_MESSAGE);
    }
    const active = await getOrCreateEventEngine();
    if (!active) {
      throw new McpError(ErrorCode.InvalidRequest, EVENTS_DISABLED_MESSAGE);
    }
    return active;
  };

  const getListToolsResult = (): StaticListToolsResult => {
    if (!memoizedCatalog.staticListToolsResult) {
      memoizedCatalog.staticListToolsResult = {
        tools: toolCatalog.tools.map((tool) => {
          const def = tool.toDefinition();
          return {
            name: def.name,
            title: def.annotations.title,
            description: def.description,
            inputSchema: def.inputSchema,
            ...(def.outputSchema ? { outputSchema: def.outputSchema } : {}),
            ...(supportsTasks
              ? { execution: { taskSupport: 'optional' as const } }
              : {}),
            annotations: def.annotations,
          };
        }),
      };
    }
    return memoizedCatalog.staticListToolsResult;
  };

  interface TaskTerminalWaiter {
    readonly promise: Promise<void>;
    readonly resolve: () => void;
  }

  const createTaskTerminalWaiter = (): TaskTerminalWaiter => {
    let resolveFn!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolveFn = resolve;
    });
    return { promise, resolve: resolveFn };
  };

  const sessionLogLevels = new Map<string, McpLogLevel>();
  let taskStoreState = createTaskStoreState<McpCallToolResult>();
  const taskControllers = new Map<string, AbortController>();
  const taskTerminalWaiters = new Map<string, TaskTerminalWaiter>();

  const settleTaskTerminalWaiter = (taskId: string): void => {
    const terminalWaiter = taskTerminalWaiters.get(taskId);
    if (terminalWaiter) {
      taskTerminalWaiters.delete(taskId);
      terminalWaiter.resolve();
    }
  };

  const pruneSessionTasks = (nowMs: number): void => {
    const pruned = pruneExpiredTasks(taskStoreState, nowMs);
    taskStoreState = pruned.state;
    const expiryReason =
      pruned.expiredTaskIds.length > 0
        ? new DOMException('Task expired', 'AbortError')
        : undefined;
    for (const expiredId of pruned.expiredTaskIds) {
      taskControllers.get(expiredId)?.abort(expiryReason);
      taskControllers.delete(expiredId);
      settleTaskTerminalWaiter(expiredId);
    }
  };

  function toTaskProtocolError(error: TaskStoreError): never {
    if (error.code === 'capacity_exceeded') {
      throw new McpError(ErrorCode.InternalError, error.message);
    }
    throw new McpError(ErrorCode.InvalidParams, error.message);
  }

  const ServerCtor = supportsTasks ? Server : StatelessTaskGuardServer;
  const server = new ServerCtor(
    {
      name: SERVER_NAME,
      title: SERVER_TITLE,
      description: SERVER_DESCRIPTION,
      websiteUrl: SERVER_WEBSITE_URL,
      version: VERSION,
    },
    {
      instructions: buildServerInstructions(session),
      jsonSchemaValidator: SHARED_JSON_SCHEMA_VALIDATOR,
      capabilities: buildServerCapabilities({
        eventsEnabled,
        supportsTasks,
      }),
    },
  );

  const emitMcpLog = async (
    level: McpLogLevel,
    logger: string,
    data: unknown,
    targetSessionId?: string,
  ): Promise<void> => {
    const key = targetSessionId ?? sessionId;
    const minLevel = sessionLogLevels.get(key) ?? DEFAULT_MCP_LOG_LEVEL;
    if (!shouldEmitMcpLog(level, minLevel) || !server.transport) {
      return;
    }
    try {
      const params = formatMcpLogNotification({ level, logger, data });
      await server.notification({
        method: 'notifications/message',
        params,
      });
    } catch {
      // Best-effort protocol logging must never interrupt tool execution or touch stdout.
    }
  };

  const WORKSPACE_HINT_CACHE_KEY = 'workspace:roots-hint';
  let rootsGeneration = 0;
  let workspaceHintInFlight:
    | {
        readonly generation: number;
        readonly promise: Promise<WorkspaceHint | undefined>;
      }
    | undefined;
  interface WorkspaceHintCacheEntry {
    readonly resolved: true;
    readonly hint: WorkspaceHint | undefined;
  }

  const isWorkspaceHintCacheEntry = (
    value: unknown,
  ): value is WorkspaceHintCacheEntry =>
    typeof value === 'object' &&
    value !== null &&
    'resolved' in value &&
    value.resolved === true;

  const isCompletionCacheEntry = (
    value: unknown,
  ): value is CompletionCacheEntry =>
    typeof value === 'object' &&
    value !== null &&
    'candidates' in value &&
    Array.isArray(value.candidates) &&
    'expiresAtMs' in value &&
    typeof value.expiresAtMs === 'number';

  const resolveWorkspaceHint = async (): Promise<WorkspaceHint | undefined> => {
    if (
      session.config.defaultProject ||
      session.config.transport === 'http' ||
      !server.getClientCapabilities()?.roots
    ) {
      return undefined;
    }

    const rawCached = session.sessionCache?.get(WORKSPACE_HINT_CACHE_KEY);
    if (isWorkspaceHintCacheEntry(rawCached)) {
      return rawCached.hint;
    }
    if (rawCached !== undefined) {
      session.sessionCache?.delete(WORKSPACE_HINT_CACHE_KEY);
    }

    const generation = rootsGeneration;
    if (workspaceHintInFlight?.generation === generation) {
      return workspaceHintInFlight.promise;
    }

    const lookupPromise = (async (): Promise<WorkspaceHint | undefined> => {
      let hint: WorkspaceHint | undefined;
      try {
        const rootsResult = await server.listRoots();
        const localPaths = parseFileRootUris(
          (rootsResult.roots ?? []).map((root) => ({
            uri: root.uri,
            ...(root.name !== undefined ? { name: root.name } : {}),
          })),
        );
        if (localPaths.length > 0) {
          const detectGitRemote: (cwd: string) =>
            | {
                readonly orgUrl: string;
                readonly project?: string | undefined;
                readonly repository?: string | undefined;
                readonly isCloud: boolean;
              }
            | undefined
            | Promise<
                | {
                    readonly orgUrl: string;
                    readonly project?: string | undefined;
                    readonly repository?: string | undefined;
                    readonly isCloud: boolean;
                  }
                | undefined
              > =
            sessionDeps?.detectGitRemote ??
            (await loadLazy('./cli/probe.js', () => import('./cli/probe.ts')))
              .detectAzureDevOpsFromGitCwdAsync;
          const detected: DetectedWorkspaceRemote[] = [];
          for (const localPath of localPaths) {
            try {
              const remote = await detectGitRemote(localPath);
              if (remote) {
                detected.push({
                  path: localPath,
                  orgUrl: remote.orgUrl,
                  ...(remote.project !== undefined
                    ? { project: remote.project }
                    : {}),
                  ...(remote.repository !== undefined
                    ? { repository: remote.repository }
                    : {}),
                  isCloud: remote.isCloud,
                });
              }
            } catch {
              // Skip unreadable or non-Git roots without failing the request.
            }
          }
          hint = selectMatchingWorkspaceHint(
            session.config.organizationUrl,
            detected,
          );
        }
      } catch {
        hint = undefined;
      }

      if (!serverClosed && generation === rootsGeneration) {
        session.sessionCache?.set(WORKSPACE_HINT_CACHE_KEY, {
          resolved: true,
          hint,
        } satisfies WorkspaceHintCacheEntry);
      }
      return hint;
    })().finally(() => {
      if (workspaceHintInFlight?.generation === generation) {
        workspaceHintInFlight = undefined;
      }
    });

    workspaceHintInFlight = { generation, promise: lookupPromise };
    return lookupPromise;
  };

  const localMetadataInFlight = new Map<string, Promise<unknown>>();
  const coalesceMetadata = <T>(
    key: string,
    loader: () => Promise<T>,
  ): Promise<T> => {
    if (typeof session.sharedMetadataCache?.coalesce === 'function') {
      return session.sharedMetadataCache.coalesce(key, loader);
    }
    return coalesceInFlight(localMetadataInFlight, key, loader);
  };

  const getCachedCompletionCandidates = async (
    cacheKey: string,
    fetcher: () => Promise<readonly string[]>,
    fallback: readonly string[] = [],
  ): Promise<readonly string[]> => {
    const completionCache = session.sharedMetadataCache ?? session.sessionCache;
    const now = Date.now();
    const rawCached = completionCache?.get(cacheKey);
    if (rawCached !== undefined) {
      if (
        isCompletionCacheEntry(rawCached) &&
        isCompletionCacheFresh(rawCached, now)
      ) {
        return fallback.length > 0
          ? [...rawCached.candidates, ...fallback]
          : rawCached.candidates;
      }
      completionCache?.delete(cacheKey);
    }
    try {
      const live = await coalesceMetadata(cacheKey, async () => {
        const fetched = await fetcher();
        const snapshot = [...fetched];
        if (Boolean(session.sharedMetadataCache) || !serverClosed) {
          completionCache?.set(cacheKey, {
            candidates: snapshot,
            expiresAtMs: Date.now() + COMPLETION_CACHE_TTL_MS,
          } satisfies CompletionCacheEntry);
        }
        return snapshot;
      });
      return fallback.length > 0 ? [...live, ...fallback] : live;
    } catch {
      return fallback;
    }
  };

  const resolveCompletionOrgKey = (
    explicitOrganizationId?: string,
  ): string | undefined =>
    explicitOrganizationId ??
    session.baseUrls.organization ??
    session.baseUrls.collection;

  const lookupCompletionCandidates = async (
    target: CompletionTarget,
    workspaceHint: WorkspaceHint | undefined,
  ): Promise<readonly string[]> => {
    switch (target.kind) {
      case 'none':
        return [];
      case 'organizations': {
        const configuredOrg =
          session.baseUrls.organization ?? session.baseUrls.collection;
        return configuredOrg ? [configuredOrg] : [];
      }
      case 'projects': {
        const fallback = [
          session.config.defaultProject,
          workspaceHint?.project,
        ].filter(
          (value): value is string =>
            typeof value === 'string' && value.trim().length > 0,
        );
        const orgKey = resolveCompletionOrgKey(target.organizationId);
        const cacheKey = buildCompletionCacheKey(
          'projects',
          orgKey !== undefined ? { organizationId: orgKey } : {},
        );
        return await getCachedCompletionCandidates(
          cacheKey,
          async () => {
            const [connection, { listProjects }] = await Promise.all([
              session.getWebApi(target.organizationId),
              loadLazy(
                './features/projects/list-projects/feature.js',
                () => import('./features/projects/list-projects/feature.ts'),
              ),
            ]);
            const projects = await listProjects(connection, { top: 200 });
            return projects
              .map((project) => project.name)
              .filter((name): name is string => typeof name === 'string');
          },
          fallback,
        );
      }
      case 'repositories': {
        const projectId =
          target.projectId ??
          session.config.defaultProject ??
          workspaceHint?.project;
        if (!projectId) {
          return [];
        }
        const fallback =
          workspaceHint?.repository &&
          workspaceHint.project.toLowerCase() === projectId.toLowerCase()
            ? [workspaceHint.repository]
            : [];
        const orgKey = resolveCompletionOrgKey(target.organizationId);
        const cacheKey = buildCompletionCacheKey('repositories', {
          ...(orgKey !== undefined ? { organizationId: orgKey } : {}),
          projectId,
        });
        return await getCachedCompletionCandidates(
          cacheKey,
          async () => {
            const [connection, { listRepositories }] = await Promise.all([
              session.getWebApi(target.organizationId),
              loadLazy(
                './features/repositories/list-repositories/feature.js',
                () =>
                  import('./features/repositories/list-repositories/feature.ts'),
              ),
            ]);
            const repos = await listRepositories(connection, { projectId });
            return repos
              .map((repo) => repo.name)
              .filter((name): name is string => typeof name === 'string');
          },
          fallback,
        );
      }
      case 'teams': {
        const projectId =
          target.projectId ??
          session.config.defaultProject ??
          workspaceHint?.project;
        const orgKey = resolveCompletionOrgKey(target.organizationId);
        const cacheKey = buildCompletionCacheKey('teams', {
          ...(orgKey !== undefined ? { organizationId: orgKey } : {}),
          ...(projectId !== undefined ? { projectId } : {}),
        });
        return await getCachedCompletionCandidates(cacheKey, async () => {
          const [connection, { listTeams }] = await Promise.all([
            session.getWebApi(target.organizationId),
            loadLazy(
              './features/projects/list-teams/feature.js',
              () => import('./features/projects/list-teams/feature.ts'),
            ),
          ]);
          const teams = await listTeams(connection, {
            ...(projectId ? { projectId } : { allProjects: true }),
            top: 100,
          });
          return teams
            .map((team) => team.name)
            .filter((name): name is string => typeof name === 'string');
        });
      }
      case 'branches': {
        const projectId =
          target.projectId ??
          session.config.defaultProject ??
          workspaceHint?.project;
        const repositoryId = target.repositoryId ?? workspaceHint?.repository;
        if (!projectId || !repositoryId) {
          return [];
        }
        const orgKey = resolveCompletionOrgKey(target.organizationId);
        const cacheKey = buildCompletionCacheKey('branches', {
          ...(orgKey !== undefined ? { organizationId: orgKey } : {}),
          projectId,
          repositoryId,
        });
        return await getCachedCompletionCandidates(cacheKey, async () => {
          const [connection, { listBranches }] = await Promise.all([
            session.getWebApi(target.organizationId),
            loadLazy(
              './features/repositories/list-branches/feature.js',
              () => import('./features/repositories/list-branches/feature.ts'),
            ),
          ]);
          const result = await listBranches(connection, {
            projectId,
            repositoryId,
            top: 200,
          });
          return result.branches.map((branch) => branch.name);
        });
      }
      case 'work-item-types': {
        const projectId =
          target.projectId ??
          session.config.defaultProject ??
          workspaceHint?.project;
        if (!projectId) {
          return [];
        }
        const orgKey = resolveCompletionOrgKey(target.organizationId);
        const cacheKey = buildCompletionCacheKey('work-item-types', {
          ...(orgKey !== undefined ? { organizationId: orgKey } : {}),
          projectId,
        });
        return await getCachedCompletionCandidates(cacheKey, async () => {
          const connection = await session.getWebApi(target.organizationId);
          const witApi = await connection.getWorkItemTrackingApi();
          const types = (await witApi.getWorkItemTypes(projectId)) ?? [];
          return types
            .map((itemType) => itemType.name)
            .filter((name): name is string => typeof name === 'string');
        });
      }
      default: {
        const _exhaustive: never = target;
        return _exhaustive;
      }
    }
  };

  server.onclose = () => {
    serverClosed = true;
    if (taskControllers.size > 0) {
      const closeReason = new DOMException('Server closed', 'AbortError');
      for (const controller of taskControllers.values()) {
        controller.abort(closeReason);
      }
      taskControllers.clear();
    }
    for (const terminalWaiter of taskTerminalWaiters.values()) {
      terminalWaiter.resolve();
    }
    taskTerminalWaiters.clear();
    taskStoreState = createTaskStoreState<McpCallToolResult>();
    sessionLogLevels.clear();
    localMetadataInFlight.clear();
    // Clear only request/session-owned state; never clear injected shared caches.
    session.sessionCache?.clear();
    disposeAzureDevOpsSession(session);
    eventEngine?.cleanupSession(sessionId);
    if (ownsEventEngine) {
      eventEngine?.close();
    }
  };

  interface DynamicWorkItemToolsCacheEntry {
    readonly resolved: true;
    readonly result: ReturnType<typeof getListToolsResult>;
  }

  const isDynamicWorkItemToolsCacheEntry = (
    value: unknown,
  ): value is DynamicWorkItemToolsCacheEntry =>
    typeof value === 'object' &&
    value !== null &&
    'resolved' in value &&
    value.resolved === true &&
    'result' in value &&
    typeof value.result === 'object' &&
    value.result !== null &&
    Array.isArray((value.result as { tools?: unknown }).tools);

  server.setNotificationHandler(RootsListChangedNotificationSchema, () => {
    rootsGeneration += 1;
    workspaceHintInFlight = undefined;
    session.sessionCache?.delete(WORKSPACE_HINT_CACHE_KEY);
    if (session.sessionCache) {
      for (const key of Array.from(session.sessionCache.keys())) {
        if (key.startsWith(DYNAMIC_WORK_ITEM_TOOLS_CACHE_PREFIX)) {
          session.sessionCache.delete(key);
        }
      }
    }
    for (const key of Array.from(localMetadataInFlight.keys())) {
      if (key.startsWith(DYNAMIC_WORK_ITEM_TOOLS_CACHE_PREFIX)) {
        localMetadataInFlight.delete(key);
      }
    }
    if (
      session.config.dynamicWorkItemSchemas !== false &&
      hasDynamicWorkItemSchemaTargets &&
      server.transport
    ) {
      void server.sendToolListChanged().catch(() => {});
    }
  });

  server.setRequestHandler(ListPromptsRequestSchema, () => {
    return {
      prompts: listPromptDefinitions().map((prompt) => ({
        name: prompt.name,
        title: prompt.title,
        description: prompt.description,
        arguments: prompt.arguments.map((arg) => ({ ...arg })),
      })),
    };
  });

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    try {
      const workspaceHint = await resolveWorkspaceHint();
      const defaultProject =
        session.config.defaultProject ?? workspaceHint?.project;
      const defaultRepository = workspaceHint?.repository;
      const rendered = renderPrompt(
        request.params.name,
        request.params.arguments,
        {
          ...(defaultProject !== undefined ? { defaultProject } : {}),
          ...(defaultRepository !== undefined ? { defaultRepository } : {}),
        },
      );
      return {
        description: rendered.description,
        messages: rendered.messages.map((message) => ({
          role: message.role,
          content: {
            type: message.content.type,
            text: message.content.text,
          },
        })),
      };
    } catch (error) {
      if (error instanceof AzureDevOpsValidationError) {
        throw new McpError(
          ErrorCode.InvalidParams,
          redactSecrets(error.message),
        );
      }
      toMcpProtocolError(error);
    }
  });

  server.setRequestHandler(CompleteRequestSchema, async (request) => {
    try {
      const completionArgs = request.params.context?.arguments;
      const target = resolveCompletionTarget({
        ref: request.params.ref,
        argument: request.params.argument,
        ...(request.params.context !== undefined
          ? {
              context:
                completionArgs !== undefined
                  ? { arguments: completionArgs }
                  : {},
            }
          : {}),
      });
      const workspaceHint =
        target.kind === 'none' ? undefined : await resolveWorkspaceHint();
      const candidates = await lookupCompletionCandidates(
        target,
        workspaceHint,
      );
      const completion = filterAndBoundCompletions(
        candidates,
        request.params.argument.value,
      );
      return {
        completion: {
          values: [...completion.values],
          total: completion.total,
          hasMore: completion.hasMore,
        },
      };
    } catch {
      return {
        completion: {
          values: [],
          total: 0,
          hasMore: false,
        },
      };
    }
  });

  server.setRequestHandler(LoggingSetLevelRequestSchema, (request, extra) => {
    try {
      const level = parseMcpLogLevel(request.params?.['level']);
      const key = extra?.sessionId ?? sessionId;
      sessionLogLevels.set(key, level);
      return {};
    } catch (error) {
      throw new McpError(
        ErrorCode.InvalidParams,
        redactSecrets(error instanceof Error ? error.message : String(error)),
      );
    }
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const staticResult = getListToolsResult();
    if (
      session.config.dynamicWorkItemSchemas === false ||
      !hasDynamicWorkItemSchemaTargets
    ) {
      return staticResult;
    }

    const generation = rootsGeneration;
    const targetProject =
      session.config.defaultProject ?? (await resolveWorkspaceHint())?.project;
    if (!targetProject) {
      return staticResult;
    }

    const dynamicOrgKey =
      session.baseUrls.organization ?? session.baseUrls.collection ?? 'default';
    const cacheKey = `${DYNAMIC_WORK_ITEM_TOOLS_CACHE_PREFIX}${dynamicOrgKey.trim().toLowerCase()}\0${targetProject.trim().toLowerCase()}\0${toolCatalogCacheKey}`;
    const schemaCache = session.sharedMetadataCache ?? session.sessionCache;
    const rawPrimaryCached = schemaCache?.get(cacheKey);
    if (isDynamicWorkItemToolsCacheEntry(rawPrimaryCached)) {
      return rawPrimaryCached.result;
    }
    if (rawPrimaryCached !== undefined) {
      schemaCache?.delete(cacheKey);
    }

    if (session.sessionCache && session.sessionCache !== schemaCache) {
      const rawSessionCached = session.sessionCache.get(cacheKey);
      if (isDynamicWorkItemToolsCacheEntry(rawSessionCached)) {
        return rawSessionCached.result;
      }
      if (rawSessionCached !== undefined) {
        session.sessionCache.delete(cacheKey);
      }
    }

    try {
      const enrichedResult = await coalesceMetadata(cacheKey, async () => {
        const result = await withStrictTimeout(
          (async () => {
            const connection = await session.getWebApi();
            const witApi = await connection.getWorkItemTrackingApi();
            if (typeof witApi.getWorkItemTypes !== 'function') {
              return staticResult;
            }

            const workItemTypesPromise = witApi.getWorkItemTypes(targetProject);
            const fieldDefinitionsPromise =
              typeof witApi.getFields === 'function'
                ? witApi.getFields(targetProject).catch(() => undefined)
                : Promise.resolve(undefined);

            const [workItemTypes, fieldDefinitions] = await Promise.all([
              workItemTypesPromise,
              fieldDefinitionsPromise,
            ]);

            if (!Array.isArray(workItemTypes) || workItemTypes.length === 0) {
              return staticResult;
            }

            const catalog = buildProjectWorkItemFieldCatalog({
              projectId: targetProject,
              workItemTypes,
              ...(Array.isArray(fieldDefinitions) ? { fieldDefinitions } : {}),
            });

            if (
              (Boolean(session.sharedMetadataCache) || !serverClosed) &&
              generation === rootsGeneration &&
              schemaCache
            ) {
              for (const entry of catalog.formLayouts) {
                const layoutKey = buildFormLayoutCacheKey(
                  dynamicOrgKey,
                  targetProject,
                  entry.workItemTypeName,
                );
                schemaCache.set(layoutKey, entry.layout);
              }
            }

            if (catalog.fields.length === 0) {
              return staticResult;
            }

            return {
              tools: applyDynamicWorkItemOutputSchemas(
                staticResult.tools,
                catalog,
              ),
            };
          })(),
          DYNAMIC_WORK_ITEM_SCHEMA_TIMEOUT_MS,
        );

        if (
          (Boolean(session.sharedMetadataCache) || !serverClosed) &&
          generation === rootsGeneration
        ) {
          schemaCache?.set(cacheKey, {
            resolved: true,
            result,
          } satisfies DynamicWorkItemToolsCacheEntry);
        }
        return result;
      });
      return enrichedResult;
    } catch {
      if (!serverClosed && generation === rootsGeneration) {
        // Cache fallback only in per-request/session state so transient errors
        // never poison an injected shared cache.
        session.sessionCache?.set(cacheKey, {
          resolved: true,
          result: staticResult,
        } satisfies DynamicWorkItemToolsCacheEntry);
      }
      return staticResult;
    }
  });

  server.setRequestHandler(ListResourcesRequestSchema, () => {
    return { resources: [] };
  });

  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => {
    const resourceTemplates = eventsEnabled
      ? [...ADO_RESOURCE_TEMPLATES]
      : ADO_RESOURCE_TEMPLATES.filter(
          (template) => !EVENT_TEMPLATE_URIS.has(template.uriTemplate),
        );
    return { resourceTemplates };
  });

  server.setRequestHandler(SubscribeRequestSchema, async (request) => {
    try {
      const activeEventEngine = await requireEventEngine();
      const uri = request.params.uri;
      await activeEventEngine.subscribeResource(
        sessionId,
        uri,
        session,
        async (updatedUri) => {
          try {
            await server.sendResourceUpdated({ uri: updatedUri });
          } catch (notifyErr) {
            const safeMsg = redactSecrets(
              notifyErr instanceof Error
                ? notifyErr.message
                : String(notifyErr),
            );
            logError(`Failed to send resource update notification: ${safeMsg}`);
          }
        },
      );
      return {};
    } catch (error) {
      toMcpProtocolError(error);
    }
  });

  server.setRequestHandler(UnsubscribeRequestSchema, async (request) => {
    try {
      const activeEventEngine = await requireEventEngine();
      activeEventEngine.unsubscribeResource(sessionId, request.params.uri);
      return {};
    } catch (error) {
      toMcpProtocolError(error);
    }
  });

  server.setRequestHandler(EventsListRequestSchema, async () => {
    try {
      const activeEventEngine = await requireEventEngine();
      const res = activeEventEngine.listEvents();
      return {
        resultType: res.resultType,
        events: [...res.events],
      };
    } catch (error) {
      toMcpProtocolError(error);
    }
  });

  server.setRequestHandler(EventsPollRequestSchema, async (request) => {
    try {
      const activeEventEngine = await requireEventEngine();
      const res = activeEventEngine.pollEvents(request.params ?? {});
      return {
        resultType: res.resultType,
        events: [...res.events],
        cursor: res.cursor,
        truncated: res.truncated,
        hasMore: res.hasMore,
        nextPollMs: res.nextPollMs,
      };
    } catch (error) {
      toMcpProtocolError(error);
    }
  });

  server.setRequestHandler(
    EventsStreamRequestSchema,
    async (request, extra) => {
      try {
        const activeEventEngine = await requireEventEngine();
        await activeEventEngine.openStream(
          request.params ?? {},
          async (notification) => {
            await extra.sendNotification({
              method: notification.method,
              params: notification.params,
            });
          },
          extra.signal,
          extra.requestId,
          sessionId,
        );
        return {
          resultType: 'complete',
          reason: 'closed',
        };
      } catch (error) {
        toMcpProtocolError(error);
      }
    },
  );

  server.setRequestHandler(EventsSubscribeRequestSchema, async () => {
    const activeEventEngine = await requireEventEngine();
    toMcpProtocolError(
      activeEventEngine.createUnsupportedError('events/subscribe'),
    );
  });

  server.setRequestHandler(EventsUnsubscribeRequestSchema, async () => {
    const activeEventEngine = await requireEventEngine();
    toMcpProtocolError(
      activeEventEngine.createUnsupportedError('events/unsubscribe'),
    );
  });

  server.setRequestHandler(
    ReadResourceRequestSchema,
    async (request, extra) => {
      try {
        if (isAdoEventResourceUri(request.params.uri)) {
          const activeEventEngine = await requireEventEngine();
          const feed = activeEventEngine.readEventResource(request.params.uri);
          return {
            contents: [
              {
                uri: request.params.uri,
                mimeType: 'application/json',
                text: JSON.stringify(feed, null, 2),
              },
            ],
          };
        }

        if (isAdoWorkItemTypeResourceUri(request.params.uri)) {
          const parsedType = parseAdoWorkItemTypeResourceUri(
            request.params.uri,
          );
          const [connection, { getWorkItemType }] = await Promise.all([
            session.getWebApi(parsedType.organization),
            loadLazy(
              './features/work-items/get-work-item-type/feature.js',
              () =>
                import('./features/work-items/get-work-item-type/feature.ts'),
            ),
          ]);
          const sessionCache =
            session.sharedMetadataCache ?? session.sessionCache;
          const metadata = await getWorkItemType(connection, {
            projectId: parsedType.project,
            workItemType: parsedType.workItemType,
            ...(sessionCache !== undefined ? { sessionCache } : {}),
            organizationKey: parsedType.organization,
          });
          return {
            contents: [
              {
                uri: request.params.uri,
                mimeType: 'application/json',
                text: JSON.stringify(metadata, null, 2),
              },
            ],
          };
        }

        const parsed = parseAdoResourceUri(request.params.uri);
        const connection = await session.getWebApi(parsed.organization);

        let versionDescriptor:
          | { versionType: number; version: string }
          | undefined;

        switch (parsed.ref.kind) {
          case 'default':
            break;
          case 'branch':
            versionDescriptor = {
              versionType: GIT_VERSION_TYPE.Branch,
              version: parsed.ref.branch,
            };
            break;
          case 'commit':
            versionDescriptor = {
              versionType: GIT_VERSION_TYPE.Commit,
              version: parsed.ref.commit,
            };
            break;
          case 'tag':
            versionDescriptor = {
              versionType: GIT_VERSION_TYPE.Tag,
              version: parsed.ref.tag,
            };
            break;
          case 'pullrequest': {
            const gitApi = await connection.getGitApi();
            const pr = await gitApi.getPullRequestById(
              parsed.ref.pullRequestId,
              parsed.project,
            );
            if (!pr) {
              throw new AzureDevOpsResourceNotFoundError(
                `Pull request ${parsed.ref.pullRequestId} not found in project '${parsed.project}'`,
              );
            }

            const sourceCommit = pr.lastMergeSourceCommit?.commitId;
            const sourceBranch = pr.sourceRefName?.replace(
              /^refs\/heads\//,
              '',
            );

            if (sourceCommit) {
              versionDescriptor = {
                versionType: GIT_VERSION_TYPE.Commit,
                version: sourceCommit,
              };
            } else if (sourceBranch) {
              versionDescriptor = {
                versionType: GIT_VERSION_TYPE.Branch,
                version: sourceBranch,
              };
            }
            break;
          }
        }

        const { getFileContent } = await loadLazy(
          './features/repositories/get-file-content/feature.js',
          () => import('./features/repositories/get-file-content/feature.ts'),
        );
        const fileContent = await getFileContent(
          connection,
          parsed.project,
          parsed.repository,
          parsed.path,
          versionDescriptor,
        );

        return {
          contents: [
            {
              uri: request.params.uri,
              mimeType: fileContent.isDirectory
                ? 'application/json'
                : getMimeType(parsed.path),
              text: fileContent.content,
            },
          ],
        };
      } catch (error) {
        if (isEventsProtocolError(error)) {
          throw new McpError(error.code, error.message, error.data);
        }
        if (error instanceof McpError) {
          throw error;
        }
        const safeMessage = redactSecrets(
          error instanceof Error ? error.message : String(error),
        );
        logError(`Error reading resource: ${safeMessage}`);
        void emitMcpLog(
          'error',
          'resources',
          { uri: request.params.uri, error: safeMessage },
          extra?.sessionId,
        );
        if (error instanceof AzureDevOpsError) {
          if (safeMessage !== error.message) {
            error.message = safeMessage;
          }
          throw error;
        }
        throw new AzureDevOpsResourceNotFoundError(
          `Failed to read resource: ${safeMessage}`,
        );
      }
    },
  );

  const executeToolPipeline = async (
    toolName: string,
    rawArgs: unknown,
    options: {
      readonly signal?: AbortSignal | undefined;
      readonly progressToken?: string | number | undefined;
      readonly sendNotification?:
        | ((notification: {
            method: 'notifications/progress';
            params: Record<string, unknown>;
          }) => Promise<void>)
        | undefined;
      readonly requestSessionId?: string | undefined;
    },
  ): Promise<McpCallToolResult> => {
    try {
      const tool = enabledToolMap.get(toolName);
      if (!tool) {
        if (toolCatalog.readOnlyBlockedNames.has(toolName)) {
          throw new AzureDevOpsValidationError(
            `Tool '${toolName}' is disabled in read-only mode`,
          );
        }
        if (toolCatalog.allToolNames.has(toolName)) {
          throw new AzureDevOpsValidationError(
            `Tool '${toolName}' is disabled by server configuration`,
          );
        }
        throw new Error(`Unknown tool: ${toolName}`);
      }

      const signal = options.signal;
      throwIfAborted(signal);

      const reportProgress: ReportProgressFn | undefined =
        options.progressToken !== undefined &&
        typeof options.sendNotification === 'function'
          ? async (progress, total, message) => {
              if (signal?.aborted) {
                return;
              }
              try {
                await options.sendNotification?.({
                  method: 'notifications/progress',
                  params: {
                    progressToken: options.progressToken,
                    progress,
                    ...(total !== undefined ? { total } : {}),
                    ...(message !== undefined
                      ? { message: redactSecrets(message) }
                      : {}),
                  },
                });
              } catch {
                // Best-effort progress notification must never fail the tool call.
              }
            }
          : undefined;

      const workspaceHint =
        session.config.defaultProject ||
        session.config.transport === 'http' ||
        !server.getClientCapabilities()?.roots
          ? undefined
          : await resolveWorkspaceHint();
      const executionCtx = withToolExecutionContext(session, {
        signal,
        reportProgress,
        ...(workspaceHint?.project
          ? { inferredProject: workspaceHint.project }
          : {}),
      });

      const debugLogKey = options.requestSessionId ?? sessionId;
      if (
        shouldEmitMcpLog(
          'debug',
          sessionLogLevels.get(debugLogKey) ?? DEFAULT_MCP_LOG_LEVEL,
        )
      ) {
        void emitMcpLog(
          'debug',
          'tools',
          { tool: toolName },
          options.requestSessionId,
        );
      }

      const rawResult = await tool.execute(executionCtx, rawArgs);

      let result: McpCallToolResult = rawResult;
      if (!rawResult.isError) {
        const firstBlock = rawResult.content[0];
        const resultText =
          firstBlock && firstBlock.type === 'text' ? firstBlock.text : '';
        try {
          const organization =
            session.baseUrls.organization ?? session.baseUrls.collection;
          const defaultProject =
            session.config.defaultProject ?? workspaceHint?.project;
          const resourceLinks = deriveToolResourceLinks({
            toolName,
            rawArgs,
            resultText,
            ...(rawResult.structuredContent !== undefined
              ? { structuredContent: rawResult.structuredContent }
              : {}),
            ...(organization !== undefined ? { organization } : {}),
            ...(defaultProject !== undefined ? { defaultProject } : {}),
            eventsEnabled,
          });
          if (resourceLinks.length > 0) {
            result = {
              ...rawResult,
              content: [...rawResult.content, ...resourceLinks],
            };
          }
        } catch {
          // Optional resource_link enrichment must never fail an already-succeeded tool call.
        }
      }

      if (session.config.spotlighting !== false) {
        return wrapToolResultWithSpotlighting(
          result,
          formatToolSourceLabel(toolName),
        );
      }
      return result;
    } catch (error) {
      const safeErrorMessage = redactSecrets(
        error instanceof Error ? error.message : String(error),
      );
      void emitMcpLog(
        'error',
        'tools',
        { tool: toolName, error: safeErrorMessage },
        options.requestSessionId,
      );
      const errorResult = handleResponseError(error);
      if (session.config.spotlighting !== false) {
        return wrapToolResultWithSpotlighting(
          errorResult,
          formatToolSourceLabel(toolName),
        );
      }
      return errorResult;
    }
  };

  if (supportsTasks) {
    server.setRequestHandler(GetTaskRequestSchema, (request) => {
      const nowMs = Date.now();
      pruneSessionTasks(nowMs);
      const outcome = getTask(taskStoreState, request.params.taskId, nowMs);
      if (!outcome.ok) {
        toTaskProtocolError(outcome.error);
      }
      taskStoreState = outcome.value.state;
      return toMcpTaskWire(outcome.value.record);
    });

    server.setRequestHandler(
      GetTaskPayloadRequestSchema,
      async (request, extra) => {
        const taskId = request.params.taskId;
        const nowMs = Date.now();
        pruneSessionTasks(nowMs);
        let outcome = getTask(taskStoreState, taskId, nowMs);
        if (!outcome.ok) {
          toTaskProtocolError(outcome.error);
        }
        taskStoreState = outcome.value.state;

        if (!isTerminalTaskStatus(outcome.value.record.status)) {
          const terminalWaiter = taskTerminalWaiters.get(taskId);
          if (terminalWaiter) {
            const signal = extra?.signal;
            if (signal?.aborted) {
              throw new McpError(
                ErrorCode.InvalidRequest,
                `Request to await task '${taskId}' result was aborted`,
              );
            }
            if (signal) {
              let onAbort: (() => void) | undefined;
              try {
                await Promise.race([
                  terminalWaiter.promise,
                  new Promise<never>((_resolve, reject) => {
                    onAbort = () => {
                      reject(
                        new McpError(
                          ErrorCode.InvalidRequest,
                          `Request to await task '${taskId}' result was aborted`,
                        ),
                      );
                    };
                    signal.addEventListener('abort', onAbort, { once: true });
                  }),
                ]);
              } finally {
                if (onAbort) {
                  signal.removeEventListener('abort', onAbort);
                }
              }
            } else {
              await terminalWaiter.promise;
            }
          }
          const afterMs = Date.now();
          pruneSessionTasks(afterMs);
          outcome = getTask(taskStoreState, taskId, afterMs);
          if (!outcome.ok) {
            toTaskProtocolError(outcome.error);
          }
          taskStoreState = outcome.value.state;
        }

        const record = outcome.value.record;
        if (record.status === 'cancelled' || !record.result) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Task '${taskId}' did not produce a result (status: ${record.status})`,
          );
        }

        return {
          ...record.result,
          _meta: {
            'io.modelcontextprotocol/related-task': { taskId },
          },
        };
      },
    );

    server.setRequestHandler(ListTasksRequestSchema, (request) => {
      const nowMs = Date.now();
      pruneSessionTasks(nowMs);
      const outcome = listTasksPage(taskStoreState, {
        nowMs,
        cursor: request.params?.cursor,
      });
      if (!outcome.ok) {
        toTaskProtocolError(outcome.error);
      }
      taskStoreState = outcome.value.state;
      return {
        tasks: [...outcome.value.tasks],
        ...(outcome.value.nextCursor !== undefined
          ? { nextCursor: outcome.value.nextCursor }
          : {}),
      };
    });

    server.setRequestHandler(CancelTaskRequestSchema, (request) => {
      const taskId = request.params.taskId;
      const nowMs = Date.now();
      pruneSessionTasks(nowMs);
      const outcome = cancelTask(taskStoreState, { taskId, nowMs });
      if (!outcome.ok) {
        toTaskProtocolError(outcome.error);
      }
      taskStoreState = outcome.value.state;
      const controller = taskControllers.get(taskId);
      if (controller) {
        controller.abort();
        taskControllers.delete(taskId);
      }
      settleTaskTerminalWaiter(taskId);
      return toMcpTaskWire(outcome.value.record);
    });
  }

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const requestSessionId = extra?.sessionId;
    const rawProgressToken = request.params._meta?.progressToken;
    const progressToken =
      typeof rawProgressToken === 'string' ||
      typeof rawProgressToken === 'number'
        ? rawProgressToken
        : undefined;
    const sendNotification =
      typeof extra?.sendNotification === 'function'
        ? (notification: {
            method: 'notifications/progress';
            params: Record<string, unknown>;
          }) => extra.sendNotification(notification)
        : undefined;

    if (request.params.task !== undefined) {
      if (!supportsTasks) {
        throw new McpError(
          ErrorCode.InvalidParams,
          STATELESS_TASKS_UNSUPPORTED_MESSAGE,
        );
      }
      const nowMs = Date.now();
      pruneSessionTasks(nowMs);
      const taskId = randomUUID();
      const created = createTask(taskStoreState, {
        taskId,
        toolName: request.params.name,
        nowMs,
        requestedTtl: request.params.task.ttl,
      });
      if (!created.ok) {
        toTaskProtocolError(created.error);
      }
      taskStoreState = created.value.state;

      const controller = new AbortController();
      taskControllers.set(taskId, controller);
      taskTerminalWaiters.set(taskId, createTaskTerminalWaiter());

      void (async () => {
        try {
          const result = await executeToolPipeline(
            request.params.name,
            request.params.arguments,
            {
              signal: controller.signal,
              progressToken,
              sendNotification,
              requestSessionId,
            },
          );
          if (!controller.signal.aborted) {
            const doneMs = Date.now();
            pruneSessionTasks(doneMs);
            if (!controller.signal.aborted) {
              const completed = completeTask(taskStoreState, {
                taskId,
                status: result.isError ? 'failed' : 'completed',
                result,
                nowMs: doneMs,
              });
              if (completed.ok) {
                taskStoreState = completed.value.state;
              }
            }
          }
        } finally {
          taskControllers.delete(taskId);
          settleTaskTerminalWaiter(taskId);
        }
      })();

      return {
        task: toMcpTaskWire(created.value.record),
      };
    }

    return await executeToolPipeline(
      request.params.name,
      request.params.arguments,
      {
        signal: extra?.signal,
        progressToken,
        sendNotification,
        requestSessionId,
      },
    );
  });

  return server;
}
