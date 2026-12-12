import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';

export const MY_APPROVAL_STATES = [
  'pending',
  'approved',
  'rejected',
  'skipped',
  'canceled',
  'timedOut',
  'all',
] as const;

export type MyApprovalState = (typeof MY_APPROVAL_STATES)[number];

export const DEFAULT_MY_APPROVALS_TOP = 50;
export const MAX_MY_APPROVALS_TOP = 100;

export interface ApprovalIdentitySummary {
  readonly id?: string;
  readonly displayName?: string;
  readonly uniqueName?: string;
}

export interface ApprovalStepSummary {
  readonly assignedApprover?: ApprovalIdentitySummary;
  readonly actualApprover?: ApprovalIdentitySummary;
  readonly status?: string;
  readonly comment?: string;
  readonly initiatedOn?: string;
  readonly lastModifiedOn?: string;
  readonly order?: number;
}

export interface ApprovalPipelineSummary {
  readonly id?: number;
  readonly name?: string;
  readonly ownerId?: number;
  readonly ownerName?: string;
  readonly ownerUrl?: string;
}

export interface MyApprovalSummary {
  readonly id: string;
  readonly status: string;
  readonly createdOn?: string;
  readonly lastModifiedOn?: string;
  readonly minRequiredApprovers?: number;
  readonly executionOrder?: string;
  readonly instructions?: string;
  readonly pipeline?: ApprovalPipelineSummary;
  readonly steps: ApprovalStepSummary[];
  readonly myStepStatus?: string;
  readonly url?: string;
}

