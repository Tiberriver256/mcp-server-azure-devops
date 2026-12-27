import { z } from 'zod';
import {
  buildNumberField,
  pipelineNameField,
  projectIdField,
  refineRunReference,
  runIdField,
  validatedPipelineIdField,
} from '../run-reference.ts';

export const DownloadPipelineArtifactSchema = z
  .object({
    projectId: projectIdField,
    runId: runIdField,
    buildNumber: buildNumberField,
    artifactPath: z
      .string()
      .min(1)
      .describe(
        'Path to the desired file inside the artifact (format: <artifactName>/<path/to/file>)',
      ),
    pipelineId: validatedPipelineIdField,
    pipelineName: pipelineNameField,
  })
  .superRefine(refineRunReference);
