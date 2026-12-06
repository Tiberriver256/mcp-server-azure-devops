import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { WebApi } from 'azure-devops-node-api';
import type { ToolsetName } from './shared/config/index.ts';
import type {
  AzureDevOpsConfig,
  ToolDefinition,
} from './shared/types/index.ts';
import { createAzureDevOpsSession } from './shared/session/azure-devops-session.ts';
import type { CreateSessionOptions } from './shared/session/azure-devops-session.ts';
import type {
  FeatureModule,
  RegisteredTool,
} from './shared/registry/tool-registry.ts';
import { createAzureDevOpsServerFromModules } from './server-core.ts';

import { usersFeature } from './features/users/index.ts';
import { organizationsFeature } from './features/organizations/index.ts';
import { projectsFeature } from './features/projects/index.ts';
import { repositoriesFeature } from './features/repositories/index.ts';
import { workItemsFeature } from './features/work-items/index.ts';
import { searchFeature } from './features/search/index.ts';
import { pullRequestsFeature } from './features/pull-requests/index.ts';
import { pipelinesFeature } from './features/pipelines/index.ts';
import { wikisFeature } from './features/wikis/index.ts';
import { testPlansFeature } from './features/test-plans/index.ts';
import { workFeature } from './features/work/index.ts';
import { analyticsFeature } from './features/analytics/index.ts';
import { eventsFeature } from './features/events/index.ts';

export type AzureDevOpsServer = Server;

const FEATURE_MODULES: readonly FeatureModule[] = [
  usersFeature,
  organizationsFeature,
  projectsFeature,
  repositoriesFeature,
  workItemsFeature,
  searchFeature,
  pullRequestsFeature,
  pipelinesFeature,
  wikisFeature,
  testPlansFeature,
  workFeature,
  analyticsFeature,
  eventsFeature,
];

/**
 * Returns registered executable tools grouped by toolset name (without
 * eagerly converting Zod schemas to JSON Schema).
 */
export function getRegisteredToolRegistry(): Record<
  ToolsetName,
  readonly RegisteredTool[]
> {
  return {
    users: usersFeature.tools,
    organizations: organizationsFeature.tools,
    projects: projectsFeature.tools,
    repositories: repositoriesFeature.tools,
    'work-items': workItemsFeature.tools,
    search: searchFeature.tools,
    'pull-requests': pullRequestsFeature.tools,
    pipelines: pipelinesFeature.tools,
    wikis: wikisFeature.tools,
    'test-plans': testPlansFeature.tools,
    work: workFeature.tools,
    analytics: analyticsFeature.tools,
    events: eventsFeature.tools,
  };
}

/**
 * Returns the full tool definition registry grouped by toolset name.
 */
export function getToolRegistry(): Record<ToolsetName, ToolDefinition[]> {
  const registered = getRegisteredToolRegistry();
  return {
    users: registered.users.map((t) => t.toDefinition()),
    organizations: registered.organizations.map((t) => t.toDefinition()),
    projects: registered.projects.map((t) => t.toDefinition()),
    repositories: registered.repositories.map((t) => t.toDefinition()),
    'work-items': registered['work-items'].map((t) => t.toDefinition()),
    search: registered.search.map((t) => t.toDefinition()),
    'pull-requests': registered['pull-requests'].map((t) => t.toDefinition()),
    pipelines: registered.pipelines.map((t) => t.toDefinition()),
    wikis: registered.wikis.map((t) => t.toDefinition()),
    'test-plans': registered['test-plans'].map((t) => t.toDefinition()),
    work: registered.work.map((t) => t.toDefinition()),
    analytics: registered.analytics.map((t) => t.toDefinition()),
    events: registered.events.map((t) => t.toDefinition()),
  };
}

export function getFeatureModules(): readonly FeatureModule[] {
  return FEATURE_MODULES;
}

/**
 * Create an Azure DevOps MCP Server with all 13 feature modules loaded.
 */
export function createAzureDevOpsServer(
  config: AzureDevOpsConfig,
  sessionDeps?: CreateSessionOptions,
): Server {
  return createAzureDevOpsServerFromModules(
    config,
    FEATURE_MODULES,
    sessionDeps,
  );
}

/**
 * Create a one-off authenticated WebApi connection for standalone callers.
 */
export async function getConnection(
  config: AzureDevOpsConfig,
): Promise<WebApi> {
  const session = createAzureDevOpsSession(config);
  return await session.getWebApi();
}
