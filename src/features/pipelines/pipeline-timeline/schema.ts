import { z } from 'zod';
import {
  buildNumberField,
  pipelineNameField,
  refineRunReference,
} from '../run-reference.ts';

export const GetPipelineTimelineSchema = z
  .object({
    projectId: z
      .string()
      .optional()
      .describe(
        'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
      ),
    runId: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Pipeline run (build) ID. Alternatively provide buildNumber together with pipelineName or pipelineId',
      ),
    buildNumber: buildNumberField,
    timelineId: z
      .string()
      .optional()
      .describe('Optional timeline GUID to select a specific timeline record'),
    pipelineId: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Optional pipeline numeric ID that scopes buildNumber lookups'),
    pipelineName: pipelineNameField,
    state: z
      .union([
        z.enum(['pending', 'inProgress', 'completed']),
        z.array(z.enum(['pending', 'inProgress', 'completed'])),
      ])
      .optional()
      .describe(
        'Optional state filter (single value or array) applied to returned timeline records. Allowed values: "pending", "inProgress", "completed".',
      ),
    result: z
      .union([
        z.enum([
          'succeeded',
          'succeededWithIssues',
          'failed',
          'canceled',
          'skipped',
          'abandoned',
        ]),
        z.array(
          z.enum([
            'succeeded',
            'succeededWithIssues',
            'failed',
            'canceled',
            'skipped',
            'abandoned',
          ]),
        ),
      ])
      .optional()
      .describe(
        'Optional result filter (single value or array) applied to returned timeline records. Allowed values: "succeeded", "succeededWithIssues", "failed", "canceled", "skipped", "abandoned".',
      ),
  })
  .superRefine(refineRunReference);
