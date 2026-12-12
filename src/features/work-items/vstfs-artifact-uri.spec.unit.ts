import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/azure-devops-errors.ts';
import {
  MAX_ARTIFACT_URIS,
  VSTFS_URI_PREFIX,
  buildBranchArtifactUri,
  buildCommitArtifactUri,
  buildGitArtifactUri,
  buildGitArtifactUris,
  buildPullRequestArtifactUri,
  canonicalizeArtifactUri,
  collectRepositoryIds,
  collectUniqueWorkItemIds,
  combineArtifactUris,
  isGuid,
  mapArtifactQueryResult,
  normalizeBranchName,
  normalizeGuid,
  normalizeRawArtifactUris,
  resolveGitIdsFromRepository,
} from './vstfs-artifact-uri.ts';
import type {
  GitArtifactDescriptor,
  ResolvedGitIds,
} from './vstfs-artifact-uri.ts';

const PROJECT = '11111111-2222-3333-4444-555555555555';
const REPO = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
const IDS: ResolvedGitIds = { projectGuid: PROJECT, repositoryGuid: REPO };
const SHA1 = 'ABCDEF0123456789abcdef0123456789ABCDEF01';
const SHA256 = 'a'.repeat(64);
const PR_URI = `vstfs:///Git/PullRequestId/${PROJECT}%2F${REPO.toLowerCase()}%2F42`;

