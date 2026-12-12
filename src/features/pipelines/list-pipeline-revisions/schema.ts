import { z } from 'zod';
import {
  DEFAULT_PIPELINE_REVISIONS_TOP,
  MAX_PIPELINE_REVISIONS_TOP,
  PIPELINE_REVISION_ORDERS,
} from '../pipeline-revisions-core.ts';

export const ListPipelineRevisionsSchema = z.object({
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
    ),
  pipelineId: z
    .number()
    .int()
    .positive()
    .describe('The numeric ID of the pipeline or build definition'),
  top: z
    .number()
    .int()
    .min(1)
    .max(MAX_PIPELINE_REVISIONS_TOP)
    .optional()
    .default(DEFAULT_PIPELINE_REVISIONS_TOP)
    .describe(
      `Maximum number of revisions to return (1-${MAX_PIPELINE_REVISIONS_TOP}, default: ${DEFAULT_PIPELINE_REVISIONS_TOP})`,
    ),
  order: z
    .enum(PIPELINE_REVISION_ORDERS)
    .optional()
    .default('desc')
    .describe(
      'Sort order by revision number: "desc" (newest first, default) or "asc" (oldest first)',
    ),
});

export const PipelineRevisionChangedByOutputSchema = z.object({
  id: z.string().optional(),
  displayName: z.string().optional(),
  uniqueName: z.string().optional(),
});

export const PipelineRevisionSummaryOutputSchema = z.object({
  revision: z.number().int().nonnegative(),
  name: z.string().optional(),
  changedDate: z.string().optional(),
  changedBy: PipelineRevisionChangedByOutputSchema.optional(),
  changeType: z.string().optional(),
  comment: z.string().optional(),
  definitionUrl: z.string().optional(),
});

export const ListPipelineRevisionsOutputSchema = z.object({
  projectId: z.string(),
  pipelineId: z.number().int(),
  order: z.enum(PIPELINE_REVISION_ORDERS),
  totalCount: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  revisions: z.array(PipelineRevisionSummaryOutputSchema),
});
