import { AzureDevOpsValidationError } from '../errors/azure-devops-errors.ts';
import { logWarn } from '../logging.ts';

export const TOOLSET_NAMES = [
  'users',
  'organizations',
  'projects',
  'repositories',
  'work-items',
  'search',
  'pull-requests',
  'pipelines',
  'wikis',
  'test-plans',
  'work',
  'analytics',
  'events',
] as const;

export type ToolsetName = (typeof TOOLSET_NAMES)[number];

export const TOOLSET_PRESET_NAMES = [
  'pr-review',
  'ci-debug',
  'boards',
  'core',
] as const;

export type ToolsetPresetName = (typeof TOOLSET_PRESET_NAMES)[number];

export const TOOLSET_PRESETS: Record<
  ToolsetPresetName,
  readonly ToolsetName[]
> = {
  'pr-review': ['users', 'projects', 'repositories', 'pull-requests'],
  'ci-debug': ['projects', 'pipelines', 'pull-requests'],
  boards: ['users', 'projects', 'work-items', 'search', 'work'],
  core: [
    'users',
    'organizations',
    'projects',
    'repositories',
    'work-items',
    'pull-requests',
  ],
};

export interface ToolLike {
  readonly name: string;
  readonly readOnly?: boolean;
}

export interface ToolFilterOptions {
  toolsets?: readonly string[];
  enabledTools?: readonly string[];
  disabledTools?: readonly string[];
  readOnly?: boolean;
  spotlighting?: boolean;
}

export interface ResolvedToolCatalog<T extends ToolLike = ToolLike> {
  tools: T[];
  enabledToolNames: Set<string>;
  allToolNames: Set<string>;
  readOnlyBlockedNames: Set<string>;
}

const TOOLSET_ALIASES = new Map<string, ToolsetName>([
  ['users', 'users'],
  ['organizations', 'organizations'],
  ['projects', 'projects'],
  ['repositories', 'repositories'],
  ['repos', 'repositories'],
  ['work-items', 'work-items'],
  ['work_items', 'work-items'],
  ['workitems', 'work-items'],
  ['search', 'search'],
  ['pull-requests', 'pull-requests'],
  ['pull_requests', 'pull-requests'],
  ['pullrequests', 'pull-requests'],
  ['prs', 'pull-requests'],
  ['pipelines', 'pipelines'],
  ['wikis', 'wikis'],
  ['test-plans', 'test-plans'],
  ['test_plans', 'test-plans'],
  ['testplans', 'test-plans'],
  ['work', 'work'],
  ['sprints', 'work'],
  ['iterations', 'work'],
  ['analytics', 'analytics'],
  ['odata', 'analytics'],
  ['events', 'events'],
]);

const TOOLSET_PRESET_ALIASES = new Map<string, ToolsetPresetName>([
  ['pr-review', 'pr-review'],
  ['pr_review', 'pr-review'],
  ['prreview', 'pr-review'],
  ['ci-debug', 'ci-debug'],
  ['ci_debug', 'ci-debug'],
  ['cidebug', 'ci-debug'],
  ['boards', 'boards'],
  ['core', 'core'],
]);

const SUPPORTED_CLI_FLAGS =
  '--toolsets, --enabled-tools, --disabled-tools, --read-only, --spotlighting, --no-spotlighting';

/**
 * Parse a comma-separated string into a deduplicated list of trimmed non-empty entries.
 */
export function parseCsvList(value?: string): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }

  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  return items.length > 0 ? Array.from(new Set(items)) : undefined;
}

/**
 * Parse a boolean string from environment variables or CLI flags.
 */
export function parseBooleanOption(
  value?: string,
  optionName = 'option',
): boolean | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['false', '0', 'no', 'off'].includes(normalized)) {
    return false;
  }

  throw new AzureDevOpsValidationError(
    `Invalid boolean value '${value}' for ${optionName}. Expected true or false.`,
  );
}

/**
 * Parse tool-filtering CLI flags from argv (excluding node & script path).
 * Supports both `--flag value` and `--flag=value`.
 * Fails fast on unknown flags or empty/malformed values to prevent fail-open typos.
 */
