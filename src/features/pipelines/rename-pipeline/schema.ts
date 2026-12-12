import { z } from 'zod';

export const RenamePipelineSchema = z.object({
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
    .describe('The numeric ID of the pipeline or build definition to rename'),
  newName: z
    .string()
    .trim()
    .min(1)
    .describe('New name for the pipeline or build definition'),
  newFolder: z
    .string()
    .optional()
    .describe(
      'Optional new folder path normalized with a leading backslash (preserves existing folder when omitted)',
    ),
  comment: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Optional revision comment recorded in the build definition history',
    ),
});

export const RenamePipelineOutputSchema = z.object({
  projectId: z.string(),
  pipelineId: z.number().int(),
  previousName: z.string(),
  name: z.string(),
  previousFolder: z.string(),
  folder: z.string(),
  revision: z.number().int().optional(),
  comment: z.string().optional(),
  url: z.string().optional(),
  webUrl: z.string().optional(),
});
