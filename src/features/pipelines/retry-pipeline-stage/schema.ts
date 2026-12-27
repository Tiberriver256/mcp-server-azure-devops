import { z } from 'zod';
import {
  buildNumberField,
  pipelineIdField,
  pipelineNameField,
  projectIdField,
  refineRunReference,
  runIdField,
} from '../run-reference.ts';

export const STAGE_ACTION_STATES = ['retry', 'cancel', 'run'] as const;

export const RetryPipelineStageSchema = z
  .object({
    projectId: projectIdField,
    runId: runIdField,
    buildNumber: buildNumberField,
    pipelineId: pipelineIdField,
    pipelineName: pipelineNameField,
    stageRefName: z
      .string()
      .trim()
      .min(1)
      .describe(
        'Reference name (identifier) of the pipeline stage to update (for example, "Test", "Build", or "Deploy")',
      ),
    state: z
      .enum(STAGE_ACTION_STATES)
      .optional()
      .describe(
        'Stage update action: "retry" (default, retries a failed/completed stage), "cancel" (cancels an in-progress stage), or "run" (runs a manual/deferred stage).',
      ),
    forceRetryAllJobs: z
      .boolean()
      .optional()
      .describe(
        'When retrying a stage, set true to re-run all jobs including previously succeeded jobs. False (default) retries only failed or canceled jobs.',
      ),
    retryDependencies: z
      .boolean()
      .optional()
      .describe(
        'Optional flag controlling whether dependent downstream stages are also retried. Only sent when explicitly specified.',
      ),
  })
  .superRefine(refineRunReference);
