import {
  TOOLSET_NAMES,
  resolveSelectedToolsets,
} from '../shared/config/tool-filter.ts';
import type {
  ToolFilterOptions,
  ToolsetName,
} from '../shared/config/tool-filter.ts';
import type { FeatureModule } from '../shared/registry/tool-registry.ts';
import { loadLazy } from '../shared/lazy-load.ts';

/**
 * Static tool name index per toolset used for lazy feature loading and
 * preserving disabled-vs-unknown error fidelity without eagerly importing
 * unselected feature modules. Verified 1-for-1 against `getRegisteredToolRegistry()`
 * in `src/server.spec.unit.ts`.
 */
export const KNOWN_TOOLS_BY_TOOLSET: Readonly<
  Record<ToolsetName, readonly string[]>
> = {
  users: ['get_me'],
  organizations: ['list_organizations'],
  projects: [
    'list_projects',
    'get_project',
    'get_project_details',
    'list_teams',
  ],
  repositories: [
    'get_repository',
    'get_repository_details',
    'list_repositories',
    'get_file_content',
    'get_all_repositories_tree',
    'get_repository_tree',
    'create_branch',
    'create_commit',
    'list_commits',
    'list_branches',
    'list_my_branches',
  ],
  'work-items': [
    'list_work_items',
    'list_my_work_items',
    'get_work_item',
    'get_work_item_type',
    'create_work_item',
    'update_work_item',
    'manage_work_item_link',
    'get_work_item_comments',
    'add_work_item_comment',
    'get_work_item_revisions',
    'create_work_item_attachment',
    'get_work_item_attachment',
    'delete_work_item_attachment',
    'get_work_items_batch',
    'list_work_items_for_artifact',
    'get_saved_query',
    'update_work_items_batch',
    'update_work_item_comment',
    'link_work_item_to_pr',
  ],
  search: ['search_code', 'search_commits', 'search_wiki', 'search_work_items'],
  'pull-requests': [
    'create_pull_request',
    'get_pull_request',
    'list_pull_requests',
    'list_my_pull_requests',
    'get_pull_request_comments',
    'add_pull_request_comment',
    'update_pull_request',
    'get_pull_request_changes',
    'get_pull_request_checks',
    'update_pull_request_thread_status',
    'merge_pull_request',
    'vote_pull_request',
    'manage_pull_request_reviewers',
    'list_prs_by_commits',
    'update_pull_request_comment',
  ],
  pipelines: [
    'list_pipelines',
    'get_pipeline',
    'list_pipeline_runs',
    'list_my_pipeline_runs',
    'list_my_pending_approvals',
    'get_pipeline_run',
    'download_pipeline_artifact',
    'pipeline_timeline',
    'get_pipeline_log',
    'trigger_pipeline',
    'get_build_test_results',
    'retry_pipeline_stage',
    'get_build_changes',
    'list_pipeline_revisions',
    'create_pipeline',
    'rename_pipeline',
  ],
  wikis: [
    'get_wikis',
    'get_wiki_page',
    'create_wiki',
    'update_wiki_page',
    'list_wiki_pages',
    'create_wiki_page',
  ],
  'test-plans': [
    'list_test_plans',
    'get_test_plan',
    'create_test_plan',
    'list_test_suites',
    'get_test_suite',
    'create_test_suite',
    'list_suite_test_cases',
    'add_test_cases_to_suite',
    'remove_test_cases_from_suite',
    'create_test_case',
    'update_test_case_steps',
  ],
  work: [
    'list_iterations',
    'list_team_iterations',
    'get_team_settings',
    'get_iteration_work_items',
    'list_backlogs',
    'get_backlog_work_items',
    'get_my_capacity',
    'get_team_capacity',
    'get_iteration_capacities',
    'reorder_backlog_work_items',
    'update_team_capacity',
    'create_iteration',
    'assign_iteration',
  ],
  analytics: [
    'get_analytics_schema',
    'query_analytics',
    'get_analytics_metrics',
  ],
  events: ['list_event_types', 'poll_events'],
};

const TOOL_NAME_TO_TOOLSET = new Map<string, ToolsetName>();
for (const toolset of TOOLSET_NAMES) {
  for (const name of KNOWN_TOOLS_BY_TOOLSET[toolset]) {
    TOOL_NAME_TO_TOOLSET.set(name, toolset);
  }
}

export const ALL_KNOWN_TOOL_NAMES: ReadonlySet<string> = new Set(
  TOOL_NAME_TO_TOOLSET.keys(),
);

/**
 * Determine the minimal set of feature modules needed to satisfy the tool filter.
 * Throws the same validation error as `resolveEnabledTools` on unknown toolsets.
 */
