import { normalizeWikiPagePath } from '../../shared/domain/ado-identifiers.ts';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/index.ts';
import {
  extractContinuationToken,
  extractETag,
  extractRawETag,
} from '../../shared/http/http-client.ts';
import { createSessionFromEnv } from '../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';
import {
  CORE_AREA,
  CORE_PROJECTS_LOCATION_ID,
  WIKI_AREA,
  WIKI_PAGES_BATCH_LOCATION_ID,
  WIKI_PAGES_BATCH_UNSUPPORTED_MESSAGE,
  WIKI_PAGES_LOCATION_ID,
  WIKI_WIKIS_LOCATION_ID,
  negotiateWikiApiVersion,
} from './api-version.ts';

const MAX_WIKI_BATCH_PAGES = 100;

export interface WikiCreateParameters {
  name: string;
  projectId: string;
  type: 'projectWiki' | 'codeWiki';
  repositoryId?: string;
  mappedPath?: string;
  version?: {
    version: string;
    versionType?: 'branch' | 'tag' | 'commit';
  };
}

export interface WikiPageContent {
  content: string;
}

export interface WikiPageSummary {
  id: number;
  path: string;
  url?: string | undefined;
  order?: number | undefined;
}

interface WikiPagesBatchResponse {
  value: WikiPageSummary[];
  continuationToken?: string;
}

export interface ListWikiPagesPageOptions {
  top?: number | undefined;
  continuationToken?: string | undefined;
}

export interface WikiPagesPageResult {
  items: WikiPageSummary[];
  hasMore: boolean;
  continuationToken?: string;
}

let wikiPathCollator: Intl.Collator | undefined;

function sortWikiPages(pages: WikiPageSummary[]): WikiPageSummary[] {
  wikiPathCollator ??= new Intl.Collator();
  const collator = wikiPathCollator;
  return pages.sort((a, b) => {
    const aOrder = a.order ?? Number.MAX_SAFE_INTEGER;
    const bOrder = b.order ?? Number.MAX_SAFE_INTEGER;
    if (aOrder !== bOrder) {
      return aOrder - bOrder;
    }
    return collator.compare(a.path, b.path);
  });
}

function extractWikiBatchContinuationToken(response: {
  headers: Record<string, string>;
  data?: WikiPagesBatchResponse;
}): string | undefined {
  const rawBodyToken =
    typeof response.data?.continuationToken === 'string'
      ? response.data.continuationToken.trim()
      : '';
  return (
    extractContinuationToken(response.headers) ??
    (rawBodyToken.length > 0 ? rawBodyToken : undefined)
  );
}

export interface PageUpdateOptions {
  comment?: string | undefined;
  /** Optional caller-supplied ETag for optimistic concurrency instead of blind read-then-write. */
  eTag?: string | undefined;
}

export interface WikiClientOptions {
  organizationId?: string | undefined;
  projectId?: string | undefined;
}

export function buildGetProjectRequest(params: {
  readonly baseUrl: string;
  readonly projectNameOrId: string;
  readonly apiVersion: string;
}) {
  return {
    method: 'GET' as const,
    url: `${params.baseUrl}/_apis/projects/${encodeURIComponent(params.projectNameOrId)}`,
    query: { 'api-version': params.apiVersion },
    headers: { 'Content-Type': 'application/json' },
  };
}

export function buildCreateWikiRequest(params: {
  readonly baseUrl: string;
  readonly project: string;
  readonly actualProjectId: string;
  readonly apiVersion: string;
  readonly params: WikiCreateParameters;
}) {
  return {
    method: 'POST' as const,
    url: `${params.baseUrl}/${encodeURIComponent(params.project)}/_apis/wiki/wikis`,
    query: { 'api-version': params.apiVersion },
    body: {
      name: params.params.name,
      type: params.params.type,
      projectId: params.actualProjectId,
      ...(params.params.type === 'codeWiki' && {
        repositoryId: params.params.repositoryId,
        mappedPath: params.params.mappedPath,
        version: params.params.version,
      }),
    },
  };
}

export function buildGetWikiPageRequest(params: {
  readonly baseUrl: string;
  readonly project: string;
  readonly wikiId: string;
  readonly pagePath: string;
  readonly apiVersion: string;
}) {
  const normalizedPath = normalizeWikiPagePath(params.pagePath);
  return {
    method: 'GET' as const,
    url: `${params.baseUrl}/${encodeURIComponent(params.project)}/_apis/wiki/wikis/${encodeURIComponent(params.wikiId)}/pages`,
    query: {
      'api-version': params.apiVersion,
      path: normalizedPath,
    },
    headers: {
      Accept: 'text/plain',
    },
  };
}

