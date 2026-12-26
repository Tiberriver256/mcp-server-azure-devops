import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  ARTIFACT_LINK_REL,
  PULL_REQUEST_LINK_NAME,
  findArtifactLinkIndexes,
  planGuidResolution,
  planPullRequestLink,
} from './pr-link-core.ts';

const PROJECT = '11111111-2222-3333-4444-555555555555';
const REPO = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
const URI = `vstfs:///Git/PullRequestId/${PROJECT}%2F${REPO.toLowerCase()}%2F7`;

void describe('pr-link-core pure core unit tests', () => {
  void it('exposes the relation constants', () => {
    assert.strictEqual(ARTIFACT_LINK_REL, 'ArtifactLink');
    assert.strictEqual(PULL_REQUEST_LINK_NAME, 'Pull Request');
  });

  void it('uses pre-resolved GUIDs when both are present, normalized to lowercase', () => {
    assert.deepStrictEqual(
      planGuidResolution(undefined, {
        projectGuid: PROJECT.toUpperCase(),
        repositoryGuid: REPO,
      }),
      {
        resolved: true,
        ids: { projectGuid: PROJECT, repositoryGuid: REPO.toLowerCase() },
      },
    );
    assert.deepStrictEqual(
      planGuidResolution('ignored', {
        projectGuid: PROJECT,
        repositoryGuid: REPO,
      }).resolved,
      true,
    );
  });

  void it('rejects invalid pre-resolved GUIDs', () => {
    assert.throws(
      () =>
        planGuidResolution('r', { projectGuid: 'bad', repositoryGuid: REPO }),
      /projectGuid must be a GUID/,
    );
    assert.throws(
      () =>
        planGuidResolution('r', {
          projectGuid: PROJECT,
          repositoryGuid: 'bad',
        }),
      /repositoryGuid must be a GUID/,
    );
  });

  void it('rejects a lone GUID', () => {
    for (const guids of [{ projectGuid: PROJECT }, { repositoryGuid: REPO }]) {
      assert.throws(
        () => planGuidResolution('repo', guids),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message ===
            'projectGuid and repositoryGuid must be provided together',
      );
    }
  });

  void it('asks for resolution by trimmed repositoryId when no GUIDs are given', () => {
    assert.deepStrictEqual(planGuidResolution('  my-repo ', {}), {
      resolved: false,
      repositoryId: 'my-repo',
    });
  });

  void it('requires a repositoryId when no GUIDs are given', () => {
    for (const missing of [undefined, '', '   ']) {
      assert.throws(
        () => planGuidResolution(missing, {}),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message.startsWith('repositoryId is required'),
      );
    }
  });

  void it('finds ArtifactLink relation indexes case-insensitively (including duplicates) and returns [] otherwise', () => {
    const relations = [
      { rel: 'Hyperlink', url: URI },
      { rel: ARTIFACT_LINK_REL },
      { rel: ARTIFACT_LINK_REL, url: 'vstfs:///other/1' },
      {
        rel: ARTIFACT_LINK_REL,
        url: URI.toUpperCase().replaceAll('%2F', '%2f'),
      },
      { rel: ARTIFACT_LINK_REL, url: `  ${URI}  ` },
    ];
    assert.deepStrictEqual(findArtifactLinkIndexes(relations, URI), [3, 4]);
    assert.deepStrictEqual(
      findArtifactLinkIndexes(relations, '  vstfs:///OTHER/1 '),
      [2],
    );
    assert.deepStrictEqual(
      findArtifactLinkIndexes(relations, 'vstfs:///none'),
      [],
    );
    assert.deepStrictEqual(findArtifactLinkIndexes([], URI), []);
    assert.deepStrictEqual(findArtifactLinkIndexes(undefined, URI), []);
    assert.deepStrictEqual(findArtifactLinkIndexes(null, URI), []);
    assert.deepStrictEqual(
      findArtifactLinkIndexes([{ rel: 'Hyperlink', url: URI }], URI),
      [],
    );
  });

  void it('plans an add with a rev guard', () => {
    assert.deepStrictEqual(planPullRequestLink('add', URI, [], 12), {
      changed: true,
      outcome: 'linked',
      document: [
        { op: 'test', path: '/rev', value: 12 },
        {
          op: 'add',
          path: '/relations/-',
          value: {
            rel: 'ArtifactLink',
            url: URI,
            attributes: { name: 'Pull Request' },
          },
        },
      ],
    });
  });

  void it('plans an add without a guard when rev is absent, including rev 0', () => {
    const plan = planPullRequestLink('add', URI, undefined);
    assert.ok(plan.changed);
    assert.strictEqual(plan.document.length, 1);
    assert.strictEqual(plan.document[0]?.op, 'add');
    const zero = planPullRequestLink('add', URI, null, 0);
    assert.ok(zero.changed);
    assert.deepStrictEqual(zero.document[0], {
      op: 'test',
      path: '/rev',
      value: 0,
    });
  });

  void it('does nothing when the link already exists', () => {
    assert.deepStrictEqual(
      planPullRequestLink(
        'add',
        URI,
        [{ rel: ARTIFACT_LINK_REL, url: URI.toUpperCase() }],
        3,
      ),
      { changed: false, outcome: 'already-linked' },
    );
  });

  void it('plans a remove at the matching index with a rev guard', () => {
    assert.deepStrictEqual(
      planPullRequestLink(
        'remove',
        URI,
        [
          { rel: 'Hyperlink', url: 'http://x' },
          { rel: ARTIFACT_LINK_REL, url: URI },
        ],
        5,
      ),
      {
        changed: true,
        outcome: 'unlinked',
        document: [
          { op: 'test', path: '/rev', value: 5 },
          { op: 'remove', path: '/relations/1' },
        ],
      },
    );
  });

  void it('plans a remove without a guard when rev is absent', () => {
    assert.deepStrictEqual(
      planPullRequestLink('remove', URI, [
        { rel: ARTIFACT_LINK_REL, url: URI },
      ]),
      {
        changed: true,
        outcome: 'unlinked',
        document: [{ op: 'remove', path: '/relations/0' }],
      },
    );
  });

  void it('does nothing when removing a link that does not exist', () => {
    assert.deepStrictEqual(planPullRequestLink('remove', URI, undefined, 1), {
      changed: false,
      outcome: 'not-linked',
    });
    assert.deepStrictEqual(planPullRequestLink('remove', URI, [], 1), {
      changed: false,
      outcome: 'not-linked',
    });
  });

  void it('removes every duplicate relation, highest index first', () => {
    assert.deepStrictEqual(
      planPullRequestLink(
        'remove',
        URI,
        [
          { rel: ARTIFACT_LINK_REL, url: URI },
          { rel: 'Hyperlink', url: 'https://example.com' },
          { rel: ARTIFACT_LINK_REL, url: URI },
        ],
        4,
      ),
      {
        changed: true,
        outcome: 'unlinked',
        document: [
          { op: 'test', path: '/rev', value: 4 },
          { op: 'remove', path: '/relations/2' },
          { op: 'remove', path: '/relations/0' },
        ],
      },
    );
  });
});
