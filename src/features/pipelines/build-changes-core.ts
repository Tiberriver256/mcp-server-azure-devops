import type { Change } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import {
  normalizeIdentityRef,
  toIsoDateStringPreservingRaw,
} from '../../shared/domain/ado-normalization.ts';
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
  readonly top?: number | undefined;
  readonly continuationToken?: string | undefined;
  readonly includeSourceChange?: boolean | undefined;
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

/**
 * Normalize build changes returned by `buildApi.getBuildChanges`.
 */
export function normalizeBuildChanges(
  rawChanges: readonly Change[] | null | undefined,
  context: {
    readonly projectId: string;
    readonly buildId: number;
    readonly continuationToken?: string | undefined;
  },
): GetBuildChangesResult {
  const changes: BuildChangeSummary[] = (rawChanges ?? []).map((change) => {
    const author = normalizeIdentityRef(change.author);
    const timestamp = toIsoDateStringPreservingRaw(change.timestamp);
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
