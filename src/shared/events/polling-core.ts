import { createHash } from 'node:crypto';
import { truncateEventText } from './catalog.ts';
import type { EventOccurrence } from './catalog.ts';
import type { ParsedEventResourceUri } from './event-uri.ts';

export const MIN_POLL_INTERVAL_MS = 10_000;
export const DEFAULT_POLL_INTERVAL_MS = 30_000;
export const MAX_BACKOFF_MS = 300_000;

const MAX_VALID_DATE_MS = 8_640_000_000_000_000;

export type WatchableEventResourceUri = Exclude<
  ParsedEventResourceUri,
  { readonly kind: 'feed' }
>;

export type PollingArea = 'wit' | 'git' | 'build';

export interface PollingAreaTarget {
  readonly area: PollingArea;
  readonly locationId: string;
  readonly resourceName: string;
}

export const POLLING_AREA_TARGETS: Record<
  WatchableEventResourceUri['kind'],
  PollingAreaTarget
> = {
  'work-item': {
    area: 'wit',
    locationId: '72c7ddf8-2cdc-4f60-90cd-ab71c14a399b',
    resourceName: 'workItems',
  },
  'pull-request': {
    area: 'git',
    locationId: '01a46dea-7d46-4d40-bc84-319e7c260d99',
    resourceName: 'pullRequests',
  },
  pipeline: {
    area: 'build',
    locationId: '0cd358e1-9217-4d94-8269-1c1ee6f93dcf',
    resourceName: 'builds',
  },
};

export interface WorkItemSnapshot {
  readonly kind: 'work-item';
  readonly rev?: number | undefined;
  readonly state?: string | undefined;
  readonly title?: string | undefined;
  readonly workItemType?: string | undefined;
  readonly areaPath?: string | undefined;
  readonly assignedTo?: string | undefined;
  readonly changedDate?: string | undefined;
  readonly commentCount?: number | undefined;
  readonly url?: string | undefined;
}

export interface PullRequestSnapshot {
  readonly kind: 'pull-request';
  readonly title?: string | undefined;
  readonly status?: string | undefined;
  readonly mergeStatus?: string | undefined;
  readonly isDraft?: boolean | undefined;
  readonly lastCommitId?: string | undefined;
  readonly commentCount: number;
  readonly votesKey: string;
  readonly statusesKey: string;
  readonly overallCheckState: string;
  readonly failedChecks: readonly string[];
  readonly repository?: string | undefined;
  readonly repositoryId?: string | undefined;
  readonly url?: string | undefined;
}

export interface PipelineStageSummary {
  readonly key: string;
  readonly name: string;
  readonly state: string;
  readonly result: string;
}

export interface PipelineRunSnapshot {
  readonly kind: 'pipeline';
  readonly state: string;
  readonly result?: string | undefined;
  readonly pipelineId?: number | undefined;
  readonly pipelineName?: string | undefined;
  readonly buildNumber?: string | undefined;
  readonly sourceBranch?: string | undefined;
  readonly stagesKey: string;
  readonly stages: readonly PipelineStageSummary[];
  readonly url?: string | undefined;
}

export type ResourceSnapshot =
  | WorkItemSnapshot
  | PullRequestSnapshot
  | PipelineRunSnapshot;

export interface PollingHydrationState {
  readonly prThreadsHydrated: boolean;
  readonly prStatusesHydrated: boolean;
  readonly pipelineTimelineHydrated: boolean;
}

export interface PollingState {
  readonly baseline: ResourceSnapshot | null;
  readonly hydration: PollingHydrationState;
}

export type SubresourceFetchOutcome =
  | { readonly status: 'ok'; readonly data: unknown }
  | { readonly status: 'failed' };

export interface SubresourceFetchOutcomes {
  readonly threads?: SubresourceFetchOutcome;
  readonly statuses?: SubresourceFetchOutcome;
  readonly timeline?: SubresourceFetchOutcome;
}

export interface PrimaryPollRequestPlan {
  readonly target: PollingAreaTarget;
  readonly url: string;
  readonly context: string;
}

export interface SubresourcePollRequestPlan {
  readonly threadsUrl?: string;
  readonly statusesUrl?: string;
  readonly timelineUrl?: string;
}

export interface BuildResourceSnapshotInput {
  readonly parsedUri: WatchableEventResourceUri;
  readonly primaryData: unknown;
  readonly subresources?: SubresourceFetchOutcomes;
  readonly previousState: PollingState;
}