export function parseCliToolFilterArgs(argv: string[]): ToolFilterOptions {
  const options: ToolFilterOptions = {};

  const readCsvFlag = (
    flag: string,
    inlineValue: string | undefined,
    idx: number,
  ): { values: string[]; nextIdx: number } => {
    let raw: string;
    let nextIdx = idx;

    if (inlineValue !== undefined) {
      raw = inlineValue;
    } else {
      const next = argv[idx + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new AzureDevOpsValidationError(`Flag '${flag}' requires a value`);
      }
      raw = next;
      nextIdx = idx + 1;
    }

    const parsed = parseCsvList(raw);
    if (!parsed) {
      throw new AzureDevOpsValidationError(
        `Flag '${flag}' requires at least one non-empty value`,
      );
    }

    return { values: parsed, nextIdx };
  };

  const readBooleanFlag = (
    flag: string,
    inlineValue: string | undefined,
    idx: number,
  ): { value: boolean; nextIdx: number } => {
    if (inlineValue !== undefined) {
      const parsed = parseBooleanOption(inlineValue, flag);
      if (parsed === undefined) {
        throw new AzureDevOpsValidationError(
          `Flag '${flag}' requires a boolean value when '=' is used`,
        );
      }
      return {
        value: parsed,
        nextIdx: idx,
      };
    }

    const next = argv[idx + 1];
    if (next !== undefined && !next.startsWith('-')) {
      const parsed = parseBooleanOption(next, flag);
      if (parsed === undefined) {
        throw new AzureDevOpsValidationError(
          `Flag '${flag}' requires a non-empty boolean value`,
        );
      }
      return {
        value: parsed,
        nextIdx: idx + 1,
      };
    }

    return { value: true, nextIdx: idx };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('-')) {
      throw new AzureDevOpsValidationError(
        `Unexpected argument '${arg}'. Supported flags: ${SUPPORTED_CLI_FLAGS}`,
      );
    }

    const eqIndex = arg.indexOf('=');
    const flag = eqIndex === -1 ? arg : arg.slice(0, eqIndex);
    const inlineValue = eqIndex === -1 ? undefined : arg.slice(eqIndex + 1);

    switch (flag) {
      case '--toolsets': {
        const { values, nextIdx } = readCsvFlag(flag, inlineValue, i);
        options.toolsets = values;
        i = nextIdx;
        break;
      }
      case '--enabled-tools': {
        const { values, nextIdx } = readCsvFlag(flag, inlineValue, i);
        options.enabledTools = values;
        i = nextIdx;
        break;
      }
      case '--disabled-tools': {
        const { values, nextIdx } = readCsvFlag(flag, inlineValue, i);
        options.disabledTools = values;
        i = nextIdx;
        break;
      }
      case '--read-only': {
        const { value, nextIdx } = readBooleanFlag(flag, inlineValue, i);
        options.readOnly = value;
        i = nextIdx;
        break;
      }
      case '--spotlighting': {
        const { value, nextIdx } = readBooleanFlag(flag, inlineValue, i);
        options.spotlighting = value;
        i = nextIdx;
        break;
      }
      case '--no-spotlighting': {
        if (inlineValue !== undefined) {
          throw new AzureDevOpsValidationError(
            `Flag '--no-spotlighting' does not accept a value`,
          );
        }
        options.spotlighting = false;
        break;
      }
      default:
        throw new AzureDevOpsValidationError(
          `Unknown flag '${flag}'. Supported flags: ${SUPPORTED_CLI_FLAGS}`,
        );
    }
  }

  return options;
}

/**
 * Normalize a user-provided single toolset name to its canonical ToolsetName (or 'all').
 */
export function normalizeToolsetName(raw: string): ToolsetName | 'all' {
  const key = raw.trim().toLowerCase();
  if (key === 'all') {
    return 'all';
  }
  const canonical = TOOLSET_ALIASES.get(key);
  if (!canonical) {
    throw new AzureDevOpsValidationError(
      `Unknown toolset '${raw}'. Valid toolsets are: all, ${TOOLSET_NAMES.join(', ')}. Valid presets are: ${TOOLSET_PRESET_NAMES.join(', ')}`,
    );
  }
  return canonical;
}

/**
 * Expand a user-provided toolset name or workflow preset into canonical ToolsetName(s) (or 'all').
 */
