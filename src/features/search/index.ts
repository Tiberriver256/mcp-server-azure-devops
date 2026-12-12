export * from './schemas.ts';
export * from './output-schemas.ts';
export * from './types.ts';
export { searchCode } from './search-code/feature.ts';
export { searchWiki } from './search-wiki/feature.ts';
export { searchWorkItems } from './search-work-items/feature.ts';

import { defineTool } from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import {
  SearchCodeSchema,
  SearchWikiSchema,
  SearchWorkItemsSchema,
} from './schemas.ts';
import {
  SearchCodeOutputSchema,
  SearchWikiOutputSchema,
  SearchWorkItemsOutputSchema,
} from './output-schemas.ts';
import { searchCode } from './search-code/feature.ts';
import { searchWiki } from './search-wiki/feature.ts';
import { searchWorkItems } from './search-work-items/feature.ts';

export const searchFeature: FeatureModule = {
  toolset: 'search',
  tools: [
    defineTool({
      name: 'search_code',
      description: 'Search for code across repositories in a project',
      schema: SearchCodeSchema,
      outputSchema: SearchCodeOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        return await searchCode(connection, args, ctx);
      },
    }),
    defineTool({
      name: 'search_wiki',
      description:
        'Search for content across wiki pages in a project by keyword (use get_wiki_page when you know the exact page path)',
      schema: SearchWikiSchema,
      outputSchema: SearchWikiOutputSchema,
      readOnly: true,
      handler: (ctx, args) => searchWiki(ctx, args),
    }),
    defineTool({
      name: 'search_work_items',
      description:
        'Search for work items across projects using full-text search (use list_work_items for structured WIQL or saved queries in one project)',
      schema: SearchWorkItemsSchema,
      outputSchema: SearchWorkItemsOutputSchema,
      readOnly: true,
      handler: (ctx, args) => searchWorkItems(ctx, args),
    }),
  ],
};