export interface BuildResourceSnapshotResult {
  readonly snapshot: ResourceSnapshot;
  readonly nextHydration: PollingHydrationState;
}

export interface AdvancePollingStateInput {
  readonly parsedUri: WatchableEventResourceUri;
  readonly isBaseline: boolean;
  readonly snapshot: ResourceSnapshot;
  readonly nextHydration: PollingHydrationState;
  readonly nowMs: number;
}

export interface AdvancePollingStateResult {
  readonly nextState: PollingState;
  readonly events: readonly EventOccurrence[];
}

export function createInitialPollingState(): PollingState {
  return {
    baseline: null,
    hydration: {
      prThreadsHydrated: false,
      prStatusesHydrated: false,
      pipelineTimelineHydrated: false,
    },
  };
}

/**
 * Clamp poll interval to the Poka-Yoke minimum floor (`>= 10_000 ms`, default `30_000 ms`).
 */
export function clampPollIntervalMs(pollIntervalMs?: number): number {
  if (pollIntervalMs === undefined || !Number.isFinite(pollIntervalMs)) {
    return DEFAULT_POLL_INTERVAL_MS;
  }
  return Math.max(MIN_POLL_INTERVAL_MS, Math.trunc(pollIntervalMs));
}

/**
 * Compute bounded rate-limit backoff delay from `resetAtMs`, guarding non-finite timestamps.
 */
export function computeRateLimitBackoffMs(
  resetAtMs: number,
  nowMs: number,
  baseIntervalMs: number,
): number {
  const safeBase = Number.isFinite(baseIntervalMs)
    ? baseIntervalMs
    : DEFAULT_POLL_INTERVAL_MS;
  const rawDelta =
    Number.isFinite(resetAtMs) && Number.isFinite(nowMs)
      ? resetAtMs - nowMs
      : MAX_BACKOFF_MS;
  return Math.min(MAX_BACKOFF_MS, Math.max(safeBase, rawDelta));
}

/**
 * Clamp a scheduled timer delay so non-finite values fall back to `baseIntervalMs`
 * and finite values never dip below `baseIntervalMs`.
 */
export function clampScheduledDelayMs(
  delayMs: number,
  baseIntervalMs: number,
): number {
  const safeBase = Number.isFinite(baseIntervalMs)
    ? baseIntervalMs
    : DEFAULT_POLL_INTERVAL_MS;
  const finiteDelay = Number.isFinite(delayMs) ? delayMs : safeBase;
  return Math.max(safeBase, finiteDelay);
}

/**
 * Build the primary REST endpoint request plan for a watchable event resource URI.
 */
export function planPrimaryPollRequest(
  parsedUri: WatchableEventResourceUri,
  coreBaseUrl: string,
): PrimaryPollRequestPlan {
  const encodedProject = encodeURIComponent(parsedUri.project);
  const target = POLLING_AREA_TARGETS[parsedUri.kind];

  switch (parsedUri.kind) {
    case 'work-item':
      return {
        target,
        url: `${coreBaseUrl}/${encodedProject}/_apis/wit/workitems/${parsedUri.workItemId}`,
        context: `poll work item ${parsedUri.workItemId}`,
      };
    case 'pull-request':
      return {
        target,
        url: `${coreBaseUrl}/${encodedProject}/_apis/git/pullrequests/${parsedUri.pullRequestId}`,
        context: `poll pull request ${parsedUri.pullRequestId}`,
      };
    case 'pipeline':
      return {
        target,
        url: `${coreBaseUrl}/${encodedProject}/_apis/build/builds/${parsedUri.runId}`,
        context: `poll pipeline run ${parsedUri.runId}`,
      };
  }
}

/**
 * Determine which follow-up subresource endpoints (`/threads`, `/statuses`, `/timeline`)
 * must be fetched when not already present inline on the primary payload.
 */
