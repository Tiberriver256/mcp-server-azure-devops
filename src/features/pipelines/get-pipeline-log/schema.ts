import { z } from 'zod';
import {
  buildNumberField,
  pipelineNameField,
  refineRunReference,
} from '../run-reference.ts';

export const GetPipelineLogSchema = z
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
    pipelineId: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Optional pipeline numeric ID that scopes buildNumber lookups'),
    pipelineName: pipelineNameField,
  })
  .superRefine(refineRunReference);
