import { z } from 'zod';
import {
  optionalGitRepoPathSchema,
  optionalWikiPagePathSchema,
  wikiPagePathSchema,
} from '../../shared/schemas/ado-primitives.ts';

/**
 * Wiki types for creating wiki
 */
export const WikiType = {
  /**
   * The wiki is published from a git repository
   */
  CodeWiki: 'codeWiki',

  /**
   * The wiki is provisioned for the team project
   */
  ProjectWiki: 'projectWiki',
} as const;

export type WikiType = (typeof WikiType)[keyof typeof WikiType];

const orgIdField = z
  .string()
  .optional()
  .nullable()
  .describe(
    'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
  );

const projectIdField = z
  .string()
  .optional()
  .nullable()
  .describe(
    'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
  );

export const GetWikisSchema = z.object({
  organizationId: orgIdField,
  projectId: projectIdField,
});

export const GetWikiPageSchema = z.object({
  organizationId: orgIdField,
  projectId: projectIdField,
  wikiId: z.string().describe('The ID or name of the wiki'),
  pagePath: wikiPagePathSchema().describe(
    'The path of the page within the wiki',
  ),
});

export const CreateWikiSchema = z
  .object({
    organizationId: orgIdField,
    projectId: projectIdField,
    name: z.string().describe('The name of the new wiki'),
    type: z
      .enum(WikiType)
      .optional()
      .default(WikiType.ProjectWiki)
      .describe('Type of wiki to create (projectWiki or codeWiki)'),
    repositoryId: z
      .string()
      .optional()
      .nullable()
      .describe(
        'Git repository GUID to associate with the wiki (required when type is codeWiki)',
      ),
    mappedPath: optionalGitRepoPathSchema()
      .nullable()
      .default('/')
      .describe(
        'Folder path inside repository which is shown as Wiki (only for codeWiki)',
      ),
  })
  .refine((data) => data.type !== WikiType.CodeWiki || !!data.repositoryId, {
    error: 'repositoryId is required when type is codeWiki',
    path: ['repositoryId'],
  });

export const UpdateWikiPageSchema = z.object({
  organizationId: orgIdField,
  projectId: projectIdField,
  wikiId: z.string().min(1).describe('The ID or name of the wiki'),
  pagePath: wikiPagePathSchema().describe('Path of the wiki page to update'),
  content: z
    .string()
    .min(1)
    .describe('The new content for the wiki page in markdown format'),
  comment: z
    .string()
    .optional()
    .nullable()
    .describe('Optional comment for the update'),
  eTag: z
    .string()
    .trim()
    .min(1)
    .optional()
    .nullable()
    .describe(
      'Optional ETag version from a previous get_wiki_page or write response for optimistic concurrency (skips the pre-write metadata lookup)',
    ),
});

export const ListWikiPagesSchema = z.object({
  organizationId: orgIdField,
  projectId: projectIdField,
  wikiId: z.string().describe('The ID or name of the wiki'),
  top: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(100)
    .describe(
      'Maximum number of wiki pages to return per request (1-100, default: 100)',
    ),
  continuationToken: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Continuation token returned from a previous list_wiki_pages response to fetch the next page',
    ),
});

export type ListWikiPagesOptions = z.input<typeof ListWikiPagesSchema>;

export const CreateWikiPageSchema = z.object({
  organizationId: orgIdField,
  projectId: projectIdField,
  wikiId: z.string().min(1).describe('The ID or name of the wiki'),
  pagePath: optionalWikiPagePathSchema()
    .nullable()
    .default('/')
    .describe(
      'Path of the wiki page to create. If the path does not exist, it will be created. Defaults to the wiki root (/). Example: /ParentPage/NewPage',
    ),
  content: z
    .string()
    .min(1)
    .describe('The content for the new wiki page in markdown format'),
  comment: z
    .string()
    .optional()
    .describe('Optional comment for the creation or update'),
  eTag: z
    .string()
    .trim()
    .min(1)
    .optional()
    .nullable()
    .describe(
      'Optional ETag version from a previous get_wiki_page or write response for optimistic concurrency (skips the pre-write metadata lookup)',
    ),
});
