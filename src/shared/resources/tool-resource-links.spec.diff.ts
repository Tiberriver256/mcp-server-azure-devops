import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  parseAdoEventResourceUri,
  parseAdoResourceUri,
} from './ado-resource-uri.ts';
import { deriveToolResourceLinks } from './tool-resource-links.ts';

/**
 * Independent RFC 3986 / ado:// template parser oracle (does not call SUT builders/parsers).
 */
function oracleParseAdoUri(uri: string):
  | {
      readonly family: 'repo';
      readonly organization: string;
      readonly project: string;
      readonly repository: string;
      readonly path: string;
      readonly refKind: 'default' | 'branch' | 'commit' | 'tag' | 'pullrequest';
      readonly refValue?: string | number;
    }
  | {
      readonly family: 'event';
      readonly organization: string;
      readonly project: string;
      readonly kind: 'pull-request' | 'pipeline' | 'work-item';
      readonly id: number;
    } {
  assert.ok(uri.startsWith('ado://'), `Expected ado:// scheme in ${uri}`);
  const parsedUrl = new URL(uri);
  assert.strictEqual(parsedUrl.protocol, 'ado:');
  const segments = uri.slice('ado://'.length).split('/').filter(Boolean);
  assert.ok(segments.length >= 4, `Expected >= 4 segments in ${uri}`);

  const [rawOrg, rawProject, rawThird, rawFourth, rawFifth] = segments;
  assert.ok(
    rawOrg !== undefined &&
      rawProject !== undefined &&
      rawThird !== undefined &&
      rawFourth !== undefined,
    `Expected >= 4 segments in ${uri}`,
  );

  const organization = decodeURIComponent(rawOrg);
  const project = decodeURIComponent(rawProject);
  const third = decodeURIComponent(rawThird);

  if (third === 'events') {
    const kindSeg = decodeURIComponent(rawFourth);
    assert.ok(rawFifth !== undefined, `Expected event ID segment in ${uri}`);
    const id = Number.parseInt(decodeURIComponent(rawFifth), 10);
    if (kindSeg === 'pull-requests') {
      return {
        family: 'event',
        organization,
        project,
        kind: 'pull-request',
        id,
      };
    }
    if (kindSeg === 'pipelines') {
      return { family: 'event', organization, project, kind: 'pipeline', id };
    }
    if (kindSeg === 'work-items') {
      return { family: 'event', organization, project, kind: 'work-item', id };
    }
    throw new Error(`Unexpected event kind: ${kindSeg}`);
  }

  const repository = third;
  const selector = decodeURIComponent(rawFourth);
  if (selector === 'contents') {
    const fileSegs = segments.slice(4).map((s) => decodeURIComponent(s));
    return {
      family: 'repo',
      organization,
      project,
      repository,
      path: fileSegs.length > 0 ? `/${fileSegs.join('/')}` : '/',
      refKind: 'default',
    };
  }

  const contentsIdx = segments.indexOf('contents', 4);
  assert.ok(contentsIdx > 4, `Expected literal contents delimiter in ${uri}`);
  const refValue = segments
    .slice(4, contentsIdx)
    .map((s) => decodeURIComponent(s))
    .join('/');
  const fileSegs = segments
    .slice(contentsIdx + 1)
    .map((s) => decodeURIComponent(s));
  const path = fileSegs.length > 0 ? `/${fileSegs.join('/')}` : '/';

  if (selector === 'branches') {
    return {
      family: 'repo',
      organization,
      project,
      repository,
      path,
      refKind: 'branch',
      refValue,
    };
  }
  if (selector === 'commits') {
    return {
      family: 'repo',
      organization,
      project,
      repository,
      path,
      refKind: 'commit',
      refValue,
    };
  }
  if (selector === 'tags') {
    return {
      family: 'repo',
      organization,
      project,
      repository,
      path,
      refKind: 'tag',
      refValue,
    };
  }
  if (selector === 'pullrequests') {
    return {
      family: 'repo',
      organization,
      project,
      repository,
      path,
      refKind: 'pullrequest',
      refValue: Number.parseInt(refValue, 10),
    };
  }
  throw new Error(`Unexpected selector: ${selector}`);
}

const orgArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,14}$/);
const nameArb = fc
  .stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,14}$/)
  .filter((s) => s !== '.' && s !== '..' && s !== 'events' && s.trim() === s);
const slashedRefArb = fc
  .array(fc.oneof(nameArb, fc.constant('contents')), {
    minLength: 1,
    maxLength: 3,
  })
  .map((parts) => parts.join('/'));
const filePathArb = fc
  .array(nameArb, { minLength: 1, maxLength: 3 })
  .map((parts) => `/${parts.join('/')}`);
const idArb = fc.integer({ min: 1, max: 500_000 });

