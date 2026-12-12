import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  canonicalizeArtifactUri,
  normalizeGuid,
} from './vstfs-artifact-uri.ts';
import type { ResolvedGitIds } from './vstfs-artifact-uri.ts';
import type { WorkItemPatchOperation } from './work-item-patch-core.ts';

export const ARTIFACT_LINK_REL = 'ArtifactLink';
export const PULL_REQUEST_LINK_NAME = 'Pull Request';

export type PullRequestLinkAction = 'add' | 'remove';

export interface RelationLike {
  readonly rel?: string;
  readonly url?: string;
}

export interface PullRequestLinkGuids {
  readonly projectGuid?: string;
  readonly repositoryGuid?: string;
}

export type PullRequestLinkOutcome =
  | 'linked'
  | 'already-linked'
  | 'unlinked'
  | 'not-linked';

export type PullRequestLinkPlan =
  | { readonly changed: false; readonly outcome: PullRequestLinkOutcome }
  | {
      readonly changed: true;
      readonly outcome: PullRequestLinkOutcome;
      readonly document: WorkItemPatchOperation[];
    };

/**
 * Decide whether GUID resolution through the Git API is needed. Pre-resolved
 * GUIDs are used only when both are present and valid; otherwise `repositoryId`
 * is required so the caller can look both up.
 */
export function planGuidResolution(
  repositoryId: string | undefined,
  guids: PullRequestLinkGuids,
):
  | { readonly resolved: true; readonly ids: ResolvedGitIds }
  | { readonly resolved: false; readonly repositoryId: string } {
  if (guids.projectGuid !== undefined && guids.repositoryGuid !== undefined) {
    return {
      resolved: true,
      ids: {
        projectGuid: normalizeGuid('projectGuid', guids.projectGuid),
        repositoryGuid: normalizeGuid('repositoryGuid', guids.repositoryGuid),
      },
    };
  }
  if (guids.projectGuid !== undefined || guids.repositoryGuid !== undefined) {
    throw new AzureDevOpsValidationError(
      'projectGuid and repositoryGuid must be provided together',
    );
  }
  const trimmed = repositoryId?.trim();
  if (!trimmed) {
    throw new AzureDevOpsValidationError(
      'repositoryId is required unless both projectGuid and repositoryGuid are provided',
    );
  }
  return { resolved: false, repositoryId: trimmed };
}

/**
 * Find the indexes of every `ArtifactLink` relation that points at
 * `artifactUri`, in ascending order.
 */
export function findArtifactLinkIndexes(
  relations: readonly RelationLike[] | null | undefined,
  artifactUri: string,
): number[] {
  const target = canonicalizeArtifactUri(artifactUri);
  const indexes: number[] = [];
  (relations ?? []).forEach((relation, index) => {
    if (
      relation.rel === ARTIFACT_LINK_REL &&
      typeof relation.url === 'string' &&
      canonicalizeArtifactUri(relation.url) === target
    ) {
      indexes.push(index);
    }
  });
  return indexes;
}

/**
 * Find the index of the first `ArtifactLink` relation that points at
 * `artifactUri`, or `-1` when absent.
 */
export function findArtifactLinkIndex(
  relations: readonly RelationLike[] | null | undefined,
  artifactUri: string,
): number {
  return findArtifactLinkIndexes(relations, artifactUri)[0] ?? -1;
}

/**
 * Plan the JSON Patch needed to add or remove a pull request `ArtifactLink`.
 * Returns `changed: false` when the work item already matches the desired
 * state, so repeat calls converge without writes. A remove deletes every
 * matching relation, highest index first so earlier indexes stay valid. Changes are guarded with a
 * `test` on `/rev` so a concurrent edit cannot shift the `/relations/{index}`
 * path under a remove.
 */
export function planPullRequestLink(
  action: PullRequestLinkAction,
  artifactUri: string,
  relations: readonly RelationLike[] | null | undefined,
  rev?: number,
): PullRequestLinkPlan {
  const indexes = findArtifactLinkIndexes(relations, artifactUri);
  const guard: WorkItemPatchOperation[] =
    rev === undefined ? [] : [{ op: 'test', path: '/rev', value: rev }];

  if (action === 'add') {
    if (indexes.length > 0) {
      return { changed: false, outcome: 'already-linked' };
    }
    return {
      changed: true,
      outcome: 'linked',
      document: [
        ...guard,
        {
          op: 'add',
          path: '/relations/-',
          value: {
            rel: ARTIFACT_LINK_REL,
            url: artifactUri,
            attributes: { name: PULL_REQUEST_LINK_NAME },
          },
        },
      ],
    };
  }

  if (indexes.length === 0) {
    return { changed: false, outcome: 'not-linked' };
  }
  return {
    changed: true,
    outcome: 'unlinked',
    document: [
      ...guard,
      ...indexes.toReversed().map((index): WorkItemPatchOperation => ({
        op: 'remove',
        path: `/relations/${index}`,
      })),
    ],
  };
}
