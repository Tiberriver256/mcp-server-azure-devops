import { z } from 'zod';
import { optionalGitFullRefSchema } from '../../../shared/schemas/ado-primitives.ts';

export const ListMyPipelineRunsSchema = z.object({
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
    ),
  organizationId: z
    .string()
    .optional()
    .describe(
      'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
    ),
  pipelineIds: z
    .array(z.number().int().positive())
    .optional()
    .describe(
      'Optional list of pipeline (build definition) IDs to filter by across the project',
    ),
  branch: optionalGitFullRefSchema().describe(
    'Optional branch filter (for example, "main" or "refs/heads/main")',
  ),
  status: z
    .enum([
      'all',
      'inProgress',
      'completed',
      'canceling',
      'cancelling',
      'postponed',
      'notStarted',
      'none',
    ])
    .optional()
    .describe(
      'Optional build status filter: "all", "inProgress", "completed", "canceling", "cancelling", "postponed", "notStarted", or "none"',
    ),
  result: z
    .enum(['succeeded', 'partiallySucceeded', 'failed', 'canceled', 'none'])
    .optional()
    .describe(
      'Optional build result filter: "succeeded", "partiallySucceeded", "failed", "canceled", or "none"',
    ),
  top: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(25)
    .describe('Maximum number of pipeline runs to return (1-100, default: 25)'),
  continuationToken: z
    .string()
    .optional()
    .describe(
      'Continuation token from a previous list_my_pipeline_runs response',
    ),
});

export const MyPipelineRunSummaryOutputSchema = z.object({
  id: z.number().int(),
  buildNumber: z.string().optional(),
  pipelineId: z.number().int().optional(),
  pipelineName: z.string().optional(),
  status: z.string(),
  result: z.string().optional(),
  sourceBranch: z.string().optional(),
  sourceVersion: z.string().optional(),
  queueTime: z.string().optional(),
  startTime: z.string().optional(),
  finishTime: z.string().optional(),
  requestedFor: z.string().optional(),
  url: z.string().optional(),
});

export const ListMyPipelineRunsOutputSchema = z.object({
  userId: z.string(),
  userDisplayName: z.string().optional(),
  projectId: z.string(),
  count: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  continuationToken: z.string().optional(),
  runs: z.array(MyPipelineRunSummaryOutputSchema),
});
