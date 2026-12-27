export * from './schemas.ts';
export * from './output-schemas.ts';
export * from './wiki-client.ts';
export { getWikis } from './get-wikis/feature.ts';
export { getWikiPage, getWikiPageWithETag } from './get-wiki-page/feature.ts';
export { createWiki } from './create-wiki/feature.ts';
export { updateWikiPage } from './update-wiki-page/feature.ts';
export { listWikiPages, listWikiPagesPage } from './list-wiki-pages/feature.ts';
export { createWikiPage } from './create-wiki-page/feature.ts';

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
import { getWikis } from './get-wikis/feature.ts';
import { getWikiPageWithETag } from './get-wiki-page/feature.ts';
import { createWiki } from './create-wiki/feature.ts';
import { updateWikiPage } from './update-wiki-page/feature.ts';
import { listWikiPagesPage } from './list-wiki-pages/feature.ts';
import { createWikiPage } from './create-wiki-page/feature.ts';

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
        const connection = await ctx.getWebApi(orgId);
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
        const page = await getWikiPageWithETag(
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
            ...(page.eTag !== undefined ? { eTag: page.eTag } : {}),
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
      handler: (ctx, args) =>
        createWiki(ctx, {
          organizationId: args.organizationId ?? undefined,
          projectId: args.projectId ?? undefined,
          name: args.name,
          type: args.type,
          repositoryId: args.repositoryId ?? undefined,
          mappedPath: args.mappedPath ?? undefined,
        }),
    }),
    defineTool({
      name: 'update_wiki_page',
      description: 'Update content of a wiki page',
      schema: UpdateWikiPageSchema,
      outputSchema: WikiPageOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: (ctx, args) => updateWikiPage(args, ctx),
    }),
    defineTool({
      name: 'list_wiki_pages',
      description:
        'List pages within an Azure DevOps wiki as paginated slices returning items, count, hasMore, and continuationToken',
      schema: ListWikiPagesSchema,
      outputSchema: ListWikiPagesOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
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
      handler: (ctx, args) => createWikiPage(args, ctx),
    }),
  ],
};
