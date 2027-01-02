// Re-export the Pipeline interface from the Azure DevOps API
import type {
  Pipeline,
  Run,
} from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';

/**
 * Options for listing pipelines
 */
export interface ListPipelinesOptions {
  projectId: string;
  orderBy?: string | undefined;
  top?: number | undefined;
  continuationToken?: string | undefined;
}

/**
 * Options for getting a pipeline
 */
export interface GetPipelineOptions {
  projectId: string;
  organizationId?: string | undefined;
  pipelineId: number;
  pipelineVersion?: number | undefined;
}

/**
 * Options for triggering a pipeline
 */
export interface TriggerPipelineOptions {
  projectId: string;
  pipelineId: number;
  branch?: string | undefined;
  variables?:
    | Record<string, { value: string; isSecret?: boolean | undefined }>
    | undefined;
  templateParameters?: Record<string, string> | undefined;
  stagesToSkip?: string[] | undefined;
}

/**
 * Options for listing runs of a pipeline
 */
export interface ListPipelineRunsOptions {
  projectId: string;
  pipelineId: number;
  top?: number | undefined;
  continuationToken?: string | undefined;
  branch?: string | undefined;
  state?:
    | 'unknown'
    | 'notStarted'
    | 'inProgress'
    | 'completed'
    | 'canceling'
    | 'cancelling'
    | 'postponed'
    | undefined;
  result?:
    | 'unknown'
    | 'succeeded'
    | 'partiallySucceeded'
    | 'failed'
    | 'canceled'
    | 'none'
    | undefined;
  createdFrom?: string | undefined;
  createdTo?: string | undefined;
  orderBy?: 'createdDate desc' | 'createdDate asc' | undefined;
}

/**
 * Result of listing pipeline runs
 */
export interface ListPipelineRunsResult {
  runs: Run[];
  continuationToken?: string | undefined;
}

/**
 * Options for retrieving a single pipeline run
 */
export interface GetPipelineRunOptions {
  projectId: string;
  runId: number;
  pipelineId?: number | undefined;
  includeArtifactFiles?: boolean | undefined;
}

export interface PipelineArtifactItem {
  path: string;
  itemType: 'file' | 'folder';
  size?: number | undefined;
}

export interface PipelineRunArtifact {
  name: string;
  type?: string | undefined;
  source?: string | undefined;
  downloadUrl?: string | undefined;
  resourceUrl?: string | undefined;
  containerId?: number | undefined;
  rootPath?: string | undefined;
  signedContentUrl?: string | undefined;
  /** Sorted list of files/folders discovered inside the artifact */
  items?: PipelineArtifactItem[] | undefined;
  /** Indicates the artifact has more items than were returned */
  itemsTruncated?: boolean | undefined;
}

export interface PipelineRunDetails extends Run {
  artifacts?: PipelineRunArtifact[] | undefined;
}

export interface DownloadPipelineArtifactOptions {
  projectId: string;
  runId: number;
  artifactPath: string;
  pipelineId?: number | undefined;
}

export interface PipelineArtifactContent {
  artifact: string;
  path: string;
  content: string;
}

/**
 * Options for retrieving the timeline of a pipeline run
 */
export interface GetPipelineTimelineOptions {
  projectId: string;
  runId: number;
  timelineId?: string | undefined;
  pipelineId?: number | undefined;
  state?: string | string[] | undefined;
  result?: string | string[] | undefined;
}

export type PipelineTimeline = Record<string, unknown>;

/**
 * Options for retrieving a specific pipeline log
 */
export interface GetPipelineLogOptions {
  projectId: string;
  runId: number;
  logId: number;
  pipelineId?: number | undefined;
  format?: 'plain' | 'json' | undefined;
  startLine?: number | undefined;
  endLine?: number | undefined;
}

export type PipelineLogContent = unknown;

export type TestOutcomeName =
  | 'Unspecified'
  | 'None'
  | 'Passed'
  | 'Failed'
  | 'Inconclusive'
  | 'Timeout'
  | 'Aborted'
  | 'Blocked'
  | 'NotExecuted'
  | 'Warning'
  | 'Error'
  | 'NotApplicable'
  | 'Paused'
  | 'InProgress'
  | 'NotImpacted';

export type ResultDetailsName =
  | 'None'
  | 'Iterations'
  | 'WorkItems'
  | 'SubResults'
  | 'Point';

/**
 * Options for retrieving test results for a build/pipeline run
 */
export interface GetBuildTestResultsOptions {
  projectId: string;
  runId: number;
  pipelineId?: number | undefined;
  outcomes?: 'all' | ReadonlyArray<TestOutcomeName | number> | undefined;
  detailsToInclude?: ResultDetailsName | undefined;
  maxResults?: number | undefined;
  skip?: number | undefined;
  topRuns?: number | undefined;
}

export interface BuildTestRunSummary {
  id: number;
  name?: string;
  state?: string;
  isAutomated?: boolean;
  totalTests: number;
  passedTests: number;
  failedTests: number;
  incompleteTests: number;
  notApplicableTests: number;
  startedDate?: string;
  completedDate?: string;
  url?: string;
}

export interface BuildTestResultFailingSince {
  date?: string;
  build?: {
    id?: number;
    number?: string;
  };
  release?: {
    id?: number;
    name?: string;
  };
}

export interface BuildTestResultBugReference {
  id?: string;
  name?: string;
  url?: string;
}

export interface BuildTestResultItem {
  id?: number;
  runId: number;
  runName?: string;
  testCaseTitle?: string;
  automatedTestName?: string;
  automatedTestStorage?: string;
  outcome?: string;
  errorMessage?: string;
  stackTrace?: string;
  durationInMs?: number;
  failingSince?: BuildTestResultFailingSince;
  associatedBugs?: BuildTestResultBugReference[];
}

export interface BuildTestResultsResponse {
  buildId: number;
  projectId: string;
  summary: {
    totalRuns: number;
    totalTests: number;
    passedTests: number;
    failedTests: number;
    incompleteTests: number;
    notApplicableTests: number;
  };
  runs: BuildTestRunSummary[];
  results: BuildTestResultItem[];
  truncated: boolean;
}

export type StageActionState = 'retry' | 'cancel' | 'run';

/**
 * Options for retrying, canceling, or running a pipeline stage
 */
export interface RetryPipelineStageOptions {
  projectId: string;
  runId: number;
  pipelineId?: number | undefined;
  stageRefName: string;
  state?: StageActionState | undefined;
  forceRetryAllJobs?: boolean | undefined;
  retryDependencies?: boolean | undefined;
}

export interface RetryPipelineStageResult {
  buildId: number;
  stageRefName: string;
  state: StageActionState;
  forceRetryAllJobs: boolean;
  retryDependencies?: boolean;
  status: 'accepted';
}

export type { Pipeline, Run };