export interface ListMyPendingApprovalsResult {
  readonly userId: string;
  readonly userDisplayName?: string;
  readonly projectId: string;
  readonly state: MyApprovalState;
  readonly count: number;
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly approvals: MyApprovalSummary[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asFiniteInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : undefined;
}

function toIsoDate(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function parseAscendingMs(iso?: string): number {
  return iso ? Date.parse(iso) : Number.POSITIVE_INFINITY;
}

function summarizeIdentity(
  value: unknown,
): ApprovalIdentitySummary | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = asNonEmptyString(value.id);
  const displayName = asNonEmptyString(value.displayName);
  const uniqueName = asNonEmptyString(value.uniqueName);
  if (
    id === undefined &&
    displayName === undefined &&
    uniqueName === undefined
  ) {
    return undefined;
  }
  return {
    ...(id !== undefined ? { id } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(uniqueName !== undefined ? { uniqueName } : {}),
  };
}

function summarizePipeline(
  value: unknown,
): ApprovalPipelineSummary | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = asFiniteInt(value.id);
  const name = asNonEmptyString(value.name);
  const owner = isRecord(value.owner) ? value.owner : undefined;
  const ownerId = asFiniteInt(owner?.id);
  const ownerName = asNonEmptyString(owner?.name);
  const ownerUrl = asNonEmptyString(owner?.url);
  if (
    id === undefined &&
    name === undefined &&
    ownerId === undefined &&
    ownerName === undefined &&
    ownerUrl === undefined
  ) {
    return undefined;
  }
  return {
    ...(id !== undefined ? { id } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(ownerId !== undefined ? { ownerId } : {}),
    ...(ownerName !== undefined ? { ownerName } : {}),
    ...(ownerUrl !== undefined ? { ownerUrl } : {}),
  };
}

function normalizeSteps(
  rawSteps: unknown,
  normalizedUserId: string,
): { readonly steps: ApprovalStepSummary[]; readonly myStepStatus?: string } {
  if (!Array.isArray(rawSteps)) {
    return { steps: [] };
  }
  const steps: ApprovalStepSummary[] = [];
  let myStepStatus: string | undefined;

  for (const item of rawSteps) {
    if (!isRecord(item)) {
      continue;
    }
    const assignedApprover = summarizeIdentity(item.assignedApprover);
    const actualApprover = summarizeIdentity(item.actualApprover);
    const status = asNonEmptyString(item.status);
    const comment = asNonEmptyString(item.comment);
    const initiatedOn = toIsoDate(item.initiatedOn);
    const lastModifiedOn = toIsoDate(item.lastModifiedOn);
    const order = asFiniteInt(item.order);

    if (
      myStepStatus === undefined &&
      status !== undefined &&
      assignedApprover?.id?.toLowerCase() === normalizedUserId
    ) {
      myStepStatus = status;
    }

    steps.push({
      ...(assignedApprover !== undefined ? { assignedApprover } : {}),
      ...(actualApprover !== undefined ? { actualApprover } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(comment !== undefined ? { comment } : {}),
      ...(initiatedOn !== undefined ? { initiatedOn } : {}),
      ...(lastModifiedOn !== undefined ? { lastModifiedOn } : {}),
      ...(order !== undefined ? { order } : {}),
    });
  }

  return { steps, ...(myStepStatus !== undefined ? { myStepStatus } : {}) };
}

function extractApprovalUrl(raw: Record<string, unknown>): string | undefined {
  if (isRecord(raw._links) && isRecord(raw._links.self)) {
    const href = asNonEmptyString(raw._links.self.href);
    if (href) {
      return href;
    }
  }
  return asNonEmptyString(raw.url);
}

/**
 * Validate `top` (1..100, default 50).
 */
export function validateMyApprovalsTop(top?: number): number {
  const resolved = top ?? DEFAULT_MY_APPROVALS_TOP;
  if (
    !Number.isInteger(resolved) ||
    resolved < 1 ||
    resolved > MAX_MY_APPROVALS_TOP
  ) {
    throw new AzureDevOpsValidationError(
      `Invalid top value '${resolved}'. Must be an integer between 1 and ${MAX_MY_APPROVALS_TOP}.`,
    );
  }
  return resolved;
}

/**
 * Build the Azure DevOps Pipelines Approvals query URL:
 * `GET {coreBaseUrl}/{project}/_apis/pipelines/approvals?userIds={userId}&state={state}&$expand=steps&top={top}&api-version={apiVersion}`
 */
export function buildMyApprovalsRequestUrl(params: {
  readonly coreBaseUrl: string;
  readonly projectId: string;
  readonly userId: string;
  readonly state: MyApprovalState;
  readonly top?: number;
  readonly apiVersion: string;
}): string {
  const baseUrl = params.coreBaseUrl.trim().replace(/\/+$/, '');
  const projectId = params.projectId.trim();
  const userId = params.userId.trim();
  const apiVersion = params.apiVersion.trim();
  if (!baseUrl || !projectId || !userId || !apiVersion) {
    throw new AzureDevOpsValidationError(
      'coreBaseUrl, projectId, userId, and apiVersion are required to build approvals request URL',
    );
  }
  const top = validateMyApprovalsTop(params.top);
  const query = [
    `userIds=${encodeURIComponent(userId)}`,
    `state=${encodeURIComponent(params.state)}`,
    '$expand=steps',
    `top=${top}`,
    `api-version=${encodeURIComponent(apiVersion)}`,
  ].join('&');

  return `${baseUrl}/${encodeURIComponent(projectId)}/_apis/pipelines/approvals?${query}`;
}

/**
 * Normalize, filter by `state`, deterministically order oldest-first by
 * `createdOn` (tie-break by `id` ascending), and slice pipeline approvals.
 */
export function normalizeMyApprovals(
  rawPayload: unknown,
  options: {
    readonly currentUserId: string;
    readonly userDisplayName?: string;
    readonly projectId: string;
    readonly state: MyApprovalState;
    readonly top?: number;
  },
): ListMyPendingApprovalsResult {
  const userId = options.currentUserId.trim();
  if (!userId) {
    throw new AzureDevOpsValidationError('currentUserId must not be empty');
  }
  const top = validateMyApprovalsTop(options.top);
  const normalizedUserId = userId.toLowerCase();
  const expectedStateLower =
    options.state === 'all' ? undefined : options.state.toLowerCase();

  const rawList: unknown[] = Array.isArray(rawPayload)
    ? rawPayload
    : isRecord(rawPayload) && Array.isArray(rawPayload.value)
      ? rawPayload.value
      : [];

  const summaries: MyApprovalSummary[] = [];
  for (const entry of rawList) {
    if (!isRecord(entry)) {
      continue;
    }
    const id = asNonEmptyString(entry.id);
    if (!id) {
      continue;
    }
    const status = asNonEmptyString(entry.status) ?? 'unknown';
    if (
      expectedStateLower !== undefined &&
      status.toLowerCase() !== expectedStateLower
    ) {
      continue;
    }

    const createdOn = toIsoDate(entry.createdOn);
    const lastModifiedOn = toIsoDate(entry.lastModifiedOn);
    const minRequiredApprovers = asFiniteInt(entry.minRequiredApprovers);
    const executionOrder = asNonEmptyString(entry.executionOrder);
    const instructions = asNonEmptyString(entry.instructions);
    const pipeline = summarizePipeline(entry.pipeline);
    const { steps, myStepStatus } = normalizeSteps(
      entry.steps,
      normalizedUserId,
    );
    const url = extractApprovalUrl(entry);

    summaries.push({
      id,
      status,
      ...(createdOn !== undefined ? { createdOn } : {}),
      ...(lastModifiedOn !== undefined ? { lastModifiedOn } : {}),
      ...(minRequiredApprovers !== undefined ? { minRequiredApprovers } : {}),
      ...(executionOrder !== undefined ? { executionOrder } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
      ...(pipeline !== undefined ? { pipeline } : {}),
      steps,
      ...(myStepStatus !== undefined ? { myStepStatus } : {}),
      ...(url !== undefined ? { url } : {}),
    });
  }

  summaries.sort((a, b) => {
    const aMs = parseAscendingMs(a.createdOn);
    const bMs = parseAscendingMs(b.createdOn);
    if (aMs !== bMs) {
      return aMs - bMs;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const totalCount = summaries.length;
  const sliced = summaries.slice(0, top);
  const userDisplayName = asNonEmptyString(options.userDisplayName);

  return {
    userId,
    ...(userDisplayName !== undefined ? { userDisplayName } : {}),
    projectId: options.projectId,
    state: options.state,
    count: sliced.length,
    totalCount,
    hasMore: sliced.length < totalCount,
    approvals: sliced,
  };
}
