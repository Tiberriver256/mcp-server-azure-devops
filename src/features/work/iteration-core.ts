import type { TeamSettingsIteration } from 'azure-devops-node-api/interfaces/WorkInterfaces.js';
import type { WorkItemClassificationNode } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  compareText,
  parseIsoDateInput,
  parseIsoDateRange,
  toIsoString,
  trimmedOrUndefined,
} from './planning-primitives.ts';

export const MAX_ITERATION_NAME_LENGTH = 255;

const FORBIDDEN_NAME_CHARACTERS = /[\\/:*?"<>|#$&+\p{Cc}]/u;
const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'PRN',
  'AUX',
  'NUL',
  'CON',
  ...Array.from({ length: 10 }, (_, index) => `COM${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
]);
const TIME_FRAME_LABELS: Readonly<Record<number, string>> = {
  0: 'past',
  1: 'current',
  2: 'future',
};

export interface CreateIterationInput {
  readonly name: string;
  readonly parentPath?: string | undefined;
  readonly startDate?: string | undefined;
  readonly finishDate?: string | undefined;
}

export interface CreateIterationRequest {
  postedNode: {
    name: string;
    attributes?: { startDate?: Date; finishDate?: Date };
  };
  parentPath?: string | undefined;
}

export interface CreatedIteration {
  id?: number | undefined;
  identifier?: string | undefined;
  name: string;
  path?: string | undefined;
  parentPath?: string | undefined;
  startDate?: string | undefined;
  finishDate?: string | undefined;
  url?: string | undefined;
}

export interface TeamIterationRef {
  id: string;
  name?: string | undefined;
  path?: string | undefined;
  startDate?: string | undefined;
  finishDate?: string | undefined;
  timeFrame?: string | undefined;
}

/**
 * Validate one classification node name against the documented Azure DevOps
 * restrictions: no `\ / : * ? " < > | # $ & +`, no control characters, not
 * `.` or `..`, not a reserved Windows device name, and at most 255 characters.
 */
export function validateIterationName(name: unknown): string {
  const trimmed = trimmedOrUndefined(name);
  if (trimmed === undefined) {
    throw new AzureDevOpsValidationError('Iteration name must not be empty.');
  }
  if (trimmed.length > MAX_ITERATION_NAME_LENGTH) {
    throw new AzureDevOpsValidationError(
      `Iteration name must not exceed ${MAX_ITERATION_NAME_LENGTH} characters (received ${trimmed.length}).`,
    );
  }
  const forbidden = FORBIDDEN_NAME_CHARACTERS.exec(trimmed);
  if (forbidden !== null) {
    throw new AzureDevOpsValidationError(
      `Iteration name '${trimmed}' contains the forbidden character ${JSON.stringify(forbidden[0])}. Names must not contain \\ / : * ? " < > | # $ & + or control characters.`,
    );
  }
  if (trimmed === '.' || trimmed === '..') {
    throw new AzureDevOpsValidationError(
      `Iteration name '${trimmed}' is not allowed.`,
    );
  }
  if (RESERVED_NAMES.has(trimmed.toUpperCase())) {
    throw new AzureDevOpsValidationError(
      `Iteration name '${trimmed}' is a reserved system name.`,
    );
  }
  return trimmed;
}

/**
 * Normalize a parent iteration path into the relative `A/B` form the
 * classification node route expects. A path that starts with a separator is
 * read as the absolute form returned by `list_iterations`
 * (`\Project\Iteration\A\B`), so its first two segments are dropped.
 */
export function normalizeParentPath(parentPath: unknown): string | undefined {
  const trimmed = trimmedOrUndefined(parentPath);
  if (trimmed === undefined) {
    return undefined;
  }
  const isAbsolute = /^[\\/]/.test(trimmed);
  const segments = trimmed
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  const relative = isAbsolute ? segments.slice(2) : segments;
  if (relative.length === 0) {
    return undefined;
  }
  return relative.map(validateIterationName).join('/');
}

export function buildCreateIterationRequest(
  input: CreateIterationInput,
): CreateIterationRequest {
  const name = validateIterationName(input.name);
  const parentPath = normalizeParentPath(input.parentPath);
  const postedNode: CreateIterationRequest['postedNode'] = { name };

  const { startDate, finishDate } = input;
  if (startDate !== undefined && finishDate !== undefined) {
    const range = parseIsoDateRange(
      startDate,
      finishDate,
      'startDate',
      'finishDate',
    );
    postedNode.attributes = { startDate: range.start, finishDate: range.end };
  } else if (startDate !== undefined) {
    postedNode.attributes = {
      startDate: parseIsoDateInput(startDate, 'startDate'),
    };
  } else if (finishDate !== undefined) {
    postedNode.attributes = {
      finishDate: parseIsoDateInput(finishDate, 'finishDate'),
    };
  }

  return { postedNode, parentPath };
}

export function normalizeCreatedIteration(
  node: WorkItemClassificationNode,
  request: CreateIterationRequest,
): CreatedIteration {
  return {
    id: typeof node.id === 'number' ? node.id : undefined,
    identifier: trimmedOrUndefined(node.identifier),
    name: trimmedOrUndefined(node.name) ?? request.postedNode.name,
    path: trimmedOrUndefined(node.path),
    parentPath: request.parentPath,
    startDate: toIsoString(node.attributes?.['startDate']),
    finishDate: toIsoString(node.attributes?.['finishDate']),
    url: trimmedOrUndefined(node.url),
  };
}

function normalizeTimeFrame(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return TIME_FRAME_LABELS[value];
  }
  return trimmedOrUndefined(value)?.toLowerCase();
}

/**
 * Normalize a team iteration. Returns `undefined` when the iteration has no
 * id, because every follow-up tool needs the UUID.
 */
export function normalizeTeamIteration(
  raw: TeamSettingsIteration | null | undefined,
): TeamIterationRef | undefined {
  const id = trimmedOrUndefined(raw?.id);
  if (id === undefined) {
    return undefined;
  }
  return {
    id,
    name: trimmedOrUndefined(raw?.name),
    path: trimmedOrUndefined(raw?.path),
    startDate: toIsoString(raw?.attributes?.startDate),
    finishDate: toIsoString(raw?.attributes?.finishDate),
    timeFrame: normalizeTimeFrame(raw?.attributes?.timeFrame),
  };
}

/**
 * Pick the team's current iteration from a `timeframe=current` response. When
 * iterations overlap, the one that started last wins, then the lowest id, so
 * the choice is deterministic.
 */
export function resolveCurrentIteration(
  raw: readonly TeamSettingsIteration[] | null | undefined,
): TeamIterationRef | undefined {
  const candidates: TeamIterationRef[] = [];
  for (const entry of raw ?? []) {
    const normalized = normalizeTeamIteration(entry);
    if (normalized !== undefined) {
      candidates.push(normalized);
    }
  }
  candidates.sort(
    (a, b) =>
      compareText(b.startDate ?? '', a.startDate ?? '') ||
      compareText(a.id, b.id),
  );
  return candidates[0];
}