export function buildGetWikiPageMetadataRequest(params: {
  readonly baseUrl: string;
  readonly project: string;
  readonly wikiId: string;
  readonly pagePath: string;
  readonly apiVersion: string;
}) {
  const normalizedPath = normalizeWikiPagePath(params.pagePath);
  return {
    method: 'GET' as const,
    url: `${params.baseUrl}/${encodeURIComponent(params.project)}/_apis/wiki/wikis/${encodeURIComponent(params.wikiId)}/pages`,
    query: {
      'api-version': params.apiVersion,
      path: normalizedPath,
      includeContent: false,
    },
    headers: {
      Accept: 'application/json',
    },
  };
}

// oxlint-disable-next-line no-control-regex
const SAFE_ETAG_PATTERN = /^[^\r\n\u0000-\u001f\u007f]+$/;

export function buildUpdateWikiPageRequest(params: {
  readonly baseUrl: string;
  readonly project: string;
  readonly wikiId: string;
  readonly pagePath: string;
  readonly apiVersion: string;
  readonly content: WikiPageContent;
  readonly currentETag?: string | undefined;
  readonly options?: PageUpdateOptions | undefined;
}) {
  const normalizedPath = normalizeWikiPagePath(params.pagePath);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const rawOptionETag = params.options?.eTag?.trim();
  const effectiveETag =
    rawOptionETag && rawOptionETag.length > 0
      ? rawOptionETag
      : params.currentETag?.trim();
  if (effectiveETag && effectiveETag.length > 0) {
    if (!SAFE_ETAG_PATTERN.test(effectiveETag)) {
      throw new AzureDevOpsValidationError(
        'Invalid eTag: CR, LF, and control characters are not allowed',
      );
    }
    headers['If-Match'] =
      effectiveETag.startsWith('W/"') ||
      (effectiveETag.startsWith('"') && effectiveETag.endsWith('"'))
        ? effectiveETag
        : `"${effectiveETag}"`;
  }
  return {
    method: 'PUT' as const,
    url: `${params.baseUrl}/${encodeURIComponent(params.project)}/_apis/wiki/wikis/${encodeURIComponent(params.wikiId)}/pages`,
    query: {
      'api-version': params.apiVersion,
      path: normalizedPath,
      comment: params.options?.comment,
    },
    headers,
    body: { content: params.content.content },
  };
}

export function buildListWikiPagesBatchRequest(params: {
  readonly baseUrl: string;
  readonly project: string;
  readonly wikiId: string;
  readonly apiVersion: string;
  readonly continuationToken?: string | undefined;
  readonly top?: number | undefined;
}) {
  return {
    method: 'POST' as const,
    url: `${params.baseUrl}/${encodeURIComponent(params.project)}/_apis/wiki/wikis/${encodeURIComponent(params.wikiId)}/pagesbatch`,
    query: { 'api-version': params.apiVersion },
    body: {
      top: params.top ?? 100,
      ...(params.continuationToken
        ? { continuationToken: params.continuationToken }
        : {}),
    },
  };
}

/**
 * Cohesive REST client for Azure DevOps Wiki endpoints, backed by ToolContext's
 * unified native-fetch HTTP transport and auth provider.
 */
export class WikiClient {
  private readonly session: ToolContext;
  private readonly baseUrl: string;

  constructor(session: ToolContext, options: WikiClientOptions = {}) {
    this.session = session;
    const baseUrls = session.resolveBaseUrls({
      organizationId: options.organizationId,
      projectId: options.projectId,
    });
    this.baseUrl = baseUrls.coreBaseUrl;
  }

  private async getProjectId(projectNameOrId: string): Promise<string> {
    const apiVersion = await negotiateWikiApiVersion(
      this.session,
      this.baseUrl,
      {
        area: CORE_AREA,
        locationId: CORE_PROJECTS_LOCATION_ID,
        resourceName: 'projects',
      },
    );
    const req = buildGetProjectRequest({
      baseUrl: this.baseUrl,
      projectNameOrId,
      apiVersion,
    });
    const response = await this.session.requestAzureDevOps<{ id: string }>({
      ...req,
      context: `getting project details for '${projectNameOrId}'`,
    });
    return response.data.id;
  }

