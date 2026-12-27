import { z } from 'zod';
import {
  buildNumberField,
  pipelineIdField,
  pipelineNameField,
  projectIdField,
  refineRunReference,
  runIdField,
} from '../run-reference.ts';

export const GetPipelineTimelineSchema = z
  .object({
    projectId: projectIdField,
    runId: runIdField,
    buildNumber: buildNumberField,
    timelineId: z
      .string()
      .optional()
      .describe('Optional timeline GUID to select a specific timeline record'),
    pipelineId: pipelineIdField,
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
