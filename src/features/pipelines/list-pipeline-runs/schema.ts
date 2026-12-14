import { z } from 'zod';
import { optionalGitFullRefSchema } from '../../../shared/schemas/ado-primitives.ts';
import {
  pipelineNameField,
  refinePipelineReference,
} from '../run-reference.ts';

export const ListPipelineRunsSchema = z
  .object({
    projectId: z
      .string()
      .optional()
      .describe(
        'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
      ),
    pipelineId: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Pipeline numeric ID. Alternatively provide pipelineName'),
    pipelineName: pipelineNameField,
    top: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(50)
      .describe('Maximum number of runs to return (1-100)'),
    continuationToken: z
      .string()
      .optional()
      .describe('Continuation token for pagination'),
    branch: optionalGitFullRefSchema().describe(
      'Branch to filter by (for example, "main" or "refs/heads/main")',
    ),
    state: z
      .enum([
        'unknown',
        'notStarted',
        'inProgress',
        'completed',
        'canceling',
        'cancelling',
        'postponed',
      ])
      .optional()
      .describe(
        'Filter by current run state: "unknown", "notStarted", "inProgress", "completed", "canceling", "cancelling", or "postponed"',
      ),
    result: z
      .enum([
        'unknown',
        'succeeded',
        'partiallySucceeded',
        'failed',
        'canceled',
        'none',
      ])
      .optional()
      .describe(
        'Filter by final run result: "unknown", "succeeded", "partiallySucceeded", "failed", "canceled", or "none"',
      ),
    createdFrom: z
      .string()
      .datetime()
      .optional()
      .describe('Filter runs created at or after this time (ISO 8601)'),
    createdTo: z
      .string()
      .datetime()
      .optional()
      .describe('Filter runs created at or before this time (ISO 8601)'),
    orderBy: z
      .enum(['createdDate desc', 'createdDate asc'])
      .default('createdDate desc')
      .describe(
        'Sort order for run creation date: "createdDate desc" or "createdDate asc"',
      ),
  })
  .superRefine(refinePipelineReference);