  async createWiki(
    projectId: string,
    params: WikiCreateParameters,
  ): Promise<Record<string, unknown>> {
    const project = this.session.resolveProjectId(projectId);
    const actualProjectId = await this.getProjectId(project);
    const apiVersion = await negotiateWikiApiVersion(
      this.session,
      this.baseUrl,
      {
        area: WIKI_AREA,
        locationId: WIKI_WIKIS_LOCATION_ID,
        resourceName: 'wikis',
      },
    );
    const req = buildCreateWikiRequest({
      baseUrl: this.baseUrl,
      project,
      actualProjectId,
      apiVersion,
      params,
    });

    const response = await this.session.requestAzureDevOps<
      Record<string, unknown>
    >({
      ...req,
      context: `creating wiki '${params.name}' in project '${project}'`,
    });

    return response.data;
  }

  private async getPageWithRawETag(
    projectId: string,
    wikiId: string,
    pagePath: string,
  ): Promise<{ content: string; eTag?: string; rawETag?: string }> {
    const project = this.session.resolveProjectId(projectId);
    const normalizedPath = normalizeWikiPagePath(pagePath);
    const apiVersion = await negotiateWikiApiVersion(
      this.session,
      this.baseUrl,
      {
        area: WIKI_AREA,
        locationId: WIKI_PAGES_LOCATION_ID,
        resourceName: 'pages',
      },
    );
    const req = buildGetWikiPageRequest({
      baseUrl: this.baseUrl,
      project,
      wikiId,
      pagePath: normalizedPath,
      apiVersion,
    });

    const response = await this.session.requestAzureDevOps<string>({
      ...req,
      responseType: 'text',
      context: `getting wiki page '${normalizedPath}' in wiki '${wikiId}'`,
    });

    const eTag = extractETag(response.headers);
    const rawETag = extractRawETag(response.headers);
    return {
      content: response.data,
      ...(eTag !== undefined ? { eTag } : {}),
      ...(rawETag !== undefined ? { rawETag } : {}),
    };
  }

  async getPage(
    projectId: string,
    wikiId: string,
    pagePath: string,
  ): Promise<{ content: string; eTag?: string }> {
    const page = await this.getPageWithRawETag(projectId, wikiId, pagePath);
    return {
      content: page.content,
      ...(page.eTag !== undefined ? { eTag: page.eTag } : {}),
    };
  }

  private async getPageETag(
    projectId: string,
    wikiId: string,
    pagePath: string,
  ): Promise<{ eTag?: string; rawETag?: string }> {
    const project = this.session.resolveProjectId(projectId);
    const normalizedPath = normalizeWikiPagePath(pagePath);
    const apiVersion = await negotiateWikiApiVersion(
      this.session,
      this.baseUrl,
      {
        area: WIKI_AREA,
        locationId: WIKI_PAGES_LOCATION_ID,
        resourceName: 'pages',
      },
    );
    const req = buildGetWikiPageMetadataRequest({
      baseUrl: this.baseUrl,
      project,
      wikiId,
      pagePath: normalizedPath,
      apiVersion,
    });

    const response = await this.session.requestAzureDevOps<
      Record<string, unknown>
    >({
      ...req,
      responseType: 'json',
      context: `getting wiki page metadata for '${normalizedPath}' in wiki '${wikiId}'`,
    });

    const eTag = extractETag(response.headers);
    const rawETag = extractRawETag(response.headers);
    return {
      ...(eTag !== undefined ? { eTag } : {}),
      ...(rawETag !== undefined ? { rawETag } : {}),
    };
  }

  async updatePage(
    content: WikiPageContent,
    projectId: string,
    wikiId: string,
    pagePath: string,
    options?: PageUpdateOptions,
  ): Promise<Record<string, unknown>> {
    const project = this.session.resolveProjectId(projectId);
    const normalizedPath = normalizeWikiPagePath(pagePath);

    const trimmedCallerETag = options?.eTag?.trim();
    const callerETag =
      trimmedCallerETag && trimmedCallerETag.length > 0
        ? trimmedCallerETag
        : undefined;
    const normalizedOptions = options
      ? {
          ...options,
          eTag: callerETag,
        }
      : undefined;

    // Fetch current ETag via metadata-only request when page already exists unless caller supplied an expected ETag; 404 means new page
    let currentETag: string | undefined = callerETag;
    if (currentETag === undefined) {
      try {
        const currentMetadata = await this.getPageETag(
          project,
          wikiId,
          normalizedPath,
        );
        currentETag = currentMetadata.rawETag ?? currentMetadata.eTag;
      } catch (error) {
        if (!(error instanceof AzureDevOpsResourceNotFoundError)) {
          throw error;
        }
      }
    }

    const apiVersion = await negotiateWikiApiVersion(
      this.session,
      this.baseUrl,
      {
        area: WIKI_AREA,
        locationId: WIKI_PAGES_LOCATION_ID,
        resourceName: 'pages',
      },
    );

    // Pass normalizedPath raw: buildRequestUrl encodes query parameters once (avoids double-encoding)
    const req = buildUpdateWikiPageRequest({
      baseUrl: this.baseUrl,
      project,
      wikiId,
      pagePath: normalizedPath,
      apiVersion,
      content,
      currentETag,
      options: normalizedOptions,
    });
    const response = await this.session.requestAzureDevOps<
      Record<string, unknown>
    >({
      ...req,
      context: `updating wiki page '${normalizedPath}' in wiki '${wikiId}'`,
    });

    return {
      ...response.data,
      version: extractETag(response.headers),
      message:
        response.status === 201
          ? 'Page created successfully'
          : 'Page updated successfully',
    };
  }

