import type { BuildDefinitionRevision } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';

export const DEFAULT_PIPELINE_REVISIONS_TOP = 50;
export const MAX_PIPELINE_REVISIONS_TOP = 200;
export const PIPELINE_REVISION_ORDERS = ['desc', 'asc'] as const;
export type PipelineRevisionOrder = (typeof PIPELINE_REVISION_ORDERS)[number];

const AUDIT_ACTION_LABEL_BY_CODE: Readonly<Record<number, string>> = {
  1: 'add',
  2: 'update',
  3: 'delete',
};

export interface PipelineRevisionChangedBySummary {
  readonly id?: string;
  readonly displayName?: string;
  readonly uniqueName?: string;
}

export interface PipelineRevisionSummary {
  readonly revision: number;
  readonly name?: string;
  readonly changedDate?: string;
  readonly changedBy?: PipelineRevisionChangedBySummary;
  readonly changeType?: string;
  readonly comment?: string;
  readonly definitionUrl?: string;
}

export interface ListPipelineRevisionsResult {
  readonly projectId: string;
  readonly pipelineId: number;
  readonly order: PipelineRevisionOrder;
  readonly totalCount: number;
  readonly count: number;
  readonly revisions: PipelineRevisionSummary[];
}

export interface ValidatedPipelineRevisionsInput {
  readonly pipelineId: number;
  readonly top: number;
  readonly order: PipelineRevisionOrder;
}

/**
 * Validate `list_pipeline_revisions` parameters (`pipelineId > 0`, `top` in `1..200`, `order`).
 */
export function validatePipelineRevisionsInput(input: {
  readonly pipelineId: number;
  readonly top?: number;
  readonly order?: PipelineRevisionOrder;
}): ValidatedPipelineRevisionsInput {
  if (!Number.isInteger(input.pipelineId) || input.pipelineId <= 0) {
    throw new AzureDevOpsValidationError(
      'pipelineId must be a positive integer',
    );
  }

  const top = input.top ?? DEFAULT_PIPELINE_REVISIONS_TOP;
  if (!Number.isInteger(top) || top < 1 || top > MAX_PIPELINE_REVISIONS_TOP) {
    throw new AzureDevOpsValidationError(
      `top must be an integer between 1 and ${MAX_PIPELINE_REVISIONS_TOP}`,
    );
  }

  const order: PipelineRevisionOrder = input.order ?? 'desc';
  return {
    pipelineId: input.pipelineId,
    top,
    order,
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

function normalizeChangeType(changeType: unknown): string | undefined {
  if (typeof changeType === 'number') {
    return AUDIT_ACTION_LABEL_BY_CODE[changeType];
  }
  if (typeof changeType === 'string') {
    const trimmed = changeType.trim();
    return trimmed.length > 0 ? trimmed.toLowerCase() : undefined;
  }
  return undefined;
}

function normalizeChangedBy(
  changedBy:
    | { id?: string; displayName?: string; uniqueName?: string }
    | undefined,
): PipelineRevisionChangedBySummary | undefined {
  if (!changedBy) {
    return undefined;
  }
  const summary: PipelineRevisionChangedBySummary = {
    ...(changedBy.id ? { id: changedBy.id } : {}),
    ...(changedBy.displayName ? { displayName: changedBy.displayName } : {}),
    ...(changedBy.uniqueName ? { uniqueName: changedBy.uniqueName } : {}),
  };
  return Object.keys(summary).length > 0 ? summary : undefined;
}

/**
 * Normalize, sort, and slice build definition revisions.
 */
export function normalizePipelineRevisions(
  rawRevisions: readonly BuildDefinitionRevision[] | null | undefined,
  options: {
    readonly projectId: string;
    readonly pipelineId: number;
    readonly top?: number;
    readonly order?: PipelineRevisionOrder;
  },
): ListPipelineRevisionsResult {
  const validated = validatePipelineRevisionsInput(options);

  const normalized: PipelineRevisionSummary[] = [];
  for (const rev of rawRevisions ?? []) {
    if (
      typeof rev.revision !== 'number' ||
      !Number.isInteger(rev.revision) ||
      rev.revision < 0
    ) {
      continue;
    }
    const changedDate = toIsoDateString(rev.changedDate);
    const changedBy = normalizeChangedBy(rev.changedBy);
    const changeType = normalizeChangeType(rev.changeType);
    normalized.push({
      revision: rev.revision,
      ...(typeof rev.name === 'string' ? { name: rev.name } : {}),
      ...(changedDate ? { changedDate } : {}),
      ...(changedBy ? { changedBy } : {}),
      ...(changeType ? { changeType } : {}),
      ...(typeof rev.comment === 'string' ? { comment: rev.comment } : {}),
      ...(rev.definitionUrl ? { definitionUrl: rev.definitionUrl } : {}),
    });
  }

  normalized.sort((a, b) =>
    validated.order === 'asc'
      ? a.revision - b.revision
      : b.revision - a.revision,
  );

  const sliced = normalized.slice(0, validated.top);

  return {
    projectId: options.projectId,
    pipelineId: validated.pipelineId,
    order: validated.order,
    totalCount: normalized.length,
    count: sliced.length,
    revisions: sliced,
  };
}