void describe('vstfs-artifact-uri pure core unit tests', () => {
  void it('exposes the scheme prefix and the URI limit', () => {
    assert.strictEqual(VSTFS_URI_PREFIX, 'vstfs:///');
    assert.strictEqual(MAX_ARTIFACT_URIS, 100);
  });

  void it('recognizes GUIDs of any letter case and rejects everything else', () => {
    assert.strictEqual(isGuid(PROJECT), true);
    assert.strictEqual(isGuid(REPO), true);
    assert.strictEqual(isGuid(`${PROJECT} `), false);
    assert.strictEqual(isGuid('not-a-guid'), false);
    assert.strictEqual(isGuid('1111111-2222-3333-4444-555555555555'), false);
    assert.strictEqual(isGuid('g1111111-2222-3333-4444-555555555555'), false);
    assert.strictEqual(isGuid(''), false);
    assert.strictEqual(isGuid(undefined), false);
    assert.strictEqual(isGuid(null), false);
    assert.strictEqual(isGuid(12345), false);
  });

  void it('normalizes GUIDs to lowercase and names the label on failure', () => {
    assert.strictEqual(normalizeGuid('x', REPO), REPO.toLowerCase());
    assert.throws(
      () => normalizeGuid('projectGuid', 'nope'),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message.startsWith('projectGuid must be a GUID'),
    );
    assert.throws(
      () => normalizeGuid('projectGuid', undefined),
      AzureDevOpsValidationError,
    );
  });

  void it('canonicalizes %2f casing, letter case, and surrounding whitespace', () => {
    assert.strictEqual(
      canonicalizeArtifactUri('  VSTFS:///Git/Ref/ABC%2faBc%2fGBmain '),
      'vstfs:///git/ref/abc%2fabc%2fgbmain',
    );
    assert.strictEqual(
      canonicalizeArtifactUri('a%2Fb'),
      canonicalizeArtifactUri('A%2fB'),
    );
  });

  void it('resolves project and repository GUIDs from a repository response', () => {
    assert.deepStrictEqual(
      resolveGitIdsFromRepository('repo', {
        id: REPO,
        project: { id: PROJECT.toUpperCase() },
      }),
      { projectGuid: PROJECT, repositoryGuid: REPO.toLowerCase() },
    );
  });

  void it('throws a not-found error when the repository is missing', () => {
    for (const missing of [undefined, null]) {
      assert.throws(
        () => resolveGitIdsFromRepository('my-repo', missing),
        (error: unknown) =>
          error instanceof AzureDevOpsResourceNotFoundError &&
          error.message === "Repository 'my-repo' not found",
      );
    }
  });

  void it('throws a validation error when the repository lacks valid GUIDs', () => {
    assert.throws(
      () => resolveGitIdsFromRepository('r', { id: REPO }),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message.includes("project id of repository 'r'"),
    );
    assert.throws(
      () => resolveGitIdsFromRepository('r', { project: { id: PROJECT } }),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message.includes("id of repository 'r'"),
    );
    assert.throws(
      () => resolveGitIdsFromRepository('r', {}),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => resolveGitIdsFromRepository('r', { id: 'x', project: {} }),
      AzureDevOpsValidationError,
    );
  });

  void it('builds pull request URIs with lowercase GUIDs and %2F separators', () => {
    assert.strictEqual(buildPullRequestArtifactUri(IDS, 42), PR_URI);
  });

  void it('rejects non-positive and non-integer pull request ids', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => buildPullRequestArtifactUri(IDS, bad),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message === 'pullRequestId must be a positive integer',
      );
    }
  });

  void it('rejects invalid GUIDs in the resolved ids', () => {
    assert.throws(
      () => buildPullRequestArtifactUri({ ...IDS, projectGuid: 'bad' }, 1),
      /projectGuid must be a GUID/,
    );
    assert.throws(
      () => buildPullRequestArtifactUri({ ...IDS, repositoryGuid: 'bad' }, 1),
      /repositoryGuid must be a GUID/,
    );
    assert.throws(
      () => buildCommitArtifactUri({ ...IDS, projectGuid: 'bad' }, SHA1),
      /projectGuid must be a GUID/,
    );
    assert.throws(
      () => buildCommitArtifactUri({ ...IDS, repositoryGuid: 'bad' }, SHA1),
      /repositoryGuid must be a GUID/,
    );
    assert.throws(
      () => buildBranchArtifactUri({ ...IDS, projectGuid: 'bad' }, 'main'),
      /projectGuid must be a GUID/,
    );
    assert.throws(
      () => buildBranchArtifactUri({ ...IDS, repositoryGuid: 'bad' }, 'main'),
      /repositoryGuid must be a GUID/,
    );
  });

  void it('builds commit URIs for SHA-1 and SHA-256 ids in lowercase', () => {
    assert.strictEqual(
      buildCommitArtifactUri(IDS, `  ${SHA1}\n`),
      `vstfs:///Git/Commit/${PROJECT}%2F${REPO.toLowerCase()}%2F${SHA1.toLowerCase()}`,
    );
    assert.strictEqual(
      buildCommitArtifactUri(IDS, SHA256.toUpperCase()),
      `vstfs:///Git/Commit/${PROJECT}%2F${REPO.toLowerCase()}%2F${SHA256}`,
    );
  });

  void it('rejects abbreviated, over-long, and non-hex commit ids', () => {
    for (const bad of [
      '',
      'abc1234',
      'a'.repeat(39),
      'a'.repeat(41),
      'a'.repeat(63),
      'a'.repeat(65),
      `${'a'.repeat(39)}g`,
    ]) {
      assert.throws(
        () => buildCommitArtifactUri(IDS, bad),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message.startsWith('commitId must be a full 40-character'),
      );
    }
  });

  void it('strips the refs/heads/ prefix exactly once and trims', () => {
    assert.strictEqual(normalizeBranchName('main'), 'main');
    assert.strictEqual(normalizeBranchName('  refs/heads/main '), 'main');
    assert.strictEqual(
      normalizeBranchName('refs/heads/feature/x'),
      'feature/x',
    );
    assert.strictEqual(
      normalizeBranchName('refs/heads/refs/heads/x'),
      'refs/heads/x',
    );
    assert.strictEqual(normalizeBranchName('refs/tags/v1'), 'refs/tags/v1');
  });

  void it('rejects empty branch names, also after prefix stripping', () => {
    for (const bad of ['', '   ', 'refs/heads/', ' refs/heads/ ']) {
      assert.throws(
        () => normalizeBranchName(bad),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message === 'branchName must not be empty',
      );
    }
  });

  void it('builds branch URIs with GB prefix and %2F-encoded slashes', () => {
    const base = `vstfs:///Git/Ref/${PROJECT}%2F${REPO.toLowerCase()}%2FGB`;
    assert.strictEqual(buildBranchArtifactUri(IDS, 'main'), `${base}main`);
    assert.strictEqual(
      buildBranchArtifactUri(IDS, 'refs/heads/main'),
      `${base}main`,
    );
    assert.strictEqual(
      buildBranchArtifactUri(IDS, 'refs/heads/feature/a b#c'),
      `${base}feature%2Fa%20b%23c`,
    );
  });

  void it('dispatches buildGitArtifactUri by descriptor kind', () => {
    assert.strictEqual(
      buildGitArtifactUri(
        { kind: 'pullRequest', repositoryId: 'r', pullRequestId: 42 },
        IDS,
      ),
      PR_URI,
    );
    assert.strictEqual(
      buildGitArtifactUri(
        { kind: 'commit', repositoryId: 'r', commitId: SHA1 },
        IDS,
      ),
      buildCommitArtifactUri(IDS, SHA1),
    );
    assert.strictEqual(
      buildGitArtifactUri(
        { kind: 'branch', repositoryId: 'r', branchName: 'a/b' },
        IDS,
      ),
      buildBranchArtifactUri(IDS, 'a/b'),
    );
  });

  void it('builds many artifact URIs and looks repositories up by trimmed id', () => {
    const map = new Map<string, ResolvedGitIds>([['repo', IDS]]);
    assert.deepStrictEqual(buildGitArtifactUris(undefined, map), []);
    assert.deepStrictEqual(buildGitArtifactUris([], map), []);
    const descriptors: GitArtifactDescriptor[] = [
      { kind: 'pullRequest', repositoryId: ' repo ', pullRequestId: 42 },
      { kind: 'branch', repositoryId: 'repo', branchName: 'main' },
    ];
    assert.deepStrictEqual(buildGitArtifactUris(descriptors, map), [
      PR_URI,
      buildBranchArtifactUri(IDS, 'main'),
    ]);
  });

  void it('fails when a repository was not resolved', () => {
    assert.throws(
      () =>
        buildGitArtifactUris(
          [{ kind: 'pullRequest', repositoryId: ' other ', pullRequestId: 1 }],
          new Map(),
        ),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message ===
          "Repository 'other' was not resolved to project and repository GUIDs",
    );
  });

  void it('normalizes raw URIs: trim, scheme check, case-insensitive dedupe', () => {
    assert.deepStrictEqual(normalizeRawArtifactUris(undefined), []);
    assert.deepStrictEqual(normalizeRawArtifactUris([]), []);
    assert.deepStrictEqual(
      normalizeRawArtifactUris([
        ' vstfs:///Git/Commit/AA%2fBB ',
        'VSTFS:///git/commit/aa%2Fbb',
        'vstfs:///Other/1',
      ]),
      ['vstfs:///Git/Commit/AA%2fBB', 'vstfs:///Other/1'],
    );
  });

  void it('rejects raw URIs with a wrong scheme or no body', () => {
    for (const bad of [
      '',
      '   ',
      'http://x',
      'vstfs://x',
      'vstfs:///',
      ' vstfs:/// ',
    ]) {
      assert.throws(
        () => normalizeRawArtifactUris(['vstfs:///ok/1', bad]),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message.includes(`(received '${bad.trim()}')`),
      );
    }
  });

  void it('collects distinct trimmed repository ids in first-seen order', () => {
    assert.deepStrictEqual(collectRepositoryIds(undefined), []);
    assert.deepStrictEqual(collectRepositoryIds([]), []);
    assert.deepStrictEqual(
      collectRepositoryIds([
        { kind: 'pullRequest', repositoryId: ' b ', pullRequestId: 1 },
        { kind: 'branch', repositoryId: 'a', branchName: 'x' },
        { kind: 'commit', repositoryId: 'b', commitId: SHA1 },
        { kind: 'branch', repositoryId: 'B', branchName: 'x' },
      ]),
      ['b', 'a', 'B'],
    );
  });

  void it('rejects blank repository ids', () => {
    for (const blank of ['', '   ']) {
      assert.throws(
        () =>
          collectRepositoryIds([
            { kind: 'branch', repositoryId: blank, branchName: 'x' },
          ]),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message ===
            'gitArtifacts entries require a non-empty repositoryId',
      );
    }
  });

  void it('combines raw and built URIs into one deduplicated list', () => {
    assert.deepStrictEqual(
      combineArtifactUris(['vstfs:///a/1', PR_URI.toUpperCase()], [PR_URI]),
      ['vstfs:///a/1', PR_URI.toUpperCase()],
    );
    assert.deepStrictEqual(combineArtifactUris([], ['vstfs:///a/1']), [
      'vstfs:///a/1',
    ]);
  });

  void it('rejects empty combinations', () => {
    assert.throws(
      () => combineArtifactUris([], []),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message ===
          'Provide at least one artifactUris entry or gitArtifacts entry',
    );
  });

  void it('accepts exactly 100 URIs and rejects 101', () => {
    const make = (count: number) =>
      Array.from({ length: count }, (_, i) => `vstfs:///a/${i}`);
    assert.strictEqual(combineArtifactUris(make(100), []).length, 100);
    assert.strictEqual(combineArtifactUris(make(60), make(100)).length, 100);
    assert.throws(
      () => combineArtifactUris(make(100), ['vstfs:///a/extra']),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message.includes('At most 100') &&
        error.message.includes('received 101'),
    );
  });

  void it('maps query results in request order with case-insensitive keys', () => {
    const requested = [
      'vstfs:///Git/Commit/AA%2fBB',
      'vstfs:///Git/Ref/none',
      'vstfs:///Git/PullRequestId/X',
    ];
    assert.deepStrictEqual(
      mapArtifactQueryResult(requested, {
        artifactUrisQueryResult: {
          'VSTFS:///git/commit/aa%2Fbb': [{ id: 3 }, { id: 1 }],
          'vstfs:///git/pullrequestid/x': [{ id: 9 }],
        },
      }),
      [
        { artifactUri: requested[0], workItemIds: [3, 1] },
        { artifactUri: requested[1], workItemIds: [] },
        { artifactUri: requested[2], workItemIds: [9] },
      ],
    );
  });

  void it('skips null refs, missing, invalid, and duplicate ids', () => {
    const uri = 'vstfs:///a/1';
    assert.deepStrictEqual(
      mapArtifactQueryResult([uri], {
        artifactUrisQueryResult: {
          [uri]: [
            null,
            undefined,
            {},
            { id: 0 },
            { id: -4 },
            { id: 1.5 },
            { id: Number.NaN },
            { id: '7' as unknown as number },
            { id: 5 },
            { id: 5 },
            { id: 6 },
          ],
        },
      }),
      [{ artifactUri: uri, workItemIds: [5, 6] }],
    );
  });

  void it('handles undefined results and missing dictionaries', () => {
    assert.deepStrictEqual(
      mapArtifactQueryResult(['vstfs:///a/1'], undefined),
      [{ artifactUri: 'vstfs:///a/1', workItemIds: [] }],
    );
    assert.deepStrictEqual(mapArtifactQueryResult(['vstfs:///a/1'], {}), [
      { artifactUri: 'vstfs:///a/1', workItemIds: [] },
    ]);
    assert.deepStrictEqual(mapArtifactQueryResult([], {}), []);
  });

  void it('flattens matches into unique work item ids in first-seen order', () => {
    assert.deepStrictEqual(collectUniqueWorkItemIds([]), []);
    assert.deepStrictEqual(
      collectUniqueWorkItemIds([
        { artifactUri: 'a', workItemIds: [3, 1] },
        { artifactUri: 'b', workItemIds: [] },
        { artifactUri: 'c', workItemIds: [1, 2, 3, 2] },
      ]),
      [3, 1, 2],
    );
  });
});
