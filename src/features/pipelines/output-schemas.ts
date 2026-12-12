import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `pipelines` toolset.
 */

export const PipelineOutputSchema = z.looseObject({
  id: z.number().int().optional(),
  name: z.string().optional(),
  folder: z.string().optional(),
  revision: z.number().int().optional(),
  url: z.string().optional(),
  configuration: z.record(z.string(), z.unknown()).optional(),
});

export const ListPipelinesOutputSchema = z.object({
  items: z.array(PipelineOutputSchema),
  count: z.number().int().nonnegative(),
});

export const ListPipelineRunsOutputSchema = z.looseObject({
  runs: z.array(z.record(z.string(), z.unknown())).optional(),
  count: z.number().int().nonnegative().optional(),
  continuationToken: z.string().nullable().optional(),
});

export const PipelineRunOutputSchema = z.looseObject({
  id: z.number().int().optional(),
  name: z.string().optional(),
  state: z.union([z.string(), z.number()]).optional(),
  result: z.union([z.string(), z.number()]).optional(),
  createdDate: z.string().optional(),
  finishedDate: z.string().optional(),
  url: z.string().optional(),
  pipeline: z.record(z.string(), z.unknown()).optional(),
  artifacts: z.array(z.record(z.string(), z.unknown())).optional(),
});

export const DownloadPipelineArtifactOutputSchema = z.looseObject({
  content: z.string(),
  artifactName: z.string().optional(),
  filePath: z.string().optional(),
  contentType: z.string().optional(),
  size: z.number().optional(),
  truncated: z.boolean().optional(),
});

export const PipelineTimelineOutputSchema = z.looseObject({
  id: z.string().optional(),
  changeId: z.number().optional(),
  records: z.array(z.record(z.string(), z.unknown())).optional(),
  url: z.string().optional(),
});

export const GetPipelineLogOutputSchema = z.looseObject({
  logId: z.number().int().optional(),
  content: z.string(),
  lineCount: z.number().int().nonnegative().optional(),
  truncated: z.boolean().optional(),
});

export const GetBuildTestResultsOutputSchema = z.looseObject({
  buildId: z.number().int().optional(),
  summary: z.record(z.string(), z.unknown()).optional(),
  runs: z.array(z.record(z.string(), z.unknown())).optional(),
  results: z.array(z.record(z.string(), z.unknown())).optional(),
});

export const RetryPipelineStageOutputSchema = z.looseObject({
  buildId: z.number().int().optional(),
  stageName: z.string().optional(),
  action: z.string().optional(),
  state: z.union([z.string(), z.number()]).optional(),
  success: z.boolean().optional(),
});
