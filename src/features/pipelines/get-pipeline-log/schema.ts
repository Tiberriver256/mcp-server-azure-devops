import { z } from 'zod';
import {
  buildNumberField,
  pipelineIdField,
  pipelineNameField,
  projectIdField,
  refineRunReference,
  runIdField,
} from '../run-reference.ts';

export const GetPipelineLogSchema = z
  .object({
    projectId: projectIdField,
    runId: runIdField,
    buildNumber: buildNumberField,
    logId: z
      .number()
      .int()
      .min(1)
      .describe('Log identifier from the timeline record'),
    format: z
      .enum(['plain', 'json'])
      .optional()
      .describe('Optional format for the log contents (plain or json)'),
    startLine: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Optional starting line number for the log segment'),
    endLine: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Optional ending line number for the log segment'),
    pipelineId: pipelineIdField,
    pipelineName: pipelineNameField,
  })
  .superRefine(refineRunReference);
