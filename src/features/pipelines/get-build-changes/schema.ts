import { z } from 'zod';
import {
  DEFAULT_BUILD_CHANGES_TOP,
  MAX_BUILD_CHANGES_TOP,
} from '../build-changes-core.ts';

export const GetBuildChangesSchema = z.object({
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
    ),
  buildId: z
    .number()
    .int()
    .positive()
    .describe('The numeric ID of the build or pipeline run'),
  top: z
    .number()
    .int()
    .min(1)
    .max(MAX_BUILD_CHANGES_TOP)
    .optional()
    .default(DEFAULT_BUILD_CHANGES_TOP)
    .describe(
      `Maximum number of changes to return (1-${MAX_BUILD_CHANGES_TOP}, default: ${DEFAULT_BUILD_CHANGES_TOP})`,
    ),
  continuationToken: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Continuation token from a previous page of build changes'),
  includeSourceChange: z
    .boolean()
    .optional()
    .describe(
      'If true, include the source commit even if no changes occurred since the previous build',
    ),
});

export const BuildChangeAuthorOutputSchema = z.object({
  id: z.string().optional(),
  displayName: z.string().optional(),
  uniqueName: z.string().optional(),
});

export const BuildChangeSummaryOutputSchema = z.object({
  id: z.string().optional(),
  type: z.string().optional(),
  message: z.string().optional(),
  messageTruncated: z.boolean().optional(),
  author: BuildChangeAuthorOutputSchema.optional(),
  timestamp: z.string().optional(),
  location: z.string().optional(),
  displayUri: z.string().optional(),
});

export const GetBuildChangesOutputSchema = z.object({
  projectId: z.string(),
  buildId: z.number().int(),
  count: z.number().int().nonnegative(),
  continuationToken: z.string().optional(),
  changes: z.array(BuildChangeSummaryOutputSchema),
});
