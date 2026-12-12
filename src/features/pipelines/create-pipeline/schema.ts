import { z } from 'zod';
import {
  PIPELINE_REPOSITORY_TYPES,
  isUuidString,
} from '../pipeline-mutation-core.ts';

export const CreatePipelineSchema = z
  .object({
    projectId: z
      .string()
      .optional()
      .describe(
        'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
      ),
    name: z.string().trim().min(1).describe('Name of the new YAML pipeline'),
    folder: z
      .string()
      .optional()
      .describe(
        'Optional pipeline folder path (normalized with leading backslash, defaults to "\\")',
      ),
    yamlPath: z
      .string()
      .trim()
      .min(1)
      .describe(
        'Path to the YAML pipeline file in the repository (for example, "/azure-pipelines.yml")',
      ),
    repositoryType: z
      .enum(PIPELINE_REPOSITORY_TYPES)
      .optional()
      .default('azureReposGit')
      .describe(
        'Repository provider type: "azureReposGit" (default), "gitHub", "gitHubEnterprise", or "bitbucket"',
      ),
    repositoryId: z
      .string()
      .trim()
      .min(1)
      .describe(
        'Repository GUID or name. For azureReposGit, non-UUID names resolve automatically via Git API. For external providers, use "owner/repo".',
      ),
    serviceConnectionId: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Service connection UUID (required when repositoryType is "gitHub", "gitHubEnterprise", or "bitbucket")',
      ),
  })
  .superRefine((data, ctx) => {
    const repoType = data.repositoryType ?? 'azureReposGit';
    if (repoType !== 'azureReposGit') {
      if (
        !data.serviceConnectionId ||
        !isUuidString(data.serviceConnectionId)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['serviceConnectionId'],
          message: `serviceConnectionId must be a valid UUID when repositoryType is "${repoType}"`,
        });
      }
    }
  });

export const CreatePipelineOutputSchema = z.object({
  projectId: z.string(),
  id: z.number().int(),
  name: z.string(),
  folder: z.string(),
  revision: z.number().int().optional(),
  url: z.string().optional(),
  webUrl: z.string().optional(),
  yamlPath: z.string(),
  repositoryType: z.enum(PIPELINE_REPOSITORY_TYPES),
  repositoryId: z.string(),
  repositoryName: z.string().optional(),
});
