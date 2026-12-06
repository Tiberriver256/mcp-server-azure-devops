import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { ServerOptions } from '@modelcontextprotocol/sdk/server/index.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  ALL_KNOWN_TOOL_NAMES,
  KNOWN_TOOLS_BY_TOOLSET,
} from './features/toolset-loader.ts';
import type { ToolsetName } from './shared/config/index.ts';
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
import { loadLazy } from './shared/lazy-load.ts';
import {
  formatToolSourceLabel,
  wrapToolResultWithSpotlighting,
} from './shared/security/spotlighting.ts';
import { createAzureDevOpsSession } from './shared/session/azure-devops-session.ts';
import type { CreateSessionOptions } from './shared/session/azure-devops-session.ts';
import type {
  FeatureModule,
  RegisteredTool,
} from './shared/registry/tool-registry.ts';
import {
  ADO_RESOURCE_TEMPLATES,
  getMimeType,
  isAdoEventResourceUri,
  parseAdoResourceUri,
} from './shared/resources/ado-resource-uri.ts';
import { ADO_EVENT_RESOURCE_TEMPLATES } from './shared/events/event-uri.ts';
import { EventEngine } from './shared/events/event-engine.ts';
import { isEventsProtocolError } from './shared/events/errors.ts';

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

const EVENTS_DISABLED_MESSAGE =
  "Events functionality is disabled because the 'events' toolset is not enabled";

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
  const ownsEventEngine = !sessionDeps?.eventEngine;
  const eventEngine =
    sessionDeps?.eventEngine ??
    new EventEngine({
      bufferSize: config.eventBufferSize,
      pollIntervalMs: config.eventPollIntervalMs,
    });
  const sessionId = sessionDeps?.sessionId ?? `session-${randomUUID()}`;

  const session = createAzureDevOpsSession(config, {
    ...sessionDeps,
    eventEngine,
    sessionId,
  });

  const registry: Partial<Record<ToolsetName, readonly RegisteredTool[]>> = {};
  for (const mod of featureModules) {
    registry[mod.toolset] = mod.tools;
  }

  const toolCatalog = resolveEnabledTools(
    registry,
    {
      toolsets: session.config.toolsets,
      enabledTools: session.config.enabledTools,
      disabledTools: session.config.disabledTools,
      readOnly: session.config.readOnly,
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

  const assertEventsEnabled = (): void => {
    if (!eventsEnabled) {
      throw new McpError(ErrorCode.InvalidRequest, EVENTS_DISABLED_MESSAGE);
    }
  };

  let cachedMcpTools: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: ToolAnnotations;
  }> | null = null;

  const getMcpTools = () => {
    if (!cachedMcpTools) {
      cachedMcpTools = toolCatalog.tools.map((tool) => {
        const def = tool.toDefinition();
        return {
          name: def.name,
          description: def.description,
          inputSchema: def.inputSchema,
          annotations: def.annotations,
        };
      });
    }
    return cachedMcpTools;
  };

  const server = new Server(
    {
      name: 'azure-devops-mcp',
      version: VERSION,
    },
    {
      jsonSchemaValidator: SHARED_JSON_SCHEMA_VALIDATOR,
      capabilities: eventsEnabled
        ? {
            tools: {},
            resources: {
              subscribe: true,
              listChanged: false,
            },
            extensions: {
              'io.modelcontextprotocol/events': {
                listChanged: false,
              },
            },
          }
        : {
            tools: {},
            resources: {
              listChanged: false,
            },
          },
    },
  );

  server.onclose = () => {
    eventEngine.cleanupSession(sessionId);
    if (ownsEventEngine) {
      eventEngine.close();
    }
  };

  server.setRequestHandler(ListToolsRequestSchema, () => {
    return { tools: getMcpTools() };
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
      assertEventsEnabled();
      const uri = request.params.uri;
      await eventEngine.subscribeResource(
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

  server.setRequestHandler(UnsubscribeRequestSchema, (request) => {
    try {
      assertEventsEnabled();
      eventEngine.unsubscribeResource(sessionId, request.params.uri);
      return {};
    } catch (error) {
      toMcpProtocolError(error);
    }
  });

  server.setRequestHandler(EventsListRequestSchema, () => {
    try {
      assertEventsEnabled();
      const res = eventEngine.listEvents();
      return {
        resultType: res.resultType,
        events: [...res.events],
      };
    } catch (error) {
      toMcpProtocolError(error);
    }
  });

  server.setRequestHandler(EventsPollRequestSchema, (request) => {
    try {
      assertEventsEnabled();
      const res = eventEngine.pollEvents(request.params ?? {});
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
        assertEventsEnabled();
        await eventEngine.openStream(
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

  server.setRequestHandler(EventsSubscribeRequestSchema, () => {
    assertEventsEnabled();
    toMcpProtocolError(eventEngine.createUnsupportedError('events/subscribe'));
  });

  server.setRequestHandler(EventsUnsubscribeRequestSchema, () => {
    assertEventsEnabled();
    toMcpProtocolError(
      eventEngine.createUnsupportedError('events/unsubscribe'),
    );
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    try {
      if (isAdoEventResourceUri(request.params.uri)) {
        assertEventsEnabled();
        const feed = eventEngine.readEventResource(request.params.uri);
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
          const sourceBranch = pr.sourceRefName?.replace(/^refs\/heads\//, '');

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
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const toolName = request.params.name;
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

      const result = await tool.execute(session, request.params.arguments);
      if (session.config.spotlighting !== false) {
        return wrapToolResultWithSpotlighting(
          result,
          formatToolSourceLabel(toolName),
        );
      }
      return result;
    } catch (error) {
      const errorResult = handleResponseError(error);
      if (session.config.spotlighting !== false) {
        return wrapToolResultWithSpotlighting(
          errorResult,
          formatToolSourceLabel(request.params.name),
        );
      }
      return errorResult;
    }
  });

  return server;
}