void describe('tool-resource-links differential tests vs parseAdoResourceUri and independent URI oracle', () => {
  void it('all resource_link URIs across all 5 tools round-trip identically through parseAdoResourceUri/parseAdoEventResourceUri and the independent oracle', async () => {
    await fc.assert(
      fc.property(
        orgArb,
        nameArb,
        nameArb,
        filePathArb,
        slashedRefArb,
        fc.constantFrom('branch', 'commit', 'tag'),
        idArb,
        (org, project, repo, path, refVal, versionType, id) => {
          const cases = [
            ...deriveToolResourceLinks({
              toolName: 'get_file_content',
              rawArgs: {
                organizationId: org,
                projectId: project,
                repositoryId: repo,
                path,
              },
              resultText: JSON.stringify({ content: 'x', isDirectory: false }),
            }),
            ...deriveToolResourceLinks({
              toolName: 'get_file_content',
              rawArgs: {
                organizationId: org,
                projectId: project,
                repositoryId: repo,
                path,
                versionType,
                version: versionType === 'commit' ? 'deadbeef1234' : refVal,
              },
              resultText: JSON.stringify({ content: 'x', isDirectory: false }),
            }),
            ...deriveToolResourceLinks({
              toolName: 'get_wiki_page',
              rawArgs: {
                organizationId: org,
                projectId: project,
                wikiId: `${repo}.wiki`,
                pagePath: path,
              },
              resultText: '# Page',
            }),
            ...deriveToolResourceLinks({
              toolName: 'get_pull_request',
              rawArgs: {
                organizationId: org,
                projectId: project,
                pullRequestId: id,
              },
              resultText: JSON.stringify({
                pullRequestId: id,
                repository: { name: repo, project: { name: project } },
              }),
              eventsEnabled: true,
            }),
            ...deriveToolResourceLinks({
              toolName: 'get_work_item',
              rawArgs: { workItemId: id },
              resultText: JSON.stringify({
                id,
                fields: { 'System.TeamProject': project },
              }),
              organization: org,
              eventsEnabled: true,
            }),
            ...deriveToolResourceLinks({
              toolName: 'get_pipeline_run',
              rawArgs: { projectId: project, runId: id },
              resultText: JSON.stringify({ id }),
              organization: org,
              eventsEnabled: true,
            }),
          ];

          assert.strictEqual(cases.length, 7);

          for (const link of cases) {
            const oracle = oracleParseAdoUri(link.uri);
            if (oracle.family === 'repo') {
              const sut = parseAdoResourceUri(link.uri);
              assert.strictEqual(sut.organization, oracle.organization);
              assert.strictEqual(sut.project, oracle.project);
              assert.strictEqual(sut.repository, oracle.repository);
              assert.strictEqual(sut.path, oracle.path);
              assert.strictEqual(sut.ref.kind, oracle.refKind);
              if (sut.ref.kind === 'branch') {
                assert.strictEqual(sut.ref.branch, oracle.refValue);
              } else if (sut.ref.kind === 'commit') {
                assert.strictEqual(sut.ref.commit, oracle.refValue);
              } else if (sut.ref.kind === 'tag') {
                assert.strictEqual(sut.ref.tag, oracle.refValue);
              } else if (sut.ref.kind === 'pullrequest') {
                assert.strictEqual(sut.ref.pullRequestId, oracle.refValue);
              }
            } else {
              const sut = parseAdoEventResourceUri(link.uri);
              assert.strictEqual(sut.organization, oracle.organization);
              assert.strictEqual(sut.project, oracle.project);
              assert.strictEqual(sut.target.kind, oracle.kind);
              if (sut.target.kind === 'pull-request') {
                assert.strictEqual(sut.target.pullRequestId, oracle.id);
              } else if (sut.target.kind === 'pipeline') {
                assert.strictEqual(sut.target.runId, oracle.id);
              } else if (sut.target.kind === 'work-item') {
                assert.strictEqual(sut.target.workItemId, oracle.id);
              }
            }
          }
        },
      ),
      { numRuns: 120 },
    );
  });

  void it('produces identical resource links whether structuredContent is passed directly or parsed from resultText', () => {
    const cases = [
      {
        toolName: 'get_file_content',
        rawArgs: {
          projectId: 'DemoProject',
          repositoryId: 'DemoRepo',
          path: '/src',
        },
        payload: { isDirectory: true, content: '[]' },
      },
      {
        toolName: 'get_pull_request',
        rawArgs: { pullRequestId: 7 },
        payload: {
          pullRequestId: 7,
          repository: { name: 'DemoRepo', project: { name: 'DemoProject' } },
        },
      },
      {
        toolName: 'get_work_item',
        rawArgs: { workItemId: 42 },
        payload: { id: 42, fields: { 'System.TeamProject': 'DemoProject' } },
      },
      {
        toolName: 'get_pipeline_run',
        rawArgs: { projectId: 'DemoProject', runId: 99 },
        payload: { id: 99 },
      },
    ];

    for (const c of cases) {
      const resultText = JSON.stringify(c.payload);
      const fromText = deriveToolResourceLinks({
        toolName: c.toolName,
        rawArgs: c.rawArgs,
        resultText,
        organization: 'DemoOrg',
        eventsEnabled: true,
      });
      const fromStructured = deriveToolResourceLinks({
        toolName: c.toolName,
        rawArgs: c.rawArgs,
        resultText: '',
        structuredContent: c.payload,
        organization: 'DemoOrg',
        eventsEnabled: true,
      });
      assert.deepStrictEqual(fromStructured, fromText);
      assert.ok(fromStructured.length > 0);
    }
  });
});
