import { createLazyLoader } from '../../shared/lazy-load.ts';
import {
  defineTool,
  jsonToolResult,
  textToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import {
  CreateWikiPageSchema,
  CreateWikiSchema,
  GetWikiPageSchema,
  GetWikisSchema,
  ListWikiPagesSchema,
  UpdateWikiPageSchema,
} from './schemas.ts';
import {
  GetWikiPageOutputSchema,
  GetWikisOutputSchema,
  ListWikiPagesOutputSchema,
  WikiOutputSchema,
  WikiPageOutputSchema,
} from './output-schemas.ts';

const loadGetWikis = createLazyLoader(
  './features/wikis/get-wikis/feature.js',
  () => import('./get-wikis/feature.ts'),
);
const loadGetWikiPage = createLazyLoader(
  './features/wikis/get-wiki-page/feature.js',
  () => import('./get-wiki-page/feature.ts'),
);
const loadCreateWiki = createLazyLoader(
  './features/wikis/create-wiki/feature.js',
  () => import('./create-wiki/feature.ts'),
);
const loadUpdateWikiPage = createLazyLoader(
  './features/wikis/update-wiki-page/feature.js',
  () => import('./update-wiki-page/feature.ts'),
);
const loadListWikiPages = createLazyLoader(
  './features/wikis/list-wiki-pages/feature.js',
  () => import('./list-wiki-pages/feature.ts'),
);
const loadCreateWikiPage = createLazyLoader(
  './features/wikis/create-wiki-page/feature.js',
  () => import('./create-wiki-page/feature.ts'),
);

export const wikisFeature: FeatureModule = {
  toolset: 'wikis',
  tools: [
    defineTool({
      name: 'get_wikis',
      description: 'Get details of wikis in a project',
      schema: GetWikisSchema,
      outputSchema: GetWikisOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const orgId = args.organizationId ?? undefined;
        const [{ getWikis }, connection] = await Promise.all([
          loadGetWikis(),
          ctx.getWebApi(orgId),
        ]);
        const result = await getWikis(connection, {
          organizationId: orgId,
          projectId: ctx.resolveOptionalProjectId(args.projectId ?? undefined),
        });
        return jsonToolResult({ items: result, count: result.length }, result);
      },
    }),
    defineTool({
      name: 'get_wiki_page',
      description:
        'Get the content of a wiki page by path (use search_wiki to find pages by keyword or list_wiki_pages to browse page paths)',
      schema: GetWikiPageSchema,
      outputSchema: GetWikiPageOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const { getWikiPageWithVersion } = await loadGetWikiPage();
        const page = await getWikiPageWithVersion(
          {
            organizationId: args.organizationId ?? undefined,
            projectId: args.projectId ?? undefined,
            wikiId: args.wikiId,
            pagePath: args.pagePath,
          },
          ctx,
        );
        return textToolResult(
          {
            wikiId: args.wikiId,
            pagePath: args.pagePath,
            content: page.content,
            ...(page.version !== undefined ? { version: page.version } : {}),
          },
          page.content,
        );
      },
    }),
    defineTool({
      name: 'create_wiki',
      description: 'Create a new wiki in the project',
      schema: CreateWikiSchema,
      outputSchema: WikiOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const { createWiki } = await loadCreateWiki();
        return await createWiki(ctx, {
          organizationId: args.organizationId ?? undefined,
          projectId: args.projectId ?? undefined,
          name: args.name,
          type: args.type,
          repositoryId: args.repositoryId ?? undefined,
          mappedPath: args.mappedPath ?? undefined,
        });
      },
    }),
    defineTool({
      name: 'update_wiki_page',
      description: 'Update content of a wiki page',
      schema: UpdateWikiPageSchema,
      outputSchema: WikiPageOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: async (ctx, args) => {
        const { updateWikiPage } = await loadUpdateWikiPage();
        return await updateWikiPage(args, ctx);
      },
    }),
    defineTool({
      name: 'list_wiki_pages',
      description:
        'List pages within an Azure DevOps wiki as paginated slices returning items, count, hasMore, and continuationToken',
      schema: ListWikiPagesSchema,
      outputSchema: ListWikiPagesOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const { listWikiPagesPage } = await loadListWikiPages();
        const result = await listWikiPagesPage(args, ctx);
        return jsonToolResult({
          items: result.items,
          count: result.count,
          hasMore: result.hasMore,
          ...(result.continuationToken
            ? { continuationToken: result.continuationToken }
            : {}),
        });
      },
    }),
    defineTool({
      name: 'create_wiki_page',
      description:
        'Create a new page in a wiki. If the page already exists at the specified path, it will be updated.',
      schema: CreateWikiPageSchema,
      outputSchema: WikiPageOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: async (ctx, args) => {
        const { createWikiPage } = await loadCreateWikiPage();
        return await createWikiPage(args, ctx);
      },
    }),
  ],
};
