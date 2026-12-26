import { z } from 'zod';
import {
  buildNumberField,
  pipelineNameField,
  refineRunReference,
} from '../run-reference.ts';

export const GetPipelineRunSchema = z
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
    pipelineId: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Optional pipeline numeric ID that scopes buildNumber lookups and validates the run belongs to this pipeline',
      ),
    pipelineName: pipelineNameField,
    includeArtifactFiles: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        'Opt-in flag to list files and folders inside each published artifact (downloads PipelineArtifact ZIP archives up to 25 MiB and queries container items). Defaults to false to return lightweight artifact metadata only.',
      ),
  })
  .superRefine(refineRunReference);
