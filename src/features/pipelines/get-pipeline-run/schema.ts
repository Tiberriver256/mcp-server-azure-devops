import { z } from 'zod';
import {
  buildNumberField,
  pipelineNameField,
  projectIdField,
  refineRunReference,
  runIdField,
  validatedPipelineIdField,
} from '../run-reference.ts';

export const GetPipelineRunSchema = z
  .object({
    projectId: projectIdField,
    runId: runIdField,
    buildNumber: buildNumberField,
    pipelineId: validatedPipelineIdField,
    pipelineName: pipelineNameField,
    includeArtifactFiles: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        'If true, expand artifact contents to list file and folder paths (downloads PipelineArtifact ZIP archives up to 25 MiB). Defaults to false, returning artifact metadata summaries only.',
      ),
  })
  .superRefine(refineRunReference);
