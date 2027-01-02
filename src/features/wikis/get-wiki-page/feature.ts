import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { createWikiClient } from '../wiki-client.ts';

export interface GetWikiPageOptions {
  organizationId?: string | undefined;
  projectId?: string | undefined;
  wikiId: string;
  pagePath: string;
}

export interface GetWikiPageResult {
  content: string;
  version?: string;
}

/**
 * Get a wiki page's content and optional ETag version.
 */
export async function getWikiPageWithVersion(
  options: GetWikiPageOptions,
  ctx?: ToolContext,
): Promise<GetWikiPageResult> {
  const { organizationId, wikiId, pagePath } = options;
  const projectId = ctx
    ? ctx.resolveProjectId(options.projectId)
    : (options.projectId ?? '');

  try {
    const client = createWikiClient(ctx, {
      organizationId,
      projectId,
    });

    const page = await client.getPage(projectId, wikiId, pagePath);
    return {
      content: page.content,
      ...(page.eTag !== undefined ? { version: page.eTag } : {}),
    };
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new AzureDevOpsError(
      `Failed to get wiki page: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Get a wiki page's content as plain text.
 */
export async function getWikiPage(
  options: GetWikiPageOptions,
  ctx?: ToolContext,
): Promise<string> {
  const page = await getWikiPageWithVersion(options, ctx);
  return page.content;
}
