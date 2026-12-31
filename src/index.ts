#!/usr/bin/env node
/**
 * Entry point for the Azure DevOps MCP Server
 */

import { realpathSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { getCallSites } from 'util';
import type { AzureDevOpsConfig } from './shared/types/index.ts';
import {
  AuthenticationMethod,
  normalizeAuthMethod,
} from './shared/auth/auth-method.ts';
import { formatOrgUrlForLog } from './shared/azure-devops-url.ts';
import {
  VERSION,
  loadEnvFile,
  parseBooleanOption,
  parseCliRuntimeArgs,
  parseCsvList,
  resolveServerRuntimeOptions,
} from './shared/config/index.ts';
import type { ResolvedServerRuntimeOptions } from './shared/config/index.ts';
import { redactSecrets } from './shared/errors/azure-devops-errors.ts';
import { loadLazy } from './shared/lazy-load.ts';
import {
  logDebug,
  logError,
  logInfo,
  logWarn,
  resolveLogLevel,
} from './shared/logging.ts';
import {
  ENTRA_OBO_DISABLED_TOOLS,
  buildEffectiveHttpSessionConfig,
  buildStartupProbeConfig,
  shouldRequirePerRequestPat,
} from './transport/http-session-config.ts';
import {
  loadFastManifestSources,
  startFastStdioServer,
} from './transport/stdio-fast-path.ts';

export {
  ENTRA_OBO_DISABLED_TOOLS,
  buildEffectiveHttpSessionConfig,
  buildStartupProbeConfig,
  normalizeAuthMethod,
  shouldRequirePerRequestPat,
};

function describeDefaultProject(envValue: string | undefined): string {
  if (envValue === undefined) {
    return 'omitted';
  }
  if (envValue === '') {
    return 'empty string';
  }
  return `set (${envValue})`;
}

export function getRuntimeConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): {
  config: AzureDevOpsConfig;
  runtime: ResolvedServerRuntimeOptions;
} {
  const organizationUrl = env.AZURE_DEVOPS_ORG_URL || '';
  const orgDisplay = formatOrgUrlForLog(organizationUrl);
  const authMethod = normalizeAuthMethod(env.AZURE_DEVOPS_AUTH_METHOD);
  const apiVersionEnv = env.AZURE_DEVOPS_API_VERSION;
  const patPresent = Boolean(env.AZURE_DEVOPS_PAT);

  const cli = parseCliRuntimeArgs(argv);
  const runtime = resolveServerRuntimeOptions(cli, env);
  const toolsets = cli.toolsets ?? parseCsvList(env.AZURE_DEVOPS_TOOLSETS);
  const enabledTools =
    cli.enabledTools ?? parseCsvList(env.AZURE_DEVOPS_ENABLED_TOOLS);
  const disabledTools =
    cli.disabledTools ?? parseCsvList(env.AZURE_DEVOPS_DISABLED_TOOLS);
  const readOnly =
    cli.readOnly ??
    parseBooleanOption(env.AZURE_DEVOPS_READ_ONLY, 'AZURE_DEVOPS_READ_ONLY');
  const spotlightingEnv = parseBooleanOption(
    env.AZURE_DEVOPS_SPOTLIGHTING,
    'AZURE_DEVOPS_SPOTLIGHTING',
  );
  const spotlighting = cli.spotlighting ?? spotlightingEnv ?? true;
  const dynamicWorkItemSchemasEnv = parseBooleanOption(
    env.AZURE_DEVOPS_DYNAMIC_WORK_ITEM_SCHEMAS,
    'AZURE_DEVOPS_DYNAMIC_WORK_ITEM_SCHEMAS',
  );
  const dynamicWorkItemSchemas = dynamicWorkItemSchemasEnv ?? true;

  logInfo(`Azure DevOps MCP Server starting (org=${orgDisplay})`, env);

  logDebug(
    `DEBUG - Config:
  org: ${orgDisplay}
  authMethod: ${authMethod}
  pat: ${patPresent ? 'set' : 'not set'}
  defaultProject: ${describeDefaultProject(env.AZURE_DEVOPS_DEFAULT_PROJECT)}
  apiVersion: ${apiVersionEnv || '7.1 (default)'}
  transport: ${runtime.transport}
  toolsets: ${toolsets ? toolsets.join(',') : 'all'}
  enabledTools: ${enabledTools ? enabledTools.join(',') : 'all'}
  disabledTools: ${disabledTools ? disabledTools.join(',') : 'none'}
  readOnly: ${readOnly === true ? 'true' : 'false'}
  spotlighting: ${spotlighting ? 'true' : 'false'}
  dynamicWorkItemSchemas: ${dynamicWorkItemSchemas ? 'true' : 'false'}
  eventPollIntervalMs: ${runtime.eventPollIntervalMs}
  eventBufferSize: ${runtime.eventBufferSize}`,
    resolveLogLevel(env) === 'debug',
  );

  return {
    config: {
      organizationUrl,
      authMethod,
      personalAccessToken: env.AZURE_DEVOPS_PAT,
      defaultProject: env.AZURE_DEVOPS_DEFAULT_PROJECT,
      apiVersion: apiVersionEnv,
      toolsets,
      enabledTools,
      disabledTools,
      readOnly,
      spotlighting,
      dynamicWorkItemSchemas,
      eventPollIntervalMs: runtime.eventPollIntervalMs,
      eventBufferSize: runtime.eventBufferSize,
      transport: runtime.transport,
    },
    runtime,
  };
}