export function planSubresourcePollRequests(
  parsedUri: WatchableEventResourceUri,
  coreBaseUrl: string,
  primaryData: unknown,
): SubresourcePollRequestPlan {
  const encodedProject = encodeURIComponent(parsedUri.project);

  switch (parsedUri.kind) {
    case 'work-item':
      return {};
    case 'pull-request': {
      const prData = asRecord(primaryData) ?? {};
      const repoRec = asRecord(prData['repository']);
      const repoId = asString(repoRec?.['id']);
      if (!repoId) {
        return {};
      }
      const prSubresourceBase = `${coreBaseUrl}/${encodedProject}/_apis/git/repositories/${encodeURIComponent(repoId)}/pullRequests/${parsedUri.pullRequestId}`;
      return {
        ...(!Array.isArray(prData['threads'])
          ? { threadsUrl: `${prSubresourceBase}/threads` }
          : {}),
        ...(!Array.isArray(prData['statuses'])
          ? { statusesUrl: `${prSubresourceBase}/statuses` }
          : {}),
      };
    }
    case 'pipeline': {
      const buildData = asRecord(primaryData) ?? {};
      const stages = buildData['stages'];
      if (Array.isArray(stages) || isRecord(stages)) {
        return {};
      }
      return {
        timelineUrl: `${coreBaseUrl}/${encodedProject}/_apis/build/builds/${parsedUri.runId}/timeline`,
      };
    }
  }
}

/**
 * Build a normalized resource snapshot and updated hydration flags from primary and
 * subresource payloads, preserving prior subresource fields on transient failures.
 */
export function buildResourceSnapshot(
  input: BuildResourceSnapshotInput,
): BuildResourceSnapshotResult {
  const { parsedUri, primaryData, subresources, previousState } = input;

  switch (parsedUri.kind) {
    case 'work-item':
      return {
        snapshot: extractWorkItemSnapshot(primaryData),
        nextHydration: previousState.hydration,
      };
    case 'pull-request': {
      const prData = asRecord(primaryData) ?? {};

      let threads: unknown = prData['threads'];
      let threadsFailed = false;
      let prThreadsHydrated = previousState.hydration.prThreadsHydrated;
      if (Array.isArray(threads)) {
        prThreadsHydrated = true;
      } else if (subresources?.threads) {
        if (subresources.threads.status === 'ok') {
          const threadsRec = asRecord(subresources.threads.data);
          if (Array.isArray(threadsRec?.['value'])) {
            threads = threadsRec['value'];
          } else if (Array.isArray(subresources.threads.data)) {
            threads = subresources.threads.data;
          }
          prThreadsHydrated = true;
        } else {
          threadsFailed = true;
        }
      }

      let statuses: unknown = prData['statuses'];
      let statusesFailed = false;
      let prStatusesHydrated = previousState.hydration.prStatusesHydrated;
      if (Array.isArray(statuses)) {
        prStatusesHydrated = true;
      } else if (subresources?.statuses) {
        if (subresources.statuses.status === 'ok') {
          const statusesRec = asRecord(subresources.statuses.data);
          if (Array.isArray(statusesRec?.['value'])) {
            statuses = statusesRec['value'];
          } else if (Array.isArray(subresources.statuses.data)) {
            statuses = subresources.statuses.data;
          }
          prStatusesHydrated = true;
        } else {
          statusesFailed = true;
        }
      }

      const rawSnapshot = extractPullRequestSnapshot({
        ...prData,
        ...(threads !== undefined ? { threads } : {}),
        ...(statuses !== undefined ? { statuses } : {}),
      });

      const prevPr =
        previousState.baseline?.kind === 'pull-request'
          ? previousState.baseline
          : null;
      const snapshot: PullRequestSnapshot =
        prevPr && (threadsFailed || statusesFailed)
          ? {
              ...rawSnapshot,
              ...(threadsFailed ? { commentCount: prevPr.commentCount } : {}),
              ...(statusesFailed
                ? {
                    statusesKey: prevPr.statusesKey,
                    overallCheckState: prevPr.overallCheckState,
                    failedChecks: prevPr.failedChecks,
                  }
                : {}),
            }
          : rawSnapshot;

      return {
        snapshot,
        nextHydration: {
          prThreadsHydrated,
          prStatusesHydrated,
          pipelineTimelineHydrated:
            previousState.hydration.pipelineTimelineHydrated,
        },
      };
    }
    case 'pipeline': {
      const buildData = asRecord(primaryData) ?? {};

      let stages: unknown = buildData['stages'];
      let timelineFailed = false;
      let pipelineTimelineHydrated =
        previousState.hydration.pipelineTimelineHydrated;
      if (Array.isArray(stages) || isRecord(stages)) {
        pipelineTimelineHydrated = true;
      } else if (subresources?.timeline) {
        if (subresources.timeline.status === 'ok') {
          const timelineRec = asRecord(subresources.timeline.data);
          const records = Array.isArray(timelineRec?.['records'])
            ? timelineRec['records']
            : [];
          stages = records
            .filter((r) => {
              const rec = asRecord(r);
              return (
                typeof rec?.['type'] === 'string' &&
                rec['type'].toLowerCase() === 'stage'
              );
            })
            .map((r) => {
              const rec = asRecord(r) ?? {};
              return {
                id: asString(rec['id']),
                name: asString(rec['name']),
                state: asString(rec['state']),
                result: asString(rec['result']),
              };
            });
          pipelineTimelineHydrated = true;
        } else {
          timelineFailed = true;
        }
      }

      const rawSnapshot = extractPipelineRunSnapshot({
        ...buildData,
        ...(stages !== undefined ? { stages } : {}),
      });

      const prevPipeline =
        previousState.baseline?.kind === 'pipeline'
          ? previousState.baseline
          : null;
      const snapshot: PipelineRunSnapshot =
        prevPipeline && timelineFailed
          ? {
              ...rawSnapshot,
              stagesKey: prevPipeline.stagesKey,
              stages: prevPipeline.stages,
            }
          : rawSnapshot;

      return {
        snapshot,
        nextHydration: {
          prThreadsHydrated: previousState.hydration.prThreadsHydrated,
          prStatusesHydrated: previousState.hydration.prStatusesHydrated,
          pipelineTimelineHydrated,
        },
      };
    }
  }
}

