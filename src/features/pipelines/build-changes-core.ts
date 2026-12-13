import type { Change } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';

export const DEFAULT_BUILD_CHANGES_TOP = 50;
export const MAX_BUILD_CHANGES_TOP = 200;

export interface BuildChangeAuthorSummary {
  readonly id?: string;
  readonly displayName?: string;
  readonly uniqueName?: string;
}

export interface BuildChangeSummary {
  readonly id?: string;
  readonly type?: string;
  readonly message?: string;
  readonly messageTruncated?: boolean;
  readonly author?: BuildChangeAuthorSummary;
  readonly timestamp?: string;
  readonly location?: string;
  readonly displayUri?: string;
}

export interface GetBuildChangesResult {
  readonly projectId: string;
  readonly buildId: number;
  readonly count: number;
  readonly continuationToken?: string;
  readonly changes: BuildChangeSummary[];
}

export interface ValidatedBuildChangesInput {
  readonly buildId: number;
  readonly top: number;
  readonly continuationToken?: string;
  readonly includeSourceChange?: boolean;
}

/**
 * Validate `get_build_changes` parameters (`buildId > 0`, `top` in `1..200`).
 */
export function validateBuildChangesInput(input: {
  readonly buildId: number;
  readonly top?: number;
  readonly continuationToken?: string;
  readonly includeSourceChange?: boolean;
}): ValidatedBuildChangesInput {
  if (!Number.isInteger(input.buildId) || input.buildId <= 0) {
    throw new AzureDevOpsValidationError('buildId must be a positive integer');
  }

  const top = input.top ?? DEFAULT_BUILD_CHANGES_TOP;
  if (!Number.isInteger(top) || top < 1 || top > MAX_BUILD_CHANGES_TOP) {
    throw new AzureDevOpsValidationError(
      `top must be an integer between 1 and ${MAX_BUILD_CHANGES_TOP}`,
    );
  }

  const trimmedToken = input.continuationToken?.trim();
  const continuationToken =
    trimmedToken && trimmedToken.length > 0 ? trimmedToken : undefined;

  return {
    buildId: input.buildId,
    top,
    ...(continuationToken ? { continuationToken } : {}),
    ...(input.includeSourceChange !== undefined
      ? { includeSourceChange: input.includeSourceChange }
      : {}),
  };
}

function isDate(value: unknown): value is Date {
  return Object.prototype.toString.call(value) === '[object Date]';
}

function toIsoDateString(
  value: Date | string | null | undefined,
): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (isDate(value)) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  return undefined;
}

function normalizeAuthor(
  author:
    | { id?: string; displayName?: string; uniqueName?: string }
    | undefined,
): BuildChangeAuthorSummary | undefined {
  if (!author) {
    return undefined;
  }
  const summary: BuildChangeAuthorSummary = {
    ...(author.id ? { id: author.id } : {}),
    ...(author.displayName ? { displayName: author.displayName } : {}),
    ...(author.uniqueName ? { uniqueName: author.uniqueName } : {}),
  };
  return Object.keys(summary).length > 0 ? summary : undefined;
}

/**
 * Normalize build changes returned by `buildApi.getBuildChanges`.
 */
export function normalizeBuildChanges(
  rawChanges: readonly Change[] | null | undefined,
  context: {
    readonly projectId: string;
    readonly buildId: number;
    readonly continuationToken?: string;
  },
): GetBuildChangesResult {
  const changes: BuildChangeSummary[] = (rawChanges ?? []).map((change) => {
    const author = normalizeAuthor(change.author);
    const timestamp = toIsoDateString(change.timestamp);
    return {
      ...(change.id ? { id: change.id } : {}),
      ...(change.type ? { type: change.type } : {}),
      ...(typeof change.message === 'string'
        ? { message: change.message }
        : {}),
      ...(typeof change.messageTruncated === 'boolean'
        ? { messageTruncated: change.messageTruncated }
        : {}),
      ...(author ? { author } : {}),
      ...(timestamp ? { timestamp } : {}),
      ...(change.location ? { location: change.location } : {}),
      ...(change.displayUri ? { displayUri: change.displayUri } : {}),
    };
  });

  const token = context.continuationToken?.trim();

  return {
    projectId: context.projectId,
    buildId: context.buildId,
    count: changes.length,
    ...(token ? { continuationToken: token } : {}),
    changes,
  };
}
