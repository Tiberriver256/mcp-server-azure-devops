import type { GitPullRequestStatus } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type { PolicyEvaluationRecord } from 'azure-devops-node-api/interfaces/PolicyInterfaces.js';

export interface PipelineReference {
  pipelineId?: number;
  definitionId?: number;
  runId?: number;
  buildId?: number;
  displayName?: string;
  targetUrl?: string;
}

export interface PullRequestStatusCheck {
  id?: number;
  state: string;
  description?: string;
  context?: {
    name?: string;
    genre?: string;
  };
  createdDate?: string;
  updatedDate?: string;
  targetUrl?: string;
  pipeline?: PipelineReference;
}

export interface PullRequestPolicyCheck {
  evaluationId?: string;
  status: string;
  isBlocking?: boolean;
  isEnabled?: boolean;
  configurationId?: number;
  configurationRevision?: number;
  configurationTypeId?: string;
  configurationTypeDisplayName?: string;
  displayName?: string;
  startedDate?: string;
  completedDate?: string;
  message?: string;
  targetUrl?: string;
  pipeline?: PipelineReference;
}

export interface PullRequestChecksResult {
  statuses: PullRequestStatusCheck[];
  policyEvaluations: PullRequestPolicyCheck[];
}

const GIT_STATUS_STATE = {
  NotSet: 0,
  Pending: 1,
  Succeeded: 2,
  Failed: 3,
  Error: 4,
  NotApplicable: 5,
  PartiallySucceeded: 6,
} as const;

const POLICY_EVALUATION_STATUS = {
  Queued: 0,
  Running: 1,
  Approved: 2,
  Rejected: 3,
  NotApplicable: 4,
  Broken: 5,
} as const;

