import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `pipelines` toolset.
 */

export const PipelineOutputSchema = z.looseObject({
  id: z.number().int().nullable().optional(),
  name: z.string().nullable().optional(),
  folder: z.string().nullable().optional(),
  revision: z.number().int().nullable().optional(),
  url: z.string().nullable().optional(),
  configuration: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const ListPipelinesOutputSchema = z.object({
  items: z.array(PipelineOutputSchema),
  count: z.number().int().nonnegative(),
  continuationToken: z.string().optional(),
});

export const ListPipelineRunsOutputSchema = z.looseObject({
  runs: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  count: z.number().int().nonnegative().optional(),
  continuationToken: z.string().nullable().optional(),
});

export const PipelineRunOutputSchema = z.looseObject({
  id: z.number().int().nullable().optional(),
  name: z.string().nullable().optional(),
  state: z.union([z.string(), z.number()]).nullable().optional(),
  result: z.union([z.string(), z.number()]).nullable().optional(),
  createdDate: z.string().nullable().optional(),
  finishedDate: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  pipeline: z.record(z.string(), z.unknown()).nullable().optional(),
  resources: z.record(z.string(), z.unknown()).nullable().optional(),
  artifacts: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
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
  id: z.string().nullable().optional(),
  changeId: z.number().nullable().optional(),
  records: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  url: z.string().nullable().optional(),
});

export const GetPipelineLogOutputSchema = z.looseObject({
  logId: z.number().int().optional(),
  content: z.string(),
  lineCount: z.number().int().nonnegative().optional(),
  truncated: z.boolean().optional(),
});

export const GetBuildTestResultsOutputSchema = z.looseObject({
  buildId: z.number().int().nullable().optional(),
  summary: z.record(z.string(), z.unknown()).nullable().optional(),
  runs: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  results: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
});

export const RetryPipelineStageOutputSchema = z.looseObject({
  buildId: z.number().int().nullable().optional(),
  stageName: z.string().nullable().optional(),
  action: z.string().nullable().optional(),
  state: z.union([z.string(), z.number()]).nullable().optional(),
  success: z.boolean().nullable().optional(),
});
