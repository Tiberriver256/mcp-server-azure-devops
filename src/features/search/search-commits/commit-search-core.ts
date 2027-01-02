import type { AzureDevOpsBaseUrls } from '../../../shared/azure-devops-url.ts';
import { normalizeGitBranchName } from '../../../shared/domain/ado-identifiers.ts';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import type { CommitSearchRequest, SearchCommitsOptions } from '../types.ts';

const ISO_DATE_FILTER_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

function dedupeTrimmedValues(
  values: readonly string[] | undefined,
  transform?: (value: string) => string,
): string[] {
  if (!values || values.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const normalized = transform ? transform(trimmed) : trimmed;
    if (!normalized) {
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function validateIsoDateFilter(
  rawValue: string | undefined,
  fieldName: 'commitStartDate' | 'commitEndDate',
): string | undefined {
  if (rawValue === undefined) {
    return undefined;
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return undefined;
  }
  if (!ISO_DATE_FILTER_RE.test(trimmed)) {
    throw new AzureDevOpsValidationError(
      `Invalid ${fieldName} '${rawValue}': expected YYYY-MM-DD or ISO-8601 timestamp`,
    );
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) {
    throw new AzureDevOpsValidationError(
      `Invalid ${fieldName} '${rawValue}': date is out of range`,
    );
  }
  return trimmed;
}

/**
 * Pure request builder for Azure DevOps Commit Search
 * (`POST /_apis/search/commitSearchResults`).
 */
export function buildCommitSearchRequest(params: {
  readonly baseUrls: AzureDevOpsBaseUrls;
  readonly apiVersion: string;
  readonly options: SearchCommitsOptions;
  readonly defaultProject?: string | undefined;
}): {
  readonly method: 'POST';
  readonly url: string;
  readonly query: { readonly 'api-version': string };
  readonly body: CommitSearchRequest;
} {
  const { baseUrls, apiVersion, options, defaultProject } = params;
  const searchText = options.searchText.trim();
  if (!searchText) {
    throw new AzureDevOpsValidationError('searchText must not be empty');
  }

  const explicitProjectId = options.projectId?.trim() || undefined;
  const effectiveProjectId =
    explicitProjectId ??
    (baseUrls.type === 'server'
      ? (defaultProject ?? baseUrls.projectFromUrl)
      : undefined);

  if (baseUrls.type === 'server' && !effectiveProjectId) {
    throw new AzureDevOpsValidationError(
      'Project ID is required for Azure DevOps Server commit search',
    );
  }

  const filters: Record<string, string[]> = {};
  const projectNames = dedupeTrimmedValues([
    ...(effectiveProjectId ? [effectiveProjectId] : []),
    ...(options.filters?.projectName ?? []),
  ]);
  if (projectNames.length > 0) {
    filters['projectName'] = projectNames;
  }

  const repositoryNames = dedupeTrimmedValues(options.filters?.repositoryName);
  if (repositoryNames.length > 0) {
    filters['repositoryName'] = repositoryNames;
  }

  const branchNames = dedupeTrimmedValues(
    options.filters?.branchName,
    normalizeGitBranchName,
  );
  if (branchNames.length > 0) {
    filters['branchName'] = branchNames;
  }

  const authorNames = dedupeTrimmedValues(options.filters?.authorName);
  if (authorNames.length > 0) {
    filters['authorName'] = authorNames;
  }

  const commitStartDate = validateIsoDateFilter(
    options.filters?.commitStartDate,
    'commitStartDate',
  );
  const commitEndDate = validateIsoDateFilter(
    options.filters?.commitEndDate,
    'commitEndDate',
  );
  if (
    commitStartDate &&
    commitEndDate &&
    Date.parse(commitStartDate) > Date.parse(commitEndDate)
  ) {
    throw new AzureDevOpsValidationError(
      `commitStartDate ('${commitStartDate}') must not be later than commitEndDate ('${commitEndDate}')`,
    );
  }
  if (commitStartDate) {
    filters['commitStartDate'] = [commitStartDate];
  }
  if (commitEndDate) {
    filters['commitEndDate'] = [commitEndDate];
  }

  const body: CommitSearchRequest = {
    searchText,
    $skip: options.skip ?? 0,
    $top: options.top ?? 25,
    includeFacets: options.includeFacets ?? false,
    filters,
    ...(options.orderBy
      ? { $orderBy: [{ field: 'commitDate', sortOrder: options.orderBy }] }
      : {}),
  };

  const url =
    baseUrls.type === 'server' && effectiveProjectId
      ? `${baseUrls.searchBaseUrl}/${encodeURIComponent(effectiveProjectId)}/_apis/search/commitSearchResults`
      : `${baseUrls.searchBaseUrl}/_apis/search/commitSearchResults`;

  return {
    method: 'POST',
    url,
    query: { 'api-version': apiVersion },
    body,
  };
}