export function expandToolsetNames(raw: string): ToolsetName[] | 'all' {
  const key = raw.trim().toLowerCase();
  if (key === 'all') {
    return 'all';
  }
  const preset = TOOLSET_PRESET_ALIASES.get(key);
  if (preset) {
    return [...TOOLSET_PRESETS[preset]];
  }
  const canonical = TOOLSET_ALIASES.get(key);
  if (canonical) {
    return [canonical];
  }
  throw new AzureDevOpsValidationError(
    `Unknown toolset '${raw}'. Valid toolsets are: all, ${TOOLSET_NAMES.join(', ')}. Valid presets are: ${TOOLSET_PRESET_NAMES.join(', ')}`,
  );
}

/**
 * Resolve requested toolset names/presets into canonical ordered ToolsetName[].
 * Defaults to all toolsets when omitted or when 'all' is included.
 */
export function resolveSelectedToolsets(
  toolsets?: readonly string[],
): ToolsetName[] {
  if (!toolsets || toolsets.length === 0) {
    return [...TOOLSET_NAMES];
  }
  const expanded = toolsets.map(expandToolsetNames);
  if (expanded.includes('all')) {
    return [...TOOLSET_NAMES];
  }
  const selectedSet = new Set<ToolsetName>();
  for (const entry of expanded) {
    if (entry !== 'all') {
      for (const name of entry) {
        selectedSet.add(name);
      }
    }
  }
  return TOOLSET_NAMES.filter((name) => selectedSet.has(name));
}

/**
 * Resolve the active tool catalog from the toolset registry and filter options.
 *
 * Evaluation order:
 * 1. Toolsets filter (`toolsets`, defaults to all toolsets when omitted or includes 'all';
 *    supports individual toolsets and curated workflow presets)
 * 2. Explicit allowlist (`enabledTools`, intersects with selected toolsets)
 * 3. Explicit denylist (`disabledTools`, removes matching tools)
 * 4. Read-only mode (`readOnly: true`, fail-closed: only tools with `readOnly === true` remain)
 */
export function resolveEnabledTools<T extends ToolLike>(
  registry: Partial<Record<ToolsetName, readonly T[]>>,
  options: ToolFilterOptions = {},
  allKnownToolNames?: ReadonlySet<string>,
): ResolvedToolCatalog<T> {
  const allToolNames = allKnownToolNames
    ? new Set<string>(allKnownToolNames)
    : new Set<string>();
  if (!allKnownToolNames) {
    for (const toolset of TOOLSET_NAMES) {
      const tools = registry[toolset];
      if (tools) {
        for (const tool of tools) {
          allToolNames.add(tool.name);
        }
      }
    }
  }

  // 1. Toolsets selection (expand presets & preserve canonical TOOLSET_NAMES ordering)
  const selectedToolsets = resolveSelectedToolsets(options.toolsets);

  let candidateTools: T[] = [];
  for (const toolset of selectedToolsets) {
    const tools = registry[toolset];
    if (tools) {
      candidateTools.push(...tools);
    }
  }

  // 2. Explicit allowlist
  if (options.enabledTools && options.enabledTools.length > 0) {
    const requested = new Set(options.enabledTools.map((t) => t.trim()));
    const unknown = Array.from(requested).filter(
      (name) => !allToolNames.has(name),
    );
    if (unknown.length > 0) {
      throw new AzureDevOpsValidationError(
        `Unknown tool(s) in enabledTools: ${unknown.join(', ')}`,
      );
    }
    candidateTools = candidateTools.filter((tool) => requested.has(tool.name));
  }

  // 3. Explicit denylist
  if (options.disabledTools && options.disabledTools.length > 0) {
    const blocked = new Set(options.disabledTools.map((t) => t.trim()));
    const unknown = Array.from(blocked).filter(
      (name) => !allToolNames.has(name),
    );
    if (unknown.length > 0) {
      logWarn(`Unrecognized tool(s) in disabledTools: ${unknown.join(', ')}`);
    }
    candidateTools = candidateTools.filter((tool) => !blocked.has(tool.name));
  }

  // 4. Read-only mode (fail-closed: must be explicitly readOnly === true)
  const readOnlyBlockedNames = new Set<string>();
  if (options.readOnly) {
    const readOnlyTools: T[] = [];
    for (const tool of candidateTools) {
      if (tool.readOnly === true) {
        readOnlyTools.push(tool);
      } else {
        readOnlyBlockedNames.add(tool.name);
      }
    }
    candidateTools = readOnlyTools;
  }

  return {
    tools: candidateTools,
    enabledToolNames: new Set(candidateTools.map((t) => t.name)),
    allToolNames,
    readOnlyBlockedNames,
  };
}