  async listWikiPagesPage(
    projectId: string,
    wikiId: string,
    options: ListWikiPagesPageOptions = {},
  ): Promise<WikiPagesPageResult> {
    const project = this.session.resolveProjectId(projectId);
    const apiVersion = await negotiateWikiApiVersion(
      this.session,
      this.baseUrl,
      {
        area: WIKI_AREA,
        locationId: WIKI_PAGES_BATCH_LOCATION_ID,
        resourceName: 'pagesBatch',
        missingLocationErrorMessage: WIKI_PAGES_BATCH_UNSUPPORTED_MESSAGE,
      },
    );

    const trimmedToken = options.continuationToken?.trim();
    const continuationToken =
      trimmedToken && trimmedToken.length > 0 ? trimmedToken : undefined;

    const req = buildListWikiPagesBatchRequest({
      baseUrl: this.baseUrl,
      project,
      wikiId,
      apiVersion,
      top: options.top,
      continuationToken,
    });
    const response =
      await this.session.requestAzureDevOps<WikiPagesBatchResponse>({
        ...req,
        context: `listing wiki pages in wiki '${wikiId}'`,
      });

    const rawItems = Array.isArray(response.data?.value)
      ? [...response.data.value]
      : [];
    const items = sortWikiPages(rawItems);
    const nextToken = extractWikiBatchContinuationToken(response);

    return {
      items,
      hasMore: Boolean(nextToken),
      ...(nextToken ? { continuationToken: nextToken } : {}),
    };
  }

  async listWikiPages(
    projectId: string,
    wikiId: string,
  ): Promise<WikiPageSummary[]> {
    const project = this.session.resolveProjectId(projectId);
    const apiVersion = await negotiateWikiApiVersion(
      this.session,
      this.baseUrl,
      {
        area: WIKI_AREA,
        locationId: WIKI_PAGES_BATCH_LOCATION_ID,
        resourceName: 'pagesBatch',
        missingLocationErrorMessage: WIKI_PAGES_BATCH_UNSUPPORTED_MESSAGE,
      },
    );

    const allPages: WikiPageSummary[] = [];
    const seenTokens = new Set<string>();
    let continuationToken: string | undefined;
    let pageCount = 0;

    do {
      if (pageCount >= MAX_WIKI_BATCH_PAGES) {
        break;
      }
      pageCount += 1;

      const req = buildListWikiPagesBatchRequest({
        baseUrl: this.baseUrl,
        project,
        wikiId,
        apiVersion,
        continuationToken,
      });
      const response =
        await this.session.requestAzureDevOps<WikiPagesBatchResponse>({
          ...req,
          context: `listing wiki pages in wiki '${wikiId}'`,
        });

      if (Array.isArray(response.data?.value)) {
        for (const page of response.data.value) {
          allPages.push(page);
        }
      }

      const nextToken = extractWikiBatchContinuationToken(response);
      if (nextToken && seenTokens.has(nextToken)) {
        throw new AzureDevOpsError(
          `Detected repeated continuation token while listing wiki pages in '${wikiId}'`,
        );
      }
      if (nextToken) {
        seenTokens.add(nextToken);
      }
      continuationToken = nextToken;
    } while (continuationToken);

    return sortWikiPages(allPages);
  }
}

export function createWikiClient(
  ctx?: ToolContext,
  options: WikiClientOptions = {},
): WikiClient {
  const session =
    ctx ??
    createSessionFromEnv({
      defaultProject: options.projectId,
    });
  if (!session.config.organizationUrl && !options.organizationId) {
    throw new AzureDevOpsValidationError('Organization URL is required');
  }
  return new WikiClient(session, options);
}