/**
 * Advance polling state with a newly built snapshot and compute any canonical events.
 * Uses pre-fetch `state.hydration` when diffing so recovery from a baseline subresource
 * failure emits zero spurious events.
 */
export function advancePollingState(
  state: PollingState,
  input: AdvancePollingStateInput,
): AdvancePollingStateResult {
  const nextState: PollingState = {
    baseline: input.snapshot,
    hydration: input.nextHydration,
  };

  if (state.baseline === null || input.isBaseline) {
    return { nextState, events: [] };
  }

  const events = diffSnapshots(
    input.parsedUri,
    state.baseline,
    input.snapshot,
    state.hydration,
    input.nowMs,
  );
  return { nextState, events };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function extractIdentityName(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  const rec = asRecord(value);
  return asString(rec?.['displayName']) ?? asString(rec?.['uniqueName']);
}

function deterministicEventId(
  prefix: string,
  parts: readonly unknown[],
): string {
  const hash = createHash('sha256')
    .update(JSON.stringify(parts))
    .digest('hex')
    .slice(0, 24);
  return `${prefix}-${hash}`;
}

function stripUndefined(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function formatEventTimestamp(nowMs: number): string {
  const safeNowMs =
    Number.isFinite(nowMs) && Math.abs(nowMs) <= MAX_VALID_DATE_MS ? nowMs : 0;
  return new Date(safeNowMs).toISOString();
}

function extractWorkItemSnapshot(raw: unknown): WorkItemSnapshot {
  const rec = asRecord(raw) ?? {};
  const fields = asRecord(rec['fields']) ?? {};
  return {
    kind: 'work-item',
    rev: asNumber(rec['rev']),
    state: asString(fields['System.State']),
    title: asString(fields['System.Title']),
    workItemType: asString(fields['System.WorkItemType']),
    areaPath: asString(fields['System.AreaPath']),
    assignedTo: extractIdentityName(fields['System.AssignedTo']),
    changedDate: asString(fields['System.ChangedDate']),
    commentCount: asNumber(fields['System.CommentCount']),
    url: asString(rec['url']),
  };
}

function extractPullRequestSnapshot(raw: unknown): PullRequestSnapshot {
  const pr = asRecord(raw) ?? {};
  const repo = asRecord(pr['repository']);
  const lastMergeSourceCommit = asRecord(pr['lastMergeSourceCommit']);

  const threads = Array.isArray(pr['threads']) ? pr['threads'] : [];
  let commentCount = 0;
  for (const thread of threads) {
    const threadRec = asRecord(thread);
    const comments = Array.isArray(threadRec?.['comments'])
      ? threadRec['comments']
      : [];
    commentCount += comments.length;
  }

  const reviewers = Array.isArray(pr['reviewers']) ? pr['reviewers'] : [];
  const votesKey = reviewers
    .map((rev) => {
      const r = asRecord(rev);
      const id =
        asString(r?.['id']) ??
        asString(r?.['uniqueName']) ??
        asString(r?.['displayName']) ??
        '';
      const vote = asNumber(r?.['vote']) ?? 0;
      return `${id}:${vote}`;
    })
    .sort()
    .join(',');

  const statuses = Array.isArray(pr['statuses']) ? pr['statuses'] : [];
  const failedChecks: string[] = [];
  let hasPending = false;
  let hasSucceeded = false;
  const statusEntries: string[] = [];

  for (const st of statuses) {
    const s = asRecord(st);
    const state = (asString(s?.['state']) ?? 'unknown').toLowerCase();
    const ctxRec = asRecord(s?.['context']);
    const name =
      asString(ctxRec?.['name']) ??
      asString(s?.['description']) ??
      String(s?.['id'] ?? '');
    statusEntries.push(`${name}:${state}`);
    if (state === 'failed' || state === 'error') {
      failedChecks.push(name);
    } else if (state === 'pending') {
      hasPending = true;
    } else if (state === 'succeeded') {
      hasSucceeded = true;
    }
  }
  statusEntries.sort();

  const overallCheckState =
    failedChecks.length > 0
      ? 'failed'
      : hasPending
        ? 'pending'
        : hasSucceeded
          ? 'succeeded'
          : 'none';

  return {
    kind: 'pull-request',
    title: asString(pr['title']),
    status: asString(pr['status']),
    mergeStatus: asString(pr['mergeStatus']),
    isDraft: typeof pr['isDraft'] === 'boolean' ? pr['isDraft'] : undefined,
    lastCommitId: asString(lastMergeSourceCommit?.['commitId']),
    commentCount,
    votesKey,
    statusesKey: statusEntries.join(','),
    overallCheckState,
    failedChecks,
    repository: asString(repo?.['name']),
    repositoryId: asString(repo?.['id']),
    url: asString(pr['url']),
  };
}

function extractPipelineRunSnapshot(raw: unknown): PipelineRunSnapshot {
  const build = asRecord(raw) ?? {};
  const definition = asRecord(build['definition']);
  const pipeline = asRecord(build['pipeline']);

  const stageSummaries: PipelineStageSummary[] = [];
  if (Array.isArray(build['stages'])) {
    for (let i = 0; i < build['stages'].length; i += 1) {
      const s = asRecord(build['stages'][i]);
      if (!s) {
        continue;
      }
      const id = asString(s['id']);
      const name = asString(s['name']) ?? id ?? `stage-${i}`;
      const key = id ?? name;
      stageSummaries.push({
        key,
        name,
        state: asString(s['state']) ?? '',
        result: asString(s['result']) ?? '',
      });
    }
  } else {
    const stages = asRecord(build['stages']);
    if (stages) {
      for (const [k, v] of Object.entries(stages)) {
        const s = asRecord(v);
        stageSummaries.push({
          key: k,
          name: asString(s?.['name']) ?? k,
          state: asString(s?.['state']) ?? '',
          result: asString(s?.['result']) ?? '',
        });
      }
    }
  }

  const stagesKey = stageSummaries
    .map((s) => `${s.key}:${s.state}:${s.result}`)
    .sort()
    .join(',');

  return {
    kind: 'pipeline',
    state: asString(build['status']) ?? asString(build['state']) ?? 'unknown',
    result: asString(build['result']),
    pipelineId: asNumber(definition?.['id']) ?? asNumber(pipeline?.['id']),
    pipelineName:
      asString(definition?.['name']) ?? asString(pipeline?.['name']),
    buildNumber: asString(build['buildNumber']) ?? asString(build['name']),
    sourceBranch: asString(build['sourceBranch']),
    stagesKey,
    stages: stageSummaries,
    url: asString(build['url']),
  };
}

function diffSnapshots(
  parsedUri: WatchableEventResourceUri,
  previous: ResourceSnapshot,
  current: ResourceSnapshot,
  hydration: PollingHydrationState,
  nowMs: number,
): EventOccurrence[] {
  const timestamp = formatEventTimestamp(nowMs);
  const organization = parsedUri.organization;
  const project = parsedUri.project;

  if (
    parsedUri.kind === 'work-item' &&
    previous.kind === 'work-item' &&
    current.kind === 'work-item'
  ) {
    const changed =
      previous.rev !== current.rev ||
      previous.state !== current.state ||
      previous.title !== current.title ||
      previous.assignedTo !== current.assignedTo ||
      previous.commentCount !== current.commentCount ||
      previous.changedDate !== current.changedDate;

    if (!changed) {
      return [];
    }

    const workItemId = parsedUri.workItemId;
    return [
      {
        eventId: deterministicEventId('poll-wi', [
          organization,
          project,
          workItemId,
          current.rev,
          current.state,
          current.title,
          current.assignedTo,
          current.commentCount,
          current.changedDate,
        ]),
        name: 'ado.work_item.updated',
        timestamp,
        data: stripUndefined({
          organization,
          project,
          workItemId,
          rev: current.rev,
          eventAction: 'updated',
          workItemType: current.workItemType,
          areaPath: current.areaPath,
          state: current.state,
          previousState:
            previous.state !== current.state ? previous.state : undefined,
          assignedTo: current.assignedTo,
          title: truncateEventText(current.title),
          url: current.url,
        }),
      },
    ];
  }

  if (
    parsedUri.kind === 'pull-request' &&
    previous.kind === 'pull-request' &&
    current.kind === 'pull-request'
  ) {
    const pullRequestId = parsedUri.pullRequestId;
    const events: EventOccurrence[] = [];

    const corePrChanged =
      previous.title !== current.title ||
      previous.status !== current.status ||
      previous.mergeStatus !== current.mergeStatus ||
      previous.isDraft !== current.isDraft ||
      previous.lastCommitId !== current.lastCommitId ||
      previous.votesKey !== current.votesKey;
    const commentsChanged =
      hydration.prThreadsHydrated &&
      previous.commentCount !== current.commentCount;

    if (corePrChanged || commentsChanged) {
      const action =
        !corePrChanged && commentsChanged ? 'commented' : 'updated';
      events.push({
        eventId: deterministicEventId('poll-pr', [
          organization,
          project,
          pullRequestId,
          current.title,
          current.status,
          current.mergeStatus,
          current.isDraft,
          current.lastCommitId,
          current.commentCount,
          current.votesKey,
        ]),
        name: 'ado.pull_request.updated',
        timestamp,
        data: stripUndefined({
          organization,
          project,
          repository: current.repository,
          repositoryId: current.repositoryId,
          pullRequestId,
          action,
          status: current.status,
          mergeStatus: current.mergeStatus,
          commentCount: current.commentCount,
          lastCommitId: current.lastCommitId,
          title: truncateEventText(current.title),
          url: current.url,
        }),
      });
    }

    if (
      hydration.prStatusesHydrated &&
      previous.statusesKey !== current.statusesKey
    ) {
      events.push({
        eventId: deterministicEventId('poll-pr-checks', [
          organization,
          project,
          pullRequestId,
          current.statusesKey,
        ]),
        name: 'ado.pull_request.checks_changed',
        timestamp,
        data: stripUndefined({
          organization,
          project,
          repository: current.repository,
          repositoryId: current.repositoryId,
          pullRequestId,
          overallState: current.overallCheckState,
          failingPolicies: [],
          failedChecks: [...current.failedChecks],
          url: current.url,
        }),
      });
    }

    return events;
  }

  if (
    parsedUri.kind === 'pipeline' &&
    previous.kind === 'pipeline' &&
    current.kind === 'pipeline'
  ) {
    const stagesChanged =
      hydration.pipelineTimelineHydrated &&
      previous.stagesKey !== current.stagesKey;
    const changed =
      previous.state !== current.state ||
      previous.result !== current.result ||
      stagesChanged;

    if (!changed) {
      return [];
    }

    let changedStage: PipelineStageSummary | undefined;
    if (stagesChanged) {
      const prevByKey = new Map(previous.stages.map((s) => [s.key, s]));
      for (const st of current.stages) {
        const prev = prevByKey.get(st.key);
        if (!prev || prev.state !== st.state || prev.result !== st.result) {
          changedStage = st;
          break;
        }
      }
    }

    const runId = parsedUri.runId;
    return [
      {
        eventId: deterministicEventId('poll-run', [
          organization,
          project,
          runId,
          current.state,
          current.result,
          current.stagesKey,
        ]),
        name: 'ado.pipeline.run_state_changed',
        timestamp,
        data: stripUndefined({
          organization,
          project,
          pipelineId: current.pipelineId,
          pipelineName: current.pipelineName,
          runId,
          buildNumber: current.buildNumber,
          state: current.state,
          result: current.result ?? (changedStage?.result || undefined),
          stageName: changedStage?.name,
          sourceBranch: current.sourceBranch,
          url: current.url,
        }),
      },
    ];
  }

  return [];
}
