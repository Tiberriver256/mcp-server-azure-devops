import { normalizeGitBranchName } from '../../shared/domain/ado-identifiers.ts';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/azure-devops-errors.ts';

export const VSTFS_URI_PREFIX = 'vstfs:///';
export const MAX_ARTIFACT_URIS = 100;

const GUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMMIT_ID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

export type GitArtifactDescriptor =
  | {
      readonly kind: 'pullRequest';
      readonly repositoryId: string;
      readonly pullRequestId: number;
    }
  | {
      readonly kind: 'commit';
      readonly repositoryId: string;
      readonly commitId: string;
    }
  | {
      readonly kind: 'branch';
      readonly repositoryId: string;
      readonly branchName: string;
    };

export interface ResolvedGitIds {
  readonly projectGuid: string;
  readonly repositoryGuid: string;
}

export interface ArtifactWorkItemMatch {
  readonly artifactUri: string;
  readonly workItemIds: readonly number[];
}

export interface ArtifactQueryResultLike {
  readonly artifactUrisQueryResult?: Readonly<
    Record<string, ReadonlyArray<{ readonly id?: number } | null | undefined>>
  >;
}

export function isGuid(value: unknown): value is string {
  return typeof value === 'string' && GUID_RE.test(value);
}

/**
 * Validate a GUID and return its canonical lowercase form.
 */
export function normalizeGuid(label: string, value: unknown): string {
  if (!isGuid(value)) {
    throw new AzureDevOpsValidationError(
      `${label} must be a GUID (for example 11111111-2222-3333-4444-555555555555)`,
    );
  }
  return value.toLowerCase();
}

/**
 * Compare artifact URIs without regard to `%2F` casing or GUID casing, which
 * Azure DevOps Services and Server emit inconsistently.
 */
export function canonicalizeArtifactUri(uri: string): string {
  return uri.trim().toLowerCase();
}

export interface RepositoryLike {
  readonly id?: string;
  readonly project?: { readonly id?: string };
}

/**
 * Extract and validate the project and repository GUIDs from a Git API
 * `GitRepository` response.
 */
export function resolveGitIdsFromRepository(
  repositoryId: string,
  repository: RepositoryLike | null | undefined,
): ResolvedGitIds {
  if (!repository) {
    throw new AzureDevOpsResourceNotFoundError(
      `Repository '${repositoryId}' not found`,
    );
  }
  return {
    projectGuid: normalizeGuid(
      `project id of repository '${repositoryId}'`,
      repository.project?.id,
    ),
    repositoryGuid: normalizeGuid(
      `id of repository '${repositoryId}'`,
      repository.id,
    ),
  };
}

function requirePositiveInteger(label: string, value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new AzureDevOpsValidationError(`${label} must be a positive integer`);
  }
  return value;
}

export function buildPullRequestArtifactUri(
  ids: ResolvedGitIds,
  pullRequestId: number,
): string {
  const projectGuid = normalizeGuid('projectGuid', ids.projectGuid);
  const repositoryGuid = normalizeGuid('repositoryGuid', ids.repositoryGuid);
  const prId = requirePositiveInteger('pullRequestId', pullRequestId);
  return `${VSTFS_URI_PREFIX}Git/PullRequestId/${projectGuid}%2F${repositoryGuid}%2F${prId}`;
}

export function buildCommitArtifactUri(
  ids: ResolvedGitIds,
  commitId: string,
): string {
  const projectGuid = normalizeGuid('projectGuid', ids.projectGuid);
  const repositoryGuid = normalizeGuid('repositoryGuid', ids.repositoryGuid);
  const trimmed = commitId.trim();
  if (!COMMIT_ID_RE.test(trimmed)) {
    throw new AzureDevOpsValidationError(
      'commitId must be a full 40-character (SHA-1) or 64-character (SHA-256) hexadecimal commit hash',
    );
  }
  return `${VSTFS_URI_PREFIX}Git/Commit/${projectGuid}%2F${repositoryGuid}%2F${trimmed.toLowerCase()}`;
}

/**
 * Strip an optional `refs/heads/` prefix so `main` and `refs/heads/main`
 * produce the same artifact URI.
 */
export function normalizeBranchName(branchName: string): string {
  const bare = normalizeGitBranchName(branchName);
  if (bare.length === 0) {
    throw new AzureDevOpsValidationError('branchName must not be empty');
  }
  return bare;
}

export function buildBranchArtifactUri(
  ids: ResolvedGitIds,
  branchName: string,
): string {
  const projectGuid = normalizeGuid('projectGuid', ids.projectGuid);
  const repositoryGuid = normalizeGuid('repositoryGuid', ids.repositoryGuid);
  const bare = normalizeBranchName(branchName);
  return `${VSTFS_URI_PREFIX}Git/Ref/${projectGuid}%2F${repositoryGuid}%2FGB${encodeURIComponent(bare)}`;
}

