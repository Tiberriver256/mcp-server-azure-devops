import { getPromptDefinition } from '../prompts/prompt-catalog.ts';

/**
 * Maximum completion values allowed per MCP `completion/complete` response.
 */
export const MCP_MAX_COMPLETION_VALUES = 100;

/**
 * Default session-scoped cache TTL (60 seconds) for live completion candidates.
 */
export const COMPLETION_CACHE_TTL_MS = 60_000;

export interface CompletionPayload {
  readonly values: readonly string[];
  readonly total: number;
  readonly hasMore: boolean;
}

export type CompletionRef =
  | { readonly type: 'ref/prompt'; readonly name: string }
  | { readonly type: 'ref/resource'; readonly uri: string };

export interface CompletionRequestLike {
  readonly ref: CompletionRef;
  readonly argument: {
    readonly name: string;
    readonly value: string;
  };
  readonly context?: {
    readonly arguments?: Readonly<Record<string, string>>;
  };
}

export type CompletionTarget =
  | { readonly kind: 'none' }
  | { readonly kind: 'organizations' }
  | { readonly kind: 'projects'; readonly organizationId?: string }
  | {
      readonly kind: 'repositories';
      readonly organizationId?: string;
      readonly projectId?: string;
    }
  | {
      readonly kind: 'teams';
      readonly organizationId?: string;
      readonly projectId?: string;
    }
  | {
      readonly kind: 'branches';
      readonly organizationId?: string;
      readonly projectId?: string;
      readonly repositoryId?: string;
    }
  | {
      readonly kind: 'work-item-types';
      readonly organizationId?: string;
      readonly projectId?: string;
    };

export interface CompletionCacheEntry {
  readonly candidates: readonly string[];
  readonly expiresAtMs: number;
}

function compareDistinctCandidates(a: string, b: string): number {
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  if (lowerA !== lowerB) {
    return lowerA < lowerB ? -1 : 1;
  }
  return a < b ? -1 : 1;
}

/**
 * Filter candidate strings by case-insensitive prefix, deduplicate, sort
 * deterministically, and cap to the MCP 100-item maximum while reporting exact
 * `total` and `hasMore`.
 */
export function filterAndBoundCompletions(
  candidates: readonly string[],
  prefix: string,
  maxValues: number = MCP_MAX_COMPLETION_VALUES,
): CompletionPayload {
  const limit = Number.isFinite(maxValues)
    ? Math.min(MCP_MAX_COMPLETION_VALUES, Math.max(1, Math.trunc(maxValues)))
    : MCP_MAX_COMPLETION_VALUES;

  const normalizedPrefix = prefix.toLowerCase();
  const unique = new Set<string>();

  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.toLowerCase().startsWith(normalizedPrefix)) {
      unique.add(trimmed);
    }
  }

  const sorted = Array.from(unique).sort(compareDistinctCandidates);
  const values = sorted.slice(0, limit);
  const total = sorted.length;

  return {
    values,
    total,
    hasMore: total > values.length,
  };
}

function readContextArg(
  contextArgs: Readonly<Record<string, string>> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!contextArgs) {
    return undefined;
  }
  for (const key of keys) {
    if (!Object.hasOwn(contextArgs, key)) {
      continue;
    }
    const raw = contextArgs[key];
    if (raw === undefined) {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
}

/**
 * Classify an MCP `completion/complete` request into a typed candidate lookup
 * target, incorporating MCP 2025-06-18 `context.arguments` when present.
 */
export function resolveCompletionTarget(
  request: CompletionRequestLike,
): CompletionTarget {
  const ctxArgs = request.context?.arguments;
  const argName = request.argument.name;

  if (request.ref.type === 'ref/prompt') {
    const prompt = getPromptDefinition(request.ref.name);
    if (!prompt || !prompt.arguments.some((arg) => arg.name === argName)) {
      return { kind: 'none' };
    }
    const projectId = readContextArg(ctxArgs, ['projectId', 'project']);
    const repositoryId = readContextArg(ctxArgs, ['repositoryId', 'repo']);

    switch (argName) {
      case 'projectId':
        return { kind: 'projects' };
      case 'repositoryId':
        return {
          kind: 'repositories',
          ...(projectId ? { projectId } : {}),
        };
      case 'teamId':
        return {
          kind: 'teams',
          ...(projectId ? { projectId } : {}),
        };
      case 'branch':
        return {
          kind: 'branches',
          ...(projectId ? { projectId } : {}),
          ...(repositoryId ? { repositoryId } : {}),
        };
      default:
        return { kind: 'none' };
    }
  }

  const uri = request.ref.uri.trim();
  if (
    !uri.toLowerCase().startsWith('ado://') ||
    !uri.includes(`{${argName}}`)
  ) {
    return { kind: 'none' };
  }

  const organizationId = readContextArg(ctxArgs, [
    'organization',
    'organizationId',
  ]);
  const projectId = readContextArg(ctxArgs, ['project', 'projectId']);
  const repositoryId = readContextArg(ctxArgs, ['repo', 'repositoryId']);

  switch (argName) {
    case 'organization':
      return { kind: 'organizations' };
    case 'project':
      return {
        kind: 'projects',
        ...(organizationId ? { organizationId } : {}),
      };
    case 'repo':
      return {
        kind: 'repositories',
        ...(organizationId ? { organizationId } : {}),
        ...(projectId ? { projectId } : {}),
      };
    case 'branch':
      return {
        kind: 'branches',
        ...(organizationId ? { organizationId } : {}),
        ...(projectId ? { projectId } : {}),
        ...(repositoryId ? { repositoryId } : {}),
      };
    case 'type':
      if (!uri.includes('/work-item-types/')) {
        return { kind: 'none' };
      }
      return {
        kind: 'work-item-types',
        ...(organizationId ? { organizationId } : {}),
        ...(projectId ? { projectId } : {}),
      };
    default:
      return { kind: 'none' };
  }
}

/**
 * Build a deterministic session cache key for a completion candidate lookup.
 */
export function buildCompletionCacheKey(
  kind: Exclude<CompletionTarget['kind'], 'none'>,
  scope: {
    readonly organizationId?: string;
    readonly projectId?: string;
    readonly repositoryId?: string;
  },
): string {
  const org = scope.organizationId?.trim().toLowerCase() || '_default';
  const proj = scope.projectId?.trim().toLowerCase() || '_none';
  const repo = scope.repositoryId?.trim().toLowerCase() || '_none';
  return `completion:${kind}:${org}:${proj}:${repo}`;
}

/**
 * Return true iff a cached completion candidate entry has not expired.
 */
export function isCompletionCacheFresh(
  entry: CompletionCacheEntry,
  nowMs: number,
): boolean {
  return nowMs < entry.expiresAtMs;
}
