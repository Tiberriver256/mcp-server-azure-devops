import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import type { ListWikiPagesOptions } from '../schemas.ts';
import { createWikiClient } from '../wiki-client.ts';
import type { WikiPageSummary } from '../wiki-client.ts';

export type { WikiPageSummary };

export interface ListWikiPagesPageResult {
  items: WikiPageSummary[];
  count: number;
  hasMore: boolean;
  continuationToken?: string;
}

function mapWikiPageSummary(page: WikiPageSummary): WikiPageSummary {
  return {
    id: page.id,
    path: page.path,
    url: page.url,
    order: page.order,
  };
}

/**
 * List a single page of wiki pages from a wiki sorted by order then path.
 */
export async function listWikiPagesPage(
  options: ListWikiPagesOptions,
  ctx?: ToolContext,
): Promise<ListWikiPagesPageResult> {
  const organizationId = options.organizationId ?? undefined;
  const projectId = ctx
    ? ctx.resolveProjectId(options.projectId ?? undefined)
    : (options.projectId ?? '');

  try {
    const client = createWikiClient(ctx, {
      organizationId,
      projectId,
    });

    const page = await client.listWikiPagesPage(projectId, options.wikiId, {
      top: options.top,
      continuationToken: options.continuationToken,
    });
    const items = page.items.map(mapWikiPageSummary);

    return {
      items,
      count: items.length,
      hasMore: page.hasMore,
      ...(page.continuationToken
        ? { continuationToken: page.continuationToken }
        : {}),
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to list wiki pages: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * List wiki pages from a wiki sorted by order then path.
 */
export async function listWikiPages(
  options: ListWikiPagesOptions,
  ctx?: ToolContext,
): Promise<WikiPageSummary[]> {
  const organizationId = options.organizationId ?? undefined;
  const projectId = ctx
    ? ctx.resolveProjectId(options.projectId ?? undefined)
    : (options.projectId ?? '');

  try {
    const client = createWikiClient(ctx, {
      organizationId,
      projectId,
    });

    const pages = await client.listWikiPages(projectId, options.wikiId);
    return pages.map(mapWikiPageSummary);
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to list wiki pages: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
