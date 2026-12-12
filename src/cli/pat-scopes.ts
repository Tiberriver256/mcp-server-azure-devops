import type { ToolsetName } from '../shared/config/tool-filter.ts';

export type PatScopeAreaId =
  | 'code'
  | 'work-items'
  | 'build'
  | 'project-and-team'
  | 'identity'
  | 'user-profile'
  | 'wiki'
  | 'test-management'
  | 'analytics';

export interface PatScopeAreaDefinition {
  readonly id: PatScopeAreaId;
  readonly areaLabel: string;
  readonly readScope: string;
  readonly writeScope?: string;
  /**
   * True when Azure DevOps hides this scope under the "Show all scopes"
   * expander on the PAT creation form.
   */
  readonly hiddenUnderShowAll: boolean;
}

export interface ToolsetPatScopeNeed {
  readonly area: PatScopeAreaId;
  readonly needsWrite: boolean;
  /**
   * True when this scope is only called by write tools (`readOnly: false`) in
   * the toolset, so read-only mode does not require it.
   */
  readonly onlyWhenWritable?: boolean;
}

export interface ResolvedPatScope {
  readonly area: PatScopeAreaId;
  readonly areaLabel: string;
  readonly scope: string;
  readonly access: 'read' | 'write';
  readonly hiddenUnderShowAll: boolean;
  readonly toolsets: readonly ToolsetName[];
}

/**
 * Canonical Azure DevOps PAT scope areas in documentation display order.
 * Verified against all 105 tool handlers and official Microsoft Learn REST API
 * OAuth/PAT scope documentation. Kept in parity with `docs/authentication.md`
 * via `tests/docs/docs-integrity.spec.ts`.
 */
export const PAT_SCOPE_AREAS: readonly PatScopeAreaDefinition[] = [
  {
    id: 'code',
    areaLabel: 'Repositories and Pull Requests',
    readScope: 'Code (Read)',
    writeScope: 'Code (Read & Write)',
    hiddenUnderShowAll: false,
  },
  {
    id: 'work-items',
    areaLabel: 'Work Items and Sprints',
    readScope: 'Work Items (Read)',
    writeScope: 'Work Items (Read & Write)',
    hiddenUnderShowAll: false,
  },
  {
    id: 'build',
    areaLabel: 'Pipelines and Builds',
    readScope: 'Build (Read)',
    writeScope: 'Build (Read & Execute)',
    hiddenUnderShowAll: false,
  },
  {
    id: 'project-and-team',
    areaLabel: 'Projects and Teams',
    readScope: 'Project and Team (Read)',
    hiddenUnderShowAll: false,
  },
  {
    id: 'identity',
    areaLabel: 'Identities (Pull Request Reviewers)',
    readScope: 'Identity (Read)',
    hiddenUnderShowAll: true,
  },
  {
    id: 'user-profile',
    areaLabel: 'User Profile and Organizations (Cloud)',
    readScope: 'User Profile (Read)',
    hiddenUnderShowAll: true,
  },
  {
    id: 'wiki',
    areaLabel: 'Wikis',
    readScope: 'Wiki (Read)',
    writeScope: 'Wiki (Read & Write)',
    hiddenUnderShowAll: true,
  },
  {
    id: 'test-management',
    areaLabel: 'Test Plans and Build Test Results',
    readScope: 'Test Management (Read)',
    writeScope: 'Test Management (Read & Write)',
    hiddenUnderShowAll: false,
  },
  {
    id: 'analytics',
    areaLabel: 'OData Analytics',
    readScope: 'Analytics (Read)',
    hiddenUnderShowAll: true,
  },
];

/**
 * Canonical mapping from every MCP toolset to its Azure DevOps PAT scope areas.
 * Exhaustively typed against `ToolsetName` so adding a new toolset fails typecheck
 * until its PAT scope requirements are declared here.
 */
export const TOOLSET_PAT_SCOPES: Readonly<
  Record<ToolsetName, readonly ToolsetPatScopeNeed[]>
