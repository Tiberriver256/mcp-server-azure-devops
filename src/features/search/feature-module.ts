import { createLazyLoader } from '../../shared/lazy-load.ts';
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

const loadSearchCode = createLazyLoader(
  './features/search/search-code/feature.js',
  () => import('./search-code/feature.ts'),
);
const loadSearchWiki = createLazyLoader(
  './features/search/search-wiki/feature.js',
  () => import('./search-wiki/feature.ts'),
);
const loadSearchWorkItems = createLazyLoader(
  './features/search/search-work-items/feature.js',
  () => import('./search-work-items/feature.ts'),
);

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
        const [{ searchCode }, connection] = await Promise.all([
          loadSearchCode(),
          ctx.getWebApi(args.organizationId),
        ]);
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
      handler: async (ctx, args) => {
        const { searchWiki } = await loadSearchWiki();
        return await searchWiki(ctx, args);
      },
    }),
    defineTool({
      name: 'search_work_items',
      description:
        'Search for work items across projects using full-text search (use list_work_items for structured WIQL or saved queries in one project)',
      schema: SearchWorkItemsSchema,
      outputSchema: SearchWorkItemsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const { searchWorkItems } = await loadSearchWorkItems();
        return await searchWorkItems(ctx, args);
      },
    }),
  ],
};