export const buildPolicyArtifactId = (
  projectId: string,
  pullRequestId: number,
): string => `vstfs:///CodeReview/CodeReviewId/${projectId}/${pullRequestId}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const getRecordProperty = (
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined => {
  const val = record[key];
  return isRecord(val) ? val : undefined;
};

export const toEnumMap = (
  enumObj: Record<string, string | number>,
): Record<number, string> => {
  const map: Record<number, string> = {};
  for (const [key, val] of Object.entries(enumObj)) {
    if (typeof val === 'number') {
      map[val] = key;
    }
  }
  return map;
};

const gitStatusStateMap = toEnumMap(GIT_STATUS_STATE);
const policyStatusMap = toEnumMap(POLICY_EVALUATION_STATUS);

export const formatEnumValue = (
  value: number | undefined,
  map: Record<number, string>,
): string => {
  if (typeof value === 'number' && map[value]) {
    const name = map[value];
    return name.charAt(0).toLowerCase() + name.slice(1);
  }
  return 'unknown';
};

const toIsoString = (date: Date | undefined): string | undefined =>
  date ? date.toISOString() : undefined;

const extractString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

export const parseNumeric = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) ? numeric : undefined;
  }
  return undefined;
};

export const parseIdFromUri = (uri?: string): number | undefined => {
  if (!uri) {
    return undefined;
  }
  const match = uri.match(/(\d+)(?!.*\d)/);
  if (!match) {
    return undefined;
  }
  const id = Number(match[1]);
  return Number.isFinite(id) ? id : undefined;
};

export const parsePipelineReferenceFromUrl = (
  targetUrl?: string,
): PipelineReference | undefined => {
  if (!targetUrl) {
    return undefined;
  }

  try {
    const url = new URL(targetUrl);
    const result: PipelineReference = { targetUrl };

    const setParam = (param: string, setter: (value: number) => void) => {
      const raw = url.searchParams.get(param);
      const numeric = parseNumeric(raw);
      if (numeric !== undefined) {
        setter(numeric);
      }
    };

    setParam('pipelineId', (value) => {
      result.pipelineId = value;
    });
    setParam('definitionId', (value) => {
      result.definitionId = value;
    });
    setParam('buildDefinitionId', (value) => {
      result.definitionId = result.definitionId ?? value;
    });
    setParam('runId', (value) => {
      result.runId = value;
    });
    setParam('buildId', (value) => {
      result.buildId = value;
      result.runId = result.runId ?? value;
    });

    const segments = url.pathname.split('/').filter(Boolean);

    const pipelinesIndex = segments.lastIndexOf('pipelines');
    if (pipelinesIndex !== -1 && pipelinesIndex + 1 < segments.length) {
      const pipelineCandidate = parseNumeric(segments[pipelinesIndex + 1]);
      if (pipelineCandidate !== undefined) {
        result.pipelineId = result.pipelineId ?? pipelineCandidate;
      }
    }

    const runsIndex = segments.lastIndexOf('runs');
    if (runsIndex !== -1 && runsIndex + 1 < segments.length) {
      const runCandidate = parseNumeric(segments[runsIndex + 1]);
      if (runCandidate !== undefined) {
        result.runId = result.runId ?? runCandidate;
      }

      if (runsIndex > 0) {
        const preceding = segments[runsIndex - 1];
        const pipelineCandidate = parseNumeric(preceding);
        if (pipelineCandidate !== undefined) {
          result.pipelineId = result.pipelineId ?? pipelineCandidate;
        }
      }
    }

    const buildMatch = url.pathname.match(/\/build\/(?:definition\/)?(\d+)/i);
    if (!result.definitionId && buildMatch) {
      const id = parseNumeric(buildMatch[1]);
      if (id !== undefined) {
        result.definitionId = id;
      }
    }

    const buildUriMatch = url.pathname.match(/\/Build\/Build\/(\d+)/i);
    if (buildUriMatch) {
      const buildId = parseNumeric(buildUriMatch[1]);
      if (buildId !== undefined) {
        result.buildId = result.buildId ?? buildId;
        result.runId = result.runId ?? buildId;
      }
    }

    return result;
  } catch {
    return { targetUrl };
  }
};

export const extractPipelineReferenceFromObject = (
  value: unknown,
): PipelineReference | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }

  const object = value;
  const candidate: PipelineReference = {};

  const pipelineId = parseNumeric(
    object['pipelineId'] ?? getRecordProperty(object, 'pipeline')?.['id'],
  );
  if (pipelineId !== undefined) {
    candidate.pipelineId = pipelineId;
  }

  const definitionId = parseNumeric(
    object['definitionId'] ??
      object['buildDefinitionId'] ??
      object['pipelineDefinitionId'] ??
      getRecordProperty(object, 'definition')?.['id'],
  );
  if (definitionId !== undefined) {
    candidate.definitionId = definitionId;
  }

  const runId = parseNumeric(
    object['runId'] ??
      object['buildId'] ??
      object['stageRunId'] ??
      object['jobRunId'] ??
      object['planId'],
  );
  if (runId !== undefined) {
    candidate.runId = runId;
  }

  const buildId = parseNumeric(
    object['buildId'] ??
      getRecordProperty(object, 'build')?.['id'] ??
      parseIdFromUri(extractString(object['buildUri'])) ??
      parseIdFromUri(extractString(object['uri'])),
  );
  if (buildId !== undefined) {
    candidate.buildId = candidate.buildId ?? buildId;
    if (candidate.runId === undefined) {
      candidate.runId = buildId;
    }
  }

  const displayName =
    extractString(object['displayName']) ?? extractString(object['name']);
  if (displayName) {
    candidate.displayName = displayName;
  }

  const targetUrl =
    extractString(object['targetUrl']) ??
    extractString(object['url']) ??
    extractString(object['href']);

  return mergePipelineReferences(
    candidate,
    parsePipelineReferenceFromUrl(targetUrl),
  );
};

function applyPipelineReferenceField<K extends keyof PipelineReference>(
  merged: PipelineReference,
  ref: PipelineReference,
  key: K,
): boolean {
  const value = ref[key];
  if (value !== undefined && merged[key] === undefined) {
    merged[key] = value;
    return true;
  }
  return false;
}

export const mergePipelineReferences = (
  ...refs: Array<PipelineReference | undefined>
): PipelineReference | undefined => {
  const merged: PipelineReference = {};
  let hasValue = false;

  for (const ref of refs) {
    if (!ref) {
      continue;
    }

    hasValue =
      applyPipelineReferenceField(merged, ref, 'pipelineId') || hasValue;
    hasValue =
      applyPipelineReferenceField(merged, ref, 'definitionId') || hasValue;
    hasValue = applyPipelineReferenceField(merged, ref, 'runId') || hasValue;
    hasValue = applyPipelineReferenceField(merged, ref, 'buildId') || hasValue;
    hasValue =
      applyPipelineReferenceField(merged, ref, 'displayName') || hasValue;
    hasValue =
      applyPipelineReferenceField(merged, ref, 'targetUrl') || hasValue;
  }

  return hasValue ? merged : undefined;
};

export const mapStatusRecord = (
  status: GitPullRequestStatus,
): PullRequestStatusCheck => {
  const pipeline = mergePipelineReferences(
    parsePipelineReferenceFromUrl(status.targetUrl),
    extractPipelineReferenceFromObject(status.context),
    extractPipelineReferenceFromObject(status.properties),
  );

  const createdDate = toIsoString(status.creationDate);
  const updatedDate = toIsoString(status.updatedDate);
  const targetUrl = status.targetUrl ?? pipeline?.targetUrl;

  return {
    ...(status.id !== undefined ? { id: status.id } : {}),
    state: formatEnumValue(status.state, gitStatusStateMap),
    ...(status.description !== undefined
      ? { description: status.description }
      : {}),
    context: {
      ...(status.context?.name !== undefined
        ? { name: status.context.name }
        : {}),
      ...(status.context?.genre !== undefined
        ? { genre: status.context.genre }
        : {}),
    },
    ...(createdDate !== undefined ? { createdDate } : {}),
    ...(updatedDate !== undefined ? { updatedDate } : {}),
    ...(targetUrl !== undefined ? { targetUrl } : {}),
    ...(pipeline !== undefined ? { pipeline } : {}),
  };
};

export const mapEvaluationRecord = (
  evaluation: PolicyEvaluationRecord,
): PullRequestPolicyCheck => {
  const rawSettings: unknown = evaluation.configuration?.settings;
  const settings: Record<string, unknown> = isRecord(rawSettings)
    ? rawSettings
    : {};
  const rawContext: unknown = evaluation.context;
  const context: Record<string, unknown> = isRecord(rawContext)
    ? rawContext
    : {};

  const pipeline = mergePipelineReferences(
    extractPipelineReferenceFromObject(settings),
    extractPipelineReferenceFromObject(context),
    parsePipelineReferenceFromUrl(
      extractString(settings['targetUrl']) ??
        extractString(context['targetUrl']),
    ),
  );

  const displayName =
    extractString(settings['displayName']) ??
    extractString(context['displayName']) ??
    evaluation.configuration?.type?.displayName;

  const targetUrl =
    pipeline?.targetUrl ??
    extractString(context['targetUrl']) ??
    extractString(settings['targetUrl']);

  const startedDate = toIsoString(evaluation.startedDate);
  const completedDate = toIsoString(evaluation.completedDate);
  const message =
    extractString(context['message']) ?? extractString(settings['message']);

  return {
    ...(evaluation.evaluationId !== undefined
      ? { evaluationId: evaluation.evaluationId }
      : {}),
    status: formatEnumValue(evaluation.status, policyStatusMap),
    ...(evaluation.configuration?.isBlocking !== undefined
      ? { isBlocking: evaluation.configuration.isBlocking }
      : {}),
    ...(evaluation.configuration?.isEnabled !== undefined
      ? { isEnabled: evaluation.configuration.isEnabled }
      : {}),
    ...(evaluation.configuration?.id !== undefined
      ? { configurationId: evaluation.configuration.id }
      : {}),
    ...(evaluation.configuration?.revision !== undefined
      ? { configurationRevision: evaluation.configuration.revision }
      : {}),
    ...(evaluation.configuration?.type?.id !== undefined
      ? { configurationTypeId: evaluation.configuration.type.id }
      : {}),
    ...(evaluation.configuration?.type?.displayName !== undefined
      ? {
          configurationTypeDisplayName:
            evaluation.configuration.type.displayName,
        }
      : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(startedDate !== undefined ? { startedDate } : {}),
    ...(completedDate !== undefined ? { completedDate } : {}),
    ...(message !== undefined ? { message } : {}),
    ...(targetUrl !== undefined ? { targetUrl } : {}),
    ...(pipeline !== undefined ? { pipeline } : {}),
  };
};