/**
 * Build the canonical `vstfs:///Git/...` artifact URI for a structured Git
 * artifact once its project and repository GUIDs are known.
 */
export function buildGitArtifactUri(
  descriptor: GitArtifactDescriptor,
  ids: ResolvedGitIds,
): string {
  switch (descriptor.kind) {
    case 'pullRequest':
      return buildPullRequestArtifactUri(ids, descriptor.pullRequestId);
    case 'commit':
      return buildCommitArtifactUri(ids, descriptor.commitId);
    case 'branch':
      return buildBranchArtifactUri(ids, descriptor.branchName);
  }
}

/**
 * Build canonical URIs for structured Git artifacts, looking up each
 * artifact's resolved GUIDs by its (trimmed) `repositoryId`.
 */
export function buildGitArtifactUris(
  descriptors: readonly GitArtifactDescriptor[] | undefined,
  idsByRepository: ReadonlyMap<string, ResolvedGitIds>,
): string[] {
  return (descriptors ?? []).map((descriptor) => {
    const repositoryId = descriptor.repositoryId.trim();
    const ids = idsByRepository.get(repositoryId);
    if (!ids) {
      throw new AzureDevOpsValidationError(
        `Repository '${repositoryId}' was not resolved to project and repository GUIDs`,
      );
    }
    return buildGitArtifactUri(descriptor, ids);
  });
}

/**
 * Trim, validate (`vstfs:///` scheme), and deduplicate raw artifact URIs while
 * preserving first-seen order.
 */
export function normalizeRawArtifactUris(
  uris: readonly string[] | undefined,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of uris ?? []) {
    const trimmed = raw.trim();
    if (
      !trimmed.toLowerCase().startsWith(VSTFS_URI_PREFIX) ||
      trimmed.length === VSTFS_URI_PREFIX.length
    ) {
      throw new AzureDevOpsValidationError(
        `artifactUris entries must be non-empty vstfs:/// URIs (received '${trimmed}')`,
      );
    }
    const key = canonicalizeArtifactUri(trimmed);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Return the distinct repository identifiers (preserving first-seen order)
 * that must be resolved to GUIDs before structured artifacts can be built.
 */
export function collectRepositoryIds(
  gitArtifacts: readonly GitArtifactDescriptor[] | undefined,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const artifact of gitArtifacts ?? []) {
    const repositoryId = artifact.repositoryId.trim();
    if (!repositoryId) {
      throw new AzureDevOpsValidationError(
        'gitArtifacts entries require a non-empty repositoryId',
      );
    }
    if (!seen.has(repositoryId)) {
      seen.add(repositoryId);
      ids.push(repositoryId);
    }
  }
  return ids;
}

/**
 * Combine raw and structured artifact URIs into one deduplicated list and
 * enforce `1..MAX_ARTIFACT_URIS` entries.
 */
export function combineArtifactUris(
  rawUris: readonly string[],
  builtUris: readonly string[],
): string[] {
  const combined = normalizeRawArtifactUris([...rawUris, ...builtUris]);
  if (combined.length === 0) {
    throw new AzureDevOpsValidationError(
      'Provide at least one artifactUris entry or gitArtifacts entry',
    );
  }
  if (combined.length > MAX_ARTIFACT_URIS) {
    throw new AzureDevOpsValidationError(
      `At most ${MAX_ARTIFACT_URIS} distinct artifact URIs are supported per request (received ${combined.length})`,
    );
  }
  return combined;
}

/**
 * Map the `artifactUrisQueryResult` dictionary back onto the requested URIs in
 * request order, matching keys case-insensitively and returning unique valid
 * work item IDs per artifact.
 */
export function mapArtifactQueryResult(
  requestedUris: readonly string[],
  result: ArtifactQueryResultLike | undefined,
): ArtifactWorkItemMatch[] {
  const byCanonicalKey = new Map<
    string,
    ReadonlyArray<{ readonly id?: number } | null | undefined>
  >();
  for (const [key, refs] of Object.entries(
    result?.artifactUrisQueryResult ?? {},
  )) {
    byCanonicalKey.set(canonicalizeArtifactUri(key), refs);
  }

  return requestedUris.map((artifactUri) => {
    const refs = byCanonicalKey.get(canonicalizeArtifactUri(artifactUri)) ?? [];
    const workItemIds: number[] = [];
    const seenIds = new Set<number>();
    for (const ref of refs) {
      const id = ref?.id;
      if (
        typeof id === 'number' &&
        Number.isInteger(id) &&
        id > 0 &&
        !seenIds.has(id)
      ) {
        seenIds.add(id);
        workItemIds.push(id);
      }
    }
    return { artifactUri, workItemIds };
  });
}

/**
 * Flatten per-artifact matches into a unique work item ID list in first-seen
 * order.
 */
export function collectUniqueWorkItemIds(
  matches: readonly ArtifactWorkItemMatch[],
): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const match of matches) {
    for (const id of match.workItemIds) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}
