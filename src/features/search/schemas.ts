import { z } from 'zod';

/**
 * Schema for searching code in Azure DevOps repositories
 */
export const SearchCodeSchema = z.object({
  searchText: z.string().describe('The text to search for'),
  organizationId: z
    .string()
    .optional()
    .describe(
      'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
    ),
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project to search in (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
    ),
  filters: z
    .object({
      Repository: z
        .array(z.string())
        .optional()
        .describe('Filter by repository names'),
      Path: z.array(z.string()).optional().describe('Filter by file paths'),
      Branch: z.array(z.string()).optional().describe('Filter by branch names'),
      CodeElement: z
        .array(z.string())
        .optional()
        .describe(
          'Filter by code element types (for example, function or class)',
        ),
    })
    .optional()
    .describe('Optional filters to narrow search results'),
  top: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(100)
    .describe('Number of results to return (default: 100, max: 1000)'),
  skip: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe('Number of results to skip for pagination (default: 0)'),
  includeSnippet: z
    .boolean()
    .default(true)
    .describe('Whether to include code snippets in results (default: true)'),
  includeContent: z
    .boolean()
    .default(false)
    .describe(
      'Whether to include full file content in results (default: false). Set to true to opt in to inline file content for up to 10 results, or use get_file_content to fetch specific files.',
    ),
});

/**
 * Schema for searching wiki pages in Azure DevOps projects
 */
export const SearchWikiSchema = z.object({
  searchText: z.string().describe('The text to search for in wikis'),
  organizationId: z
    .string()
    .optional()
    .describe(
      'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
    ),
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project to search in. If omitted, the search runs across the organization when supported.',
    ),
  filters: z
    .object({
      Project: z
        .array(z.string())
        .optional()
        .describe('Filter by project names'),
    })
    .optional()
    .describe('Optional filters to narrow search results'),
  top: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(100)
    .describe('Number of results to return (default: 100, max: 1000)'),
  skip: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe('Number of results to skip for pagination (default: 0)'),
  includeFacets: z
    .boolean()
    .default(true)
    .describe('Whether to include faceting in results (default: true)'),
});

/**
 * Schema for searching work items in Azure DevOps projects
 */
export const SearchWorkItemsSchema = z.object({
  searchText: z.string().describe('The text to search for in work items'),
  organizationId: z
    .string()
    .optional()
    .describe(
      'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
    ),
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project to search in. If omitted, the search runs across the organization when supported.',
    ),
  filters: z
    .object({
      'System.TeamProject': z
        .array(z.string())
        .optional()
        .describe('Filter by project names'),
      'System.WorkItemType': z
        .array(z.string())
        .optional()
        .describe(
          'Filter by work item types (for example, Bug, Task, or User Story)',
        ),
      'System.State': z
        .array(z.string())
        .optional()
        .describe(
          'Filter by work item states (for example, New, Active, or Closed)',
        ),
      'System.AssignedTo': z
        .array(z.string())
        .optional()
        .describe('Filter by assigned users'),
      'System.AreaPath': z
        .array(z.string())
        .optional()
        .describe('Filter by area paths'),
    })
    .optional()
    .describe('Optional filters to narrow search results'),
  top: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(100)
    .describe('Number of results to return (default: 100, max: 1000)'),
  skip: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe('Number of results to skip for pagination (default: 0)'),
  includeFacets: z
    .boolean()
    .default(true)
    .describe('Whether to include faceting in results (default: true)'),
  orderBy: z
    .array(
      z.object({
        field: z.string().describe('Field to sort by'),
        sortOrder: z.enum(['ASC', 'DESC']).describe('Sort order (ASC/DESC)'),
      }),
    )
    .optional()
    .describe('Options for sorting search results'),
});