export function resolveNeededToolsets(
  options: ToolFilterOptions = {},
): ToolsetName[] {
  const selectedToolsets = resolveSelectedToolsets(options.toolsets);
  if (!options.enabledTools || options.enabledTools.length === 0) {
    return selectedToolsets;
  }

  const neededByAllowlist = new Set<ToolsetName>();
  for (const raw of options.enabledTools) {
    const owner = TOOL_NAME_TO_TOOLSET.get(raw.trim());
    if (owner) {
      neededByAllowlist.add(owner);
    }
  }
  return selectedToolsets.filter((toolset) => neededByAllowlist.has(toolset));
}

/**
 * Determine whether at least one tool in the `events` toolset is enabled for
 * the given tool filter options. Returns `false` if `toolsets` is invalid so
 * callers can defer validation error reporting to `resolveEnabledTools`.
 */
export function hasEnabledEventTools(options: ToolFilterOptions = {}): boolean {
  let selectedToolsets: readonly ToolsetName[];
  try {
    selectedToolsets = resolveSelectedToolsets(options.toolsets);
  } catch {
    return false;
  }
  if (!selectedToolsets.includes('events')) {
    return false;
  }

  const enabledSet =
    options.enabledTools && options.enabledTools.length > 0
      ? new Set(options.enabledTools.map((t) => t.trim()))
      : undefined;
  const disabledSet =
    options.disabledTools && options.disabledTools.length > 0
      ? new Set(options.disabledTools.map((t) => t.trim()))
      : undefined;

  return KNOWN_TOOLS_BY_TOOLSET.events.some((toolName) => {
    if (enabledSet && !enabledSet.has(toolName)) {
      return false;
    }
    if (disabledSet && disabledSet.has(toolName)) {
      return false;
    }
    return true;
  });
}

const FEATURE_LOADERS: Readonly<
  Record<ToolsetName, () => Promise<FeatureModule>>
> = {
  users: async () =>
    (
      await loadLazy(
        './features/users/feature-module.js',
        () => import('./users/feature-module.ts'),
      )
    ).usersFeature,
  organizations: async () =>
    (
      await loadLazy(
        './features/organizations/feature-module.js',
        () => import('./organizations/feature-module.ts'),
      )
    ).organizationsFeature,
  projects: async () =>
    (
      await loadLazy(
        './features/projects/feature-module.js',
        () => import('./projects/feature-module.ts'),
      )
    ).projectsFeature,
  repositories: async () =>
    (
      await loadLazy(
        './features/repositories/feature-module.js',
        () => import('./repositories/feature-module.ts'),
      )
    ).repositoriesFeature,
  'work-items': async () =>
    (
      await loadLazy(
        './features/work-items/feature-module.js',
        () => import('./work-items/feature-module.ts'),
      )
    ).workItemsFeature,
  search: async () =>
    (
      await loadLazy(
        './features/search/feature-module.js',
        () => import('./search/feature-module.ts'),
      )
    ).searchFeature,
  'pull-requests': async () =>
    (
      await loadLazy(
        './features/pull-requests/feature-module.js',
        () => import('./pull-requests/feature-module.ts'),
      )
    ).pullRequestsFeature,
  pipelines: async () =>
    (
      await loadLazy(
        './features/pipelines/feature-module.js',
        () => import('./pipelines/feature-module.ts'),
      )
    ).pipelinesFeature,
  wikis: async () =>
    (
      await loadLazy(
        './features/wikis/feature-module.js',
        () => import('./wikis/feature-module.ts'),
      )
    ).wikisFeature,
  'test-plans': async () =>
    (
      await loadLazy(
        './features/test-plans/feature-module.js',
        () => import('./test-plans/feature-module.ts'),
      )
    ).testPlansFeature,
  work: async () =>
    (
      await loadLazy(
        './features/work/feature-module.js',
        () => import('./work/feature-module.ts'),
      )
    ).workFeature,
  analytics: async () =>
    (
      await loadLazy(
        './features/analytics/feature-module.js',
        () => import('./analytics/feature-module.ts'),
      )
    ).analyticsFeature,
  events: async () =>
    (
      await loadLazy(
        './features/events/feature-module.js',
        () => import('./events/feature-module.ts'),
      )
    ).eventsFeature,
};

/**
 * Dynamically load only the requested feature modules.
 */
export async function loadFeatureModules(
  toolsets: readonly ToolsetName[],
): Promise<FeatureModule[]> {
  return await Promise.all(
    toolsets.map((toolset) => FEATURE_LOADERS[toolset]()),
  );
}
