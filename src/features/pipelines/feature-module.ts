import type { WebApi } from 'azure-devops-node-api';
import { AzureDevOpsValidationError } from '../../shared/errors/index.ts';
import { createLazyLoader } from '../../shared/lazy-load.ts';
import {
  defineTool,
  jsonToolResult,
  textToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';
import { ListPipelinesSchema } from './list-pipelines/schema.ts';
import { GetPipelineSchema } from './get-pipeline/schema.ts';
import { ListPipelineRunsSchema } from './list-pipeline-runs/schema.ts';
import {
  ListMyPipelineRunsOutputSchema,
  ListMyPipelineRunsSchema,
} from './list-my-pipeline-runs/schema.ts';
import {
  ListMyPendingApprovalsOutputSchema,
  ListMyPendingApprovalsSchema,
} from './list-my-pending-approvals/schema.ts';
import { GetPipelineRunSchema } from './get-pipeline-run/schema.ts';
import { DownloadPipelineArtifactSchema } from './download-pipeline-artifact/schema.ts';
import { GetPipelineTimelineSchema } from './pipeline-timeline/schema.ts';
import { GetPipelineLogSchema } from './get-pipeline-log/schema.ts';
import { TriggerPipelineSchema } from './trigger-pipeline/schema.ts';
import { GetBuildTestResultsSchema } from './get-build-test-results/schema.ts';
import { RetryPipelineStageSchema } from './retry-pipeline-stage/schema.ts';
import {
  GetBuildChangesOutputSchema,
  GetBuildChangesSchema,
} from './get-build-changes/schema.ts';
import {
  ListPipelineRevisionsOutputSchema,
  ListPipelineRevisionsSchema,
} from './list-pipeline-revisions/schema.ts';
import {
  CreatePipelineOutputSchema,
  CreatePipelineSchema,
} from './create-pipeline/schema.ts';
import {
  RenamePipelineOutputSchema,
  RenamePipelineSchema,
} from './rename-pipeline/schema.ts';
import {
  DownloadPipelineArtifactOutputSchema,
  GetBuildTestResultsOutputSchema,
  GetPipelineLogOutputSchema,
  ListPipelineRunsOutputSchema,
  ListPipelinesOutputSchema,
  PipelineOutputSchema,
  PipelineRunOutputSchema,
  PipelineTimelineOutputSchema,
  RetryPipelineStageOutputSchema,
} from './output-schemas.ts';
import type { RunReferenceInput } from './run-reference.ts';

const loadRunReference = createLazyLoader(
  './features/pipelines/run-reference.js',
  () => import('./run-reference.ts'),
);
const loadListPipelines = createLazyLoader(
  './features/pipelines/list-pipelines/feature.js',
  () => import('./list-pipelines/feature.ts'),
);
const loadGetPipeline = createLazyLoader(
  './features/pipelines/get-pipeline/feature.js',
  () => import('./get-pipeline/feature.ts'),
);
const loadListPipelineRuns = createLazyLoader(
  './features/pipelines/list-pipeline-runs/feature.js',
  () => import('./list-pipeline-runs/feature.ts'),
);
const loadListMyPipelineRuns = createLazyLoader(
  './features/pipelines/list-my-pipeline-runs/feature.js',
  () => import('./list-my-pipeline-runs/feature.ts'),
);
const loadListMyPendingApprovals = createLazyLoader(
  './features/pipelines/list-my-pending-approvals/feature.js',
  () => import('./list-my-pending-approvals/feature.ts'),
);
const loadGetPipelineRun = createLazyLoader(
  './features/pipelines/get-pipeline-run/feature.js',
  () => import('./get-pipeline-run/feature.ts'),
);
const loadDownloadPipelineArtifact = createLazyLoader(
  './features/pipelines/download-pipeline-artifact/feature.js',
  () => import('./download-pipeline-artifact/feature.ts'),
);
const loadGetPipelineTimeline = createLazyLoader(
  './features/pipelines/pipeline-timeline/feature.js',
  () => import('./pipeline-timeline/feature.ts'),
);
const loadGetPipelineLog = createLazyLoader(
  './features/pipelines/get-pipeline-log/feature.js',
  () => import('./get-pipeline-log/feature.ts'),
);
const loadTriggerPipeline = createLazyLoader(
  './features/pipelines/trigger-pipeline/feature.js',
  () => import('./trigger-pipeline/feature.ts'),
);
const loadGetBuildTestResults = createLazyLoader(
  './features/pipelines/get-build-test-results/feature.js',
  () => import('./get-build-test-results/feature.ts'),
);
const loadRetryPipelineStage = createLazyLoader(
  './features/pipelines/retry-pipeline-stage/feature.js',
  () => import('./retry-pipeline-stage/feature.ts'),
);
const loadGetBuildChanges = createLazyLoader(
  './features/pipelines/get-build-changes/feature.js',
  () => import('./get-build-changes/feature.ts'),
);
const loadListPipelineRevisions = createLazyLoader(
  './features/pipelines/list-pipeline-revisions/feature.js',
  () => import('./list-pipeline-revisions/feature.ts'),
);
const loadCreatePipeline = createLazyLoader(
  './features/pipelines/create-pipeline/feature.js',
  () => import('./create-pipeline/feature.ts'),
);
const loadRenamePipeline = createLazyLoader(
  './features/pipelines/rename-pipeline/feature.js',
  () => import('./rename-pipeline/feature.ts'),
);

async function withResolvedRun<
  T extends RunReferenceInput & { projectId?: string | undefined },
>(
  ctx: ToolContext,
  connection: WebApi,
  args: T,
): Promise<
  Omit<T, 'pipelineName' | 'buildNumber'> & {
    projectId: string;
    runId: number;
    pipelineId?: number | undefined;
  }
> {
  const {
    pipelineName: _pipelineName,
    buildNumber: _buildNumber,
    ...rest
  } = args;
  const projectId = ctx.resolveProjectId(args.projectId);
  const { resolveRunReference } = await loadRunReference();
  const resolved = await resolveRunReference(connection, projectId, args);
  return {
    ...rest,
    projectId,
    runId: resolved.runId,
    pipelineId: resolved.pipelineId,
  };
}

async function withResolvedPipeline<
  T extends Pick<RunReferenceInput, 'pipelineId' | 'pipelineName'> & {
    projectId?: string | undefined;
  },
>(
  ctx: ToolContext,
  connection: WebApi,
  args: T,
): Promise<
  Omit<T, 'pipelineName'> & { projectId: string; pipelineId: number }
> {
  const { pipelineName: _pipelineName, ...rest } = args;
  const projectId = ctx.resolveProjectId(args.projectId);
  const { resolvePipelineReference } = await loadRunReference();
  const pipelineId = await resolvePipelineReference(
    connection,
    projectId,
    args,
  );
  if (typeof pipelineId !== 'number') {
    throw new AzureDevOpsValidationError(
      'Either pipelineId or pipelineName is required',
    );
  }
  return { ...rest, projectId, pipelineId };
}

export const pipelinesFeature: FeatureModule = {
  toolset: 'pipelines',
  tools: [
    defineTool({
      name: 'list_pipelines',
      description: 'List pipelines in a project',
      schema: ListPipelinesSchema,
      outputSchema: ListPipelinesOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listPipelinesPage }, connection] = await Promise.all([
          loadListPipelines(),
          ctx.getWebApi(),
        ]);
        const result = await listPipelinesPage(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
        const structured = {
          items: result.items,
          count: result.items.length,
          ...(result.continuationToken !== undefined
            ? { continuationToken: result.continuationToken }
            : {}),
        };
        return jsonToolResult(
          structured,
          result.continuationToken !== undefined ? structured : result.items,
        );
      },
    }),
    defineTool({
      name: 'get_pipeline',
      description:
        'Get details of a specific pipeline, identified by pipelineId or pipelineName',
      schema: GetPipelineSchema,
      outputSchema: PipelineOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getPipeline }, connection] = await Promise.all([
          loadGetPipeline(),
          ctx.getWebApi(),
        ]);
        return await getPipeline(
          connection,
          await withResolvedPipeline(ctx, connection, args),
        );
      },
    }),
    defineTool({
      name: 'list_pipeline_runs',
      description:
        'List recent runs for a pipeline, identified by pipelineId or pipelineName',
      schema: ListPipelineRunsSchema,
      outputSchema: ListPipelineRunsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listPipelineRuns }, connection] = await Promise.all([
          loadListPipelineRuns(),
          ctx.getWebApi(),
        ]);
        return await listPipelineRuns(
          connection,
          await withResolvedPipeline(ctx, connection, args),
          ctx,
        );
      },
    }),
    defineTool({
      name: 'list_my_pipeline_runs',
      description:
        'List recent pipeline runs requested for the authenticated caller across all pipelines in a project',
      schema: ListMyPipelineRunsSchema,
      outputSchema: ListMyPipelineRunsOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const { listMyPipelineRuns } = await loadListMyPipelineRuns();
        const result = await listMyPipelineRuns(ctx, args);
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'list_my_pending_approvals',
      description:
        'List pipeline approvals assigned to the authenticated caller, ordered oldest-first (requires Azure DevOps Services or Server 2020+)',
      schema: ListMyPendingApprovalsSchema,
      outputSchema: ListMyPendingApprovalsOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const { listMyPendingApprovals } = await loadListMyPendingApprovals();
        const result = await listMyPendingApprovals(ctx, args);
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'get_pipeline_run',
      description:
        'Get details and artifact summaries for a specific pipeline run. Set includeArtifactFiles to true to expand artifact file listings. The run can be identified by runId or by pipelineName (or pipelineId) plus buildNumber.',
      schema: GetPipelineRunSchema,
      outputSchema: PipelineRunOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getPipelineRun }, connection] = await Promise.all([
          loadGetPipelineRun(),
          ctx.getWebApi(),
        ]);
        return await getPipelineRun(
          connection,
          await withResolvedRun(ctx, connection, args),
          ctx,
        );
      },
    }),
    defineTool({
      name: 'download_pipeline_artifact',
      description:
        'Download a file from a pipeline run artifact and return its textual content. The run can be identified by runId or by pipelineName (or pipelineId) plus buildNumber.',
      schema: DownloadPipelineArtifactSchema,
      outputSchema: DownloadPipelineArtifactOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ downloadPipelineArtifact }, connection] = await Promise.all([
          loadDownloadPipelineArtifact(),
          ctx.getWebApi(),
        ]);
        return await downloadPipelineArtifact(
          connection,
          await withResolvedRun(ctx, connection, args),
          ctx,
        );
      },
    }),
    defineTool({
      name: 'pipeline_timeline',
      description:
        'Retrieve the timeline of stages and jobs for a pipeline run. Filter by state and result to reduce response size. Identify the run by runId or by pipelineName (or pipelineId) plus buildNumber.',
      schema: GetPipelineTimelineSchema,
      outputSchema: PipelineTimelineOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getPipelineTimeline }, connection] = await Promise.all([
          loadGetPipelineTimeline(),
          ctx.getWebApi(),
        ]);
        return await getPipelineTimeline(
          connection,
          await withResolvedRun(ctx, connection, args),
          ctx,
        );
      },
    }),
    defineTool({
      name: 'get_pipeline_log',
      description:
        'Retrieve a specific pipeline log using the timeline log identifier. The run can be identified by runId or by pipelineName (or pipelineId) plus buildNumber.',
      schema: GetPipelineLogSchema,
      outputSchema: GetPipelineLogOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getPipelineLog }, connection] = await Promise.all([
          loadGetPipelineLog(),
          ctx.getWebApi(),
        ]);
        const result = await getPipelineLog(
          connection,
          await withResolvedRun(ctx, connection, args),
          ctx,
        );
        if (typeof result === 'string') {
          return textToolResult(
            {
              logId: args.logId,
              content: result,
              lineCount: result.length === 0 ? 0 : result.split('\n').length,
            },
            result,
          );
        }
        const recordResult: Record<string, unknown> =
          typeof result === 'object' &&
          result !== null &&
          !Array.isArray(result)
            ? Object.fromEntries(Object.entries(result))
            : {};
        const rawLines = recordResult['value'];
        const lines = Array.isArray(rawLines)
          ? rawLines.filter((line): line is string => typeof line === 'string')
          : [];
        return jsonToolResult(
          {
            ...recordResult,
            logId: args.logId,
            content: lines.join('\n'),
            lineCount: lines.length,
          },
          result,
        );
      },
    }),
    defineTool({
      name: 'trigger_pipeline',
      description:
        'Trigger a pipeline run. The pipeline can be identified by pipelineId or pipelineName.',
      schema: TriggerPipelineSchema,
      outputSchema: PipelineRunOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ triggerPipeline }, connection] = await Promise.all([
          loadTriggerPipeline(),
          ctx.getWebApi(),
        ]);
        return await triggerPipeline(
          connection,
          await withResolvedPipeline(ctx, connection, args),
        );
      },
    }),
    defineTool({
      name: 'get_build_test_results',
      description:
        'Retrieve test run summaries and test results (defaulting to failed/aborted/timeout/error tests with error messages and stack traces) for a pipeline run. The run can be identified by runId or by pipelineName (or pipelineId) plus buildNumber.',
      schema: GetBuildTestResultsSchema,
      outputSchema: GetBuildTestResultsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getBuildTestResults }, connection] = await Promise.all([
          loadGetBuildTestResults(),
          ctx.getWebApi(),
        ]);
        return await getBuildTestResults(
          connection,
          await withResolvedRun(ctx, connection, args),
          { signal: ctx.signal },
        );
      },
    }),
    defineTool({
      name: 'retry_pipeline_stage',
      description:
        'Retry, cancel, or run a specific stage in a pipeline run. Requires Azure DevOps Server 2020+ or Azure DevOps Services. The run can be identified by runId or by pipelineName (or pipelineId) plus buildNumber.',
      schema: RetryPipelineStageSchema,
      outputSchema: RetryPipelineStageOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ retryPipelineStage }, connection] = await Promise.all([
          loadRetryPipelineStage(),
          ctx.getWebApi(),
        ]);
        return await retryPipelineStage(
          connection,
          await withResolvedRun(ctx, connection, args),
        );
      },
    }),
    defineTool({
      name: 'get_build_changes',
      description:
        'List commits or source changes associated with a build (works across Azure DevOps Services and Server 2019-2022)',
      schema: GetBuildChangesSchema,
      outputSchema: GetBuildChangesOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ getBuildChanges }, connection] = await Promise.all([
          loadGetBuildChanges(),
          ctx.getWebApi(),
        ]);
        const result = await getBuildChanges(connection, {
          projectId: ctx.resolveProjectId(args.projectId),
          buildId: args.buildId,
          top: args.top,
          continuationToken: args.continuationToken,
          includeSourceChange: args.includeSourceChange,
        });
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'list_pipeline_revisions',
      description:
        'List revision history for a pipeline or build definition (works across Azure DevOps Services and Server 2019-2022)',
      schema: ListPipelineRevisionsSchema,
      outputSchema: ListPipelineRevisionsOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ listPipelineRevisions }, connection] = await Promise.all([
          loadListPipelineRevisions(),
          ctx.getWebApi(),
        ]);
        const result = await listPipelineRevisions(connection, {
          projectId: ctx.resolveProjectId(args.projectId),
          pipelineId: args.pipelineId,
          top: args.top,
          order: args.order,
        });
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'create_pipeline',
      description:
        'Create a new YAML pipeline (requires Azure DevOps Services or Server 2020+, and resolves Azure Repos Git names automatically)',
      schema: CreatePipelineSchema,
      outputSchema: CreatePipelineOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      openWorld: false,
      handler: async (ctx, args) => {
        const { createPipeline } = await loadCreatePipeline();
        const result = await createPipeline(ctx, args);
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'rename_pipeline',
      description:
        'Rename and/or move a pipeline or build definition to a new folder with an optional revision comment (works across Azure DevOps Services and Server 2019-2022)',
      schema: RenamePipelineSchema,
      outputSchema: RenamePipelineOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ renamePipeline }, connection] = await Promise.all([
          loadRenamePipeline(),
          ctx.getWebApi(),
        ]);
        const result = await renamePipeline(connection, {
          projectId: ctx.resolveProjectId(args.projectId),
          pipelineId: args.pipelineId,
          newName: args.newName,
          newFolder: args.newFolder,
          comment: args.comment,
        });
        return jsonToolResult({ ...result });
      },
    }),
  ],
};