export function getConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): AzureDevOpsConfig {
  return getRuntimeConfig(argv, env).config;
}

function formatRootHelp(): string {
  return [
    `Azure DevOps MCP Server (v${VERSION})`,
    '',
    'Usage:',
    '  npx -y @tiberriver256/mcp-server-azure-devops init [options]    Interactive setup wizard',
    '  npx -y @tiberriver256/mcp-server-azure-devops doctor [options]  Verify configuration and connectivity',
    '  npx -y @tiberriver256/mcp-server-azure-devops [server flags]    Start MCP server (stdio or HTTP)',
    '',
    'Common server flags:',
    '  --config <path>          Load environment variables from a custom ado-mcp.env file',
    '  --toolsets <csv>         Scope toolsets or presets (pr-review, ci-debug, boards, core)',
    '  --read-only              Expose read-only tools only (fail-closed)',
    '  --transport <stdio|http> Select transport mode (default: stdio)',
    '  -h, --help               Show this help message',
    '  -v, --version            Show server version',
    '',
    'Run `init --help` or `doctor --help` for subcommand options.',
    '',
  ].join('\n');
}

async function main() {
  try {
    const rawArgv = process.argv.slice(2);
    const subcommand = rawArgv[0];
    if (subcommand === '--help' || subcommand === '-h') {
      process.stdout.write(formatRootHelp());
      process.exit(0);
      return;
    }
    if (subcommand === '--version' || subcommand === '-v') {
      process.stdout.write(`${VERSION}\n`);
      process.exit(0);
      return;
    }
    if (subcommand === 'init' || subcommand === 'doctor') {
      const { PromptCancelledError, PromptEofError, runDoctorCli, runInitCli } =
        await loadLazy('./cli/index.js', () => import('./cli/index.ts'));
      try {
        const exitCode =
          subcommand === 'init'
            ? await runInitCli(rawArgv.slice(1))
            : await runDoctorCli(rawArgv.slice(1));
        process.exit(exitCode);
      } catch (err) {
        if (err instanceof PromptCancelledError) {
          process.stderr.write('\nSetup cancelled.\n');
          process.exit(130);
        }
        if (err instanceof PromptEofError) {
          process.stderr.write(`Error: ${err.message}\n`);
          process.exit(1);
        }
        const safeMsg = redactSecrets(
          err instanceof Error ? err.message : String(err),
        );
        process.stderr.write(`Error: ${safeMsg}\n`);
        process.exit(1);
      }
      return;
    }

    // Load explicit --config / AZURE_DEVOPS_ENV_FILE (required) or default .env (optional)
    // before resolving runtime config so CLI > process.env > env-file > defaults.
    const preParsedCli = parseCliRuntimeArgs(rawArgv);
    const explicitEnvFile =
      preParsedCli.envFile ??
      (process.env.AZURE_DEVOPS_ENV_FILE?.trim() || undefined);
    if (explicitEnvFile) {
      loadEnvFile(explicitEnvFile, { required: true });
    } else {
      loadEnvFile();
    }
    const { config, runtime } = getRuntimeConfig(rawArgv, process.env);
    const entraObo = config.authMethod === AuthenticationMethod.EntraObo;
    if (entraObo && runtime.transport !== 'http') {
      throw new Error(
        'AZURE_DEVOPS_AUTH_METHOD=entra-obo needs the HTTP transport (--transport http --http-mode stateless)',
      );
    }

    const loadFullStdioServer = async () => {
      const {
        hasEnabledEventTools,
        loadFeatureModules,
        resolveNeededToolsets,
      } = await loadLazy(
        './features/toolset-loader.js',
        () => import('./features/toolset-loader.ts'),
      );
      const neededToolsets = resolveNeededToolsets({
        toolsets: config.toolsets,
        enabledTools: config.enabledTools,
      });
      const shouldInitEventEngine =
        !entraObo &&
        hasEnabledEventTools({
          toolsets: config.toolsets,
          enabledTools: config.enabledTools,
          disabledTools: config.disabledTools,
        });
      const [
        featureModules,
        { createAzureDevOpsServerFromModules },
        eventEngineModule,
      ] = await Promise.all([
        loadFeatureModules(neededToolsets),
        loadLazy('./server-core.js', () => import('./server-core.ts')),
        shouldInitEventEngine
          ? loadLazy(
              './shared/events/event-engine.js',
              () => import('./shared/events/event-engine.ts'),
            )
          : Promise.resolve(null),
      ]);
      const eventEngine = eventEngineModule
        ? new eventEngineModule.EventEngine({
            bufferSize: runtime.eventBufferSize,
            pollIntervalMs: runtime.eventPollIntervalMs,
          })
        : undefined;
      const server = createAzureDevOpsServerFromModules(
        config,
        featureModules,
        {
          eventEngine,
          sessionId: 'stdio-session',
        },
      );
      return {
        server,
        closeExtras: eventEngine ? () => eventEngine.close() : undefined,
      };
    };

    if (runtime.transport === 'stdio') {
      const sources = loadFastManifestSources();
      if (sources) {
        if (runtime.webhookSecret) {
          const eventToolNames =
            sources.index.toolsets.events?.map((t) => t.name) ?? [];
          const hasEvents =
            eventToolNames.length > 0 &&
            (!config.toolsets ||
              config.toolsets.includes('events') ||
              config.toolsets.includes('all'));
          if (!hasEvents) {
            logWarn(
              'AZURE_DEVOPS_WEBHOOK_SECRET is configured, but the events toolset is disabled; webhook ingestion is disabled.',
            );
          }
        }
        const fastServer = startFastStdioServer({
          config,
          sources,
          createFullServer: loadFullStdioServer,
        });

        const shutdownFastStdio = async () => {
          await fastServer.close();
          process.exit(0);
        };
        process.once('SIGTERM', () => {
          void shutdownFastStdio();
        });
        process.once('SIGINT', () => {
          void shutdownFastStdio();
        });
        return;
      }
    }

    const { hasEnabledEventTools, loadFeatureModules, resolveNeededToolsets } =
      await loadLazy(
        './features/toolset-loader.js',
        () => import('./features/toolset-loader.ts'),
      );
    const neededToolsets = resolveNeededToolsets({
      toolsets: config.toolsets,
      enabledTools: config.enabledTools,
    });
    const shouldInitEventEngine =
      !entraObo &&
      hasEnabledEventTools({
        toolsets: config.toolsets,
        enabledTools: config.enabledTools,
        disabledTools: config.disabledTools,
      });

    if (runtime.webhookSecret && !shouldInitEventEngine) {
      logWarn(
        entraObo
          ? 'AZURE_DEVOPS_WEBHOOK_SECRET is configured, but webhook ingestion is disabled in entra-obo mode.'
          : 'AZURE_DEVOPS_WEBHOOK_SECRET is configured, but the events toolset is disabled; webhook ingestion is disabled.',
      );
    }

    const [
      featureModules,
      { createAzureDevOpsServerFromModules },
      eventEngineModule,
    ] = await Promise.all([
      loadFeatureModules(neededToolsets),
      loadLazy('./server-core.js', () => import('./server-core.ts')),
      shouldInitEventEngine
        ? loadLazy(
            './shared/events/event-engine.js',
            () => import('./shared/events/event-engine.ts'),
          )
        : Promise.resolve(null),
    ]);

    const createServer = (
      serverConfig: AzureDevOpsConfig,
      sessionDeps?: Parameters<typeof createAzureDevOpsServerFromModules>[2],
    ) =>
      createAzureDevOpsServerFromModules(
        serverConfig,
        featureModules,
        sessionDeps,
      );

    const eventEngine = eventEngineModule
      ? new eventEngineModule.EventEngine({
          bufferSize: runtime.eventBufferSize,
          pollIntervalMs: runtime.eventPollIntervalMs,
        })
      : undefined;

    if (runtime.transport === 'http') {
      // Fail fast on invalid Azure DevOps config before binding HTTP port
      const probeConfig = buildStartupProbeConfig(
        config,
        runtime.allowPerRequestPat,
      );
      const probeServer = createServer(probeConfig, {
        eventEngine,
        sessionId: 'startup-validation-probe',
      });
      await probeServer.close();

      const requirePerRequestPat = shouldRequirePerRequestPat(
        config,
        runtime.allowPerRequestPat,
      );

      const [
        { startStreamableHttpServer },
        { createHttpServerFactory, createHttpWebhookHandler },
        entraOboModule,
      ] = await Promise.all([
        loadLazy('./transport/http.js', () => import('./transport/http.ts')),
        loadLazy(
          './transport/http-server-factory.js',
          () => import('./transport/http-server-factory.ts'),
        ),
        entraObo
          ? loadLazy(
              './shared/auth/entra-obo.js',
              () => import('./shared/auth/entra-obo.ts'),
            )
          : Promise.resolve(null),
      ]);

      const entraOboOptions =
        entraObo && entraOboModule
          ? entraOboModule.resolveEntraOboOptions()
          : undefined;

      const started = await startStreamableHttpServer({
        host: runtime.host,
        port: runtime.port,
        path: runtime.httpPath,
        mode: runtime.httpMode,
        enableJsonResponse: runtime.enableJsonResponse,
        allowedHosts: runtime.allowedHosts
          ? [...runtime.allowedHosts]
          : undefined,
        allowedOrigins: runtime.allowedOrigins
          ? [...runtime.allowedOrigins]
          : undefined,
        trustedProxies: runtime.trustedProxies
          ? [...runtime.trustedProxies]
          : undefined,
        authToken: runtime.httpAuthToken,
        allowPerRequestPat: runtime.allowPerRequestPat,
        requirePerRequestPat,
        allowUnauthenticated: runtime.allowUnauthenticated,
        webhookSecret: runtime.webhookSecret,
        version: VERSION,
        createServer: createHttpServerFactory(
          config,
          runtime,
          eventEngine,
          createServer,
        ),
        ...(entraObo && entraOboModule && entraOboOptions
          ? {
              authenticateRequest:
                entraOboModule.createEntraRequestAuthenticator(
                  entraOboOptions,
                  config.organizationUrl,
                ),
              oauthProtectedResource:
                entraOboModule.buildEntraOboProtectedResourceConfig(
                  entraOboOptions,
                ),
            }
          : {}),
        onWebhookRequest:
          !entraObo && runtime.webhookSecret && eventEngine
            ? createHttpWebhookHandler(eventEngine, runtime.webhookSecret)
            : undefined,
      });

      let shuttingDown = false;
      const shutdown = async (signal: string) => {
        if (shuttingDown) {
          return;
        }
        shuttingDown = true;
        logInfo(`Received ${signal}; draining HTTP MCP server...`);
        try {
          await started.close();
          eventEngine?.close();
          process.exit(0);
        } catch (err) {
          const safeMsg = redactSecrets(
            err instanceof Error ? err.message : String(err),
          );
          logError(`Error during graceful shutdown: ${safeMsg}`);
          process.exit(1);
        }
      };

      process.once('SIGTERM', () => {
        void shutdown('SIGTERM');
      });
      process.once('SIGINT', () => {
        void shutdown('SIGINT');
      });
      return;
    }

    const { StdioServerTransport } = await loadLazy(
      '@modelcontextprotocol/sdk/server/stdio.js',
      () => import('@modelcontextprotocol/sdk/server/stdio.js'),
    );
    const server = createServer(config, {
      eventEngine,
      sessionId: 'stdio-session',
    });
    const transport = new StdioServerTransport();
    await server.connect(transport);
    logInfo('Azure DevOps MCP Server running on stdio');

    const shutdownStdio = async () => {
      eventEngine?.close();
      await server.close();
      process.exit(0);
    };
    process.once('SIGTERM', () => {
      void shutdownStdio();
    });
    process.once('SIGINT', () => {
      void shutdownStdio();
    });
  } catch (error) {
    const safeMessage = redactSecrets(
      error instanceof Error ? error.message : String(error),
    );
    logError(`Fatal error in main(): ${safeMessage}`);
    process.exit(1);
  }
}

function isMainEntrypoint(): boolean {
  const globalRequire: unknown = Object.getOwnPropertyDescriptor(
    globalThis,
    'require',
  )?.value;
  const globalModule: unknown = Object.getOwnPropertyDescriptor(
    globalThis,
    'module',
  )?.value;

  if (
    typeof globalRequire === 'function' &&
    'main' in globalRequire &&
    globalModule !== undefined
  ) {
    return (globalRequire as { main?: unknown }).main === globalModule;
  }

  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }

  const currentScriptName = getCallSites(2)[0]?.scriptName;
  if (!currentScriptName) {
    return false;
  }

  const currentFile = currentScriptName.startsWith('file://')
    ? fileURLToPath(currentScriptName)
    : currentScriptName;

  try {
    return realpathSync(resolve(entryArg)) === realpathSync(currentFile);
  } catch {
    return resolve(entryArg) === resolve(currentFile);
  }
}

if (isMainEntrypoint()) {
  main().catch((error: unknown) => {
    const safeMessage = redactSecrets(
      error instanceof Error ? error.message : String(error),
    );
    logError(`Fatal error in main(): ${safeMessage}`);
    process.exit(1);
  });
}
