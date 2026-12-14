import { z } from 'zod';
import { optionalGitFullRefSchema } from '../../../shared/schemas/ado-primitives.ts';
import {
  pipelineNameField,
  refinePipelineReference,
} from '../run-reference.ts';

/**
 * Schema for the triggerPipeline function
 */
export const TriggerPipelineSchema = z
  .object({
    // The project containing the pipeline
    projectId: z
      .string()
      .optional()
      .describe(
        'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
      ),
    // The ID of the pipeline to trigger
    pipelineId: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'The numeric ID of the pipeline to trigger. Alternatively provide pipelineName',
      ),
    pipelineName: pipelineNameField,
    // The branch to run the pipeline on
    branch: optionalGitFullRefSchema().describe(
      'The branch to run the pipeline on (for example, "main" or "feature/my-branch"). Defaults to the repository default branch when omitted.',
    ),
    // Variables to pass to the pipeline run
    variables: z
      .record(
        z.string(),
        z.object({
          value: z.string(),
          isSecret: z.boolean().optional(),
        }),
      )
      .optional()
      .describe('Variables to pass to the pipeline run'),
    // Parameters for template-based pipelines
    templateParameters: z
      .record(z.string(), z.string())
      .optional()
      .describe('Parameters for template-based pipelines'),
    // Stages to skip in the pipeline run
    stagesToSkip: z
      .array(z.string())
      .optional()
      .describe('Stages to skip in the pipeline run'),
  })
  .superRefine(refinePipelineReference);