> = {
  users: [{ area: 'user-profile', needsWrite: false }],
  organizations: [{ area: 'user-profile', needsWrite: false }],
  projects: [
    { area: 'project-and-team', needsWrite: false },
    { area: 'work-items', needsWrite: false },
  ],
  repositories: [{ area: 'code', needsWrite: true }],
  'work-items': [
    { area: 'work-items', needsWrite: true },
    { area: 'code', needsWrite: false },
  ],
  search: [
    { area: 'code', needsWrite: false },
    { area: 'work-items', needsWrite: false },
    { area: 'wiki', needsWrite: false },
  ],
  'pull-requests': [
    { area: 'code', needsWrite: true },
    { area: 'project-and-team', needsWrite: false },
    { area: 'identity', needsWrite: false, onlyWhenWritable: true },
    { area: 'work-items', needsWrite: true, onlyWhenWritable: true },
  ],
  pipelines: [
    { area: 'build', needsWrite: true },
    { area: 'test-management', needsWrite: false },
    { area: 'code', needsWrite: false, onlyWhenWritable: true },
  ],
  wikis: [
    { area: 'wiki', needsWrite: true },
    { area: 'project-and-team', needsWrite: false, onlyWhenWritable: true },
  ],
  'test-plans': [
    { area: 'test-management', needsWrite: true },
    { area: 'work-items', needsWrite: true, onlyWhenWritable: true },
  ],
  work: [
    { area: 'work-items', needsWrite: true },
    { area: 'identity', needsWrite: false, onlyWhenWritable: true },
  ],
  analytics: [{ area: 'analytics', needsWrite: false }],
  events: [
    { area: 'code', needsWrite: false },
    { area: 'work-items', needsWrite: false },
    { area: 'build', needsWrite: false },
  ],
};

/**
 * Build the direct Azure DevOps Personal Access Token creation URL for an
 * organization (Services) or collection (Server) URL.
 */
export function buildPatCreationUrl(orgUrl: string): string {
  const normalized = orgUrl.trim().replace(/\/+$/, '');
  return `${normalized}/_usersSettings/tokens`;
}

/**
 * Resolve the minimal deduplicated Azure DevOps PAT scopes required for the
 * selected toolsets and read-only guard.
 */
export function resolveRequiredPatScopes(
  toolsets: readonly ToolsetName[],
  readOnly: boolean,
): readonly ResolvedPatScope[] {
  const byArea = new Map<
    PatScopeAreaId,
    { requiresWrite: boolean; toolsets: ToolsetName[] }
  >();

  for (const toolset of toolsets) {
    const needs = TOOLSET_PAT_SCOPES[toolset];
    for (const need of needs) {
      if (readOnly && need.onlyWhenWritable) {
        continue;
      }
      const existing = byArea.get(need.area);
      const wantsWrite = !readOnly && need.needsWrite;
      if (existing) {
        existing.requiresWrite = existing.requiresWrite || wantsWrite;
        if (!existing.toolsets.includes(toolset)) {
          existing.toolsets.push(toolset);
        }
      } else {
        byArea.set(need.area, {
          requiresWrite: wantsWrite,
          toolsets: [toolset],
        });
      }
    }
  }

  const resolved: ResolvedPatScope[] = [];
  for (const areaDef of PAT_SCOPE_AREAS) {
    const entry = byArea.get(areaDef.id);
    if (!entry) {
      continue;
    }
    const useWrite = entry.requiresWrite && areaDef.writeScope !== undefined;
    resolved.push({
      area: areaDef.id,
      areaLabel: areaDef.areaLabel,
      scope: useWrite ? areaDef.writeScope : areaDef.readScope,
      access: useWrite ? 'write' : 'read',
      hiddenUnderShowAll: areaDef.hiddenUnderShowAll,
      toolsets: entry.toolsets,
    });
  }

  return resolved;
}

/**
 * Format human-readable CLI guidance lines displaying the direct PAT creation
 * URL and exact least-privilege scopes for the chosen toolsets and mode.
 */
export function formatPatScopeGuidance(
  orgUrl: string,
  toolsets: readonly ToolsetName[],
  readOnly: boolean,
  options: { readonly includeProbeScopeNote?: boolean } = {},
): readonly string[] {
  const scopes = resolveRequiredPatScopes(toolsets, readOnly);
  const modeLabel = readOnly ? 'read-only' : 'read & write';
  const lines: string[] = [
    `Create a Personal Access Token (PAT) at: ${buildPatCreationUrl(orgUrl)}`,
    `Select "Custom defined" scopes (${modeLabel}, ${toolsets.length} toolset(s)):`,
  ];

  for (const item of scopes) {
    lines.push(`  - ${item.scope} (${item.toolsets.join(', ')})`);
  }

  const hasProjectScope = scopes.some((s) => s.area === 'project-and-team');
  if (options.includeProbeScopeNote !== false && !hasProjectScope) {
    lines.push(
      '  - Project and Team (Read) (needed for live init/doctor connection verification)',
    );
  }

  if (scopes.some((s) => s.hiddenUnderShowAll)) {
    lines.push(
      'Tip: select "Show all scopes" at the bottom of the PAT form to reveal hidden scopes.',
    );
  }

  return lines;
}

const PLACEHOLDER_TOKEN_RE = /<[A-Z][A-Z0-9_-]*>/;

/**
 * Return true when a configuration value still contains an unedited template
 * placeholder such as `<YOUR_PAT>`, `<YOUR_ORG>`, `<TENANT_GUID>`, or
 * `<SERVER_CLIENT_ID>`.
 */
export function isPlaceholderValue(value: string): boolean {
  return PLACEHOLDER_TOKEN_RE.test(value.trim());
}
