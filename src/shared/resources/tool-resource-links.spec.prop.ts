import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  buildAdoEventResourceUri,
  parseAdoEventResourceUri,
  parseAdoResourceUri,
} from './ado-resource-uri.ts';
import {
  deriveToolResourceLinks,
  sanitizeLinkName,
} from './tool-resource-links.ts';

const safeOrgArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,16}$/);
const safeSegmentArb = fc
  .stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,16}$/)
  .filter(
    (s) =>
      s !== 'contents' &&
      s !== '.' &&
      s !== '..' &&
      s.trim().length > 0 &&
      s.trim() === s,
  );
const pathArb = fc
  .array(safeSegmentArb, { minLength: 1, maxLength: 3 })
  .map((parts) => `/${parts.join('/')}`);
const positiveIdArb = fc.integer({ min: 1, max: 1_000_000 });

void describe('tool-resource-links properties and unit coverage', () => {
  void it('get_file_content generates canonical ado:// URIs across default, branch, commit, and tag refs and detects directory mimeType', async () => {
    await fc.assert(
      fc.property(
        safeOrgArb,
        safeSegmentArb,
        safeSegmentArb,
        pathArb,
        fc.constantFrom('default', 'branch', 'commit', 'tag', 'unknown'),
        safeSegmentArb,
        fc.boolean(),
        (org, project, repo, path, versionType, version, isDirectory) => {
          const rawArgs =
            versionType === 'default'
              ? {
                  organizationId: org,
                  projectId: project,
                  repositoryId: repo,
                  path,
                }
              : {
                  organizationId: org,
                  projectId: project,
                  repositoryId: repo,
                  path,
                  versionType,
                  version,
                };
          const links = deriveToolResourceLinks({
            toolName: 'get_file_content',
            rawArgs,
            resultText: JSON.stringify({ content: 'hello', isDirectory }),
            organization: 'fallback-org',
            defaultProject: 'fallback-proj',
          });
          assert.strictEqual(links.length, 1);
          const link = links[0];
          assert.ok(link !== undefined);
          assert.strictEqual(link.type, 'resource_link');
          const parsed = parseAdoResourceUri(link.uri);
          assert.strictEqual(parsed.organization, org);
          assert.strictEqual(parsed.project, project);
          assert.strictEqual(parsed.repository, repo);
          assert.strictEqual(parsed.path, path);
          if (versionType === 'branch') {
            assert.deepStrictEqual(parsed.ref, {
              kind: 'branch',
              branch: version,
            });
          } else if (versionType === 'commit') {
            assert.deepStrictEqual(parsed.ref, {
              kind: 'commit',
              commit: version,
            });
          } else if (versionType === 'tag') {
            assert.deepStrictEqual(parsed.ref, { kind: 'tag', tag: version });
          } else {
            assert.deepStrictEqual(parsed.ref, { kind: 'default' });
          }
          if (isDirectory) {
            assert.strictEqual(link.mimeType, 'application/json');
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('get_wiki_page generates canonical ado:// URIs with text/markdown mimeType', async () => {
    await fc.assert(
      fc.property(
        safeOrgArb,
        safeSegmentArb,
        safeSegmentArb,
        pathArb,
        (org, project, wikiId, pagePath) => {
          const links = deriveToolResourceLinks({
            toolName: 'get_wiki_page',
            rawArgs: { projectId: project, wikiId, pagePath },
            resultText: '# Wiki content',
            organization: org,
          });
          assert.strictEqual(links.length, 1);
          const link = links[0];
          assert.ok(link !== undefined);
          assert.strictEqual(link.mimeType, 'text/markdown');
          const parsed = parseAdoResourceUri(link.uri);
          assert.strictEqual(parsed.organization, org);
          assert.strictEqual(parsed.project, project);
          assert.strictEqual(parsed.repository, wikiId);
          assert.strictEqual(parsed.path, pagePath);
          assert.deepStrictEqual(parsed.ref, { kind: 'default' });
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('get_pull_request, get_work_item, and get_pipeline_run emit canonical URIs respecting eventsEnabled', async () => {
    await fc.assert(
      fc.property(
        safeOrgArb,
        safeSegmentArb,
        safeSegmentArb,
        positiveIdArb,
        fc.boolean(),
        (org, project, repo, id, eventsEnabled) => {
          const prLinks = deriveToolResourceLinks({
            toolName: 'get_pull_request',
            rawArgs: { pullRequestId: id },
            resultText: JSON.stringify({
              pullRequestId: id,
              url: `https://dev.azure.com/${org}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repo)}/pullRequests/${id}`,
              repository: { name: repo, project: { name: project } },
            }),
            eventsEnabled,
          });
          assert.strictEqual(prLinks.length, eventsEnabled ? 2 : 1);
          const [prLink0, prLink1] = prLinks;
          assert.ok(prLink0 !== undefined);
          const parsedPrRepo = parseAdoResourceUri(prLink0.uri);
          assert.strictEqual(parsedPrRepo.organization, org);
          assert.strictEqual(parsedPrRepo.project, project);
          assert.strictEqual(parsedPrRepo.repository, repo);
          assert.deepStrictEqual(parsedPrRepo.ref, {
            kind: 'pullrequest',
            pullRequestId: id,
          });
          if (eventsEnabled) {
            assert.ok(prLink1 !== undefined);
            const parsedPrEv = parseAdoEventResourceUri(prLink1.uri);
            assert.deepStrictEqual(parsedPrEv, {
              organization: org,
              project,
              target: { kind: 'pull-request', pullRequestId: id },
            });
          }

          const wiLinks = deriveToolResourceLinks({
            toolName: 'get_work_item',
            rawArgs: { workItemId: id },
            resultText: JSON.stringify({
              id,
              fields: { 'System.TeamProject': project },
            }),
            organization: org,
            eventsEnabled,
          });
          assert.strictEqual(wiLinks.length, eventsEnabled ? 1 : 0);
          if (eventsEnabled) {
            const wiLink0 = wiLinks[0];
            assert.ok(wiLink0 !== undefined);
            assert.deepStrictEqual(parseAdoEventResourceUri(wiLink0.uri), {
              organization: org,
              project,
              target: { kind: 'work-item', workItemId: id },
            });
          }

          const runLinks = deriveToolResourceLinks({
            toolName: 'get_pipeline_run',
            rawArgs: { projectId: project },
            resultText: JSON.stringify({ id }),
            organization: org,
            eventsEnabled,
          });
          assert.strictEqual(runLinks.length, eventsEnabled ? 1 : 0);
          if (eventsEnabled) {
            const runLink0 = runLinks[0];
            assert.ok(runLink0 !== undefined);
            assert.deepStrictEqual(parseAdoEventResourceUri(runLink0.uri), {
              organization: org,
              project,
              target: { kind: 'pipeline', runId: id },
            });
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('covers edge cases: missing identifiers, secret sanitization, sentinel project, numeric string IDs, root path, and unknown tools', () => {
    // Unknown tool and non-object rawArgs
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'list_projects',
        rawArgs: null,
        resultText: '[]',
        organization: 'org',
      }),
      [],
    );

    // Missing required identifiers omit links gracefully across all 5 tools
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: { repositoryId: 'repo' },
        resultText: '{}',
      }),
      [],
    );
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_wiki_page',
        rawArgs: { wikiId: 'w' },
        resultText: 'body',
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_pull_request',
        rawArgs: {},
        resultText: 'not-json',
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_work_item',
        rawArgs: { workItemId: -5 },
        resultText: '[]',
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_pipeline_run',
        rawArgs: { runId: 'abc' },
        resultText: 'not-json',
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );

    // Control characters, whitespace-only org, and URL-embedded credential markers are rejected in identifiers
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: { repositoryId: 'repo', path: '/a.ts' },
        resultText: '{}',
        organization: '   ',
        defaultProject: 'proj',
      }),
      [],
    );
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: { repositoryId: 'user:pass@host', path: '/a.ts' },
        resultText: '{}',
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: { repositoryId: 'https://evil.example', path: '/a.ts' },
        resultText: '{}',
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: { repositoryId: 'repo\u0007name', path: '/a.ts' },
        resultText: '{}',
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: { repositoryId: 'repo\u0080name', path: '/a.ts' },
        resultText: '{}',
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: { repositoryId: '   ', path: '/a.ts' },
        resultText: '{}',
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );

    // Zero string ID is rejected as non-positive; omitted path normalizes to '/'
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_work_item',
        rawArgs: { workItemId: '0' },
        resultText: JSON.stringify({}),
        organization: 'org',
        defaultProject: 'proj',
      }),
      [],
    );
    const omittedPathLink = deriveToolResourceLinks({
      toolName: 'get_file_content',
      rawArgs: { repositoryId: 'repo' },
      resultText: '{}',
      organization: 'org',
      defaultProject: 'proj',
    });
    assert.strictEqual(omittedPathLink[0]?.uri, 'ado://org/proj/repo/contents');

    // Sentinel 'no default project' is ignored
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: {
          projectId: 'no default project',
          repositoryId: 'repo',
          path: '/',
        },
        resultText: '{}',
        organization: 'org',
        defaultProject: 'no default project',
      }),
      [],
    );

    // Path normalization: empty / slash-only path normalizes to '/', and tab/newline/control chars in path are sanitized in name
    const rootLink = deriveToolResourceLinks({
      toolName: 'get_file_content',
      rawArgs: { repositoryId: 'repo', path: '///' },
      resultText: 'not-json',
      organization: 'org',
      defaultProject: 'proj',
    });
    assert.strictEqual(rootLink.length, 1);
    assert.strictEqual(rootLink[0]?.uri, 'ado://org/proj/repo/contents');

    const sanitizedNameLinks = deriveToolResourceLinks({
      toolName: 'get_file_content',
      rawArgs: {
        repositoryId: 'repo',
        path: '/Bearer superSecretToken1234567890\t\n\r\u0007\u0080.txt',
      },
      resultText: '{}',
      organization: 'org',
      defaultProject: 'proj',
    });
    assert.strictEqual(sanitizedNameLinks.length, 1);
    const sanitizedLink = sanitizedNameLinks[0];
    assert.ok(sanitizedLink !== undefined);
    assert.ok(!sanitizedLink.name.includes('superSecretToken1234567890'));
    assert.ok(sanitizedLink.name.includes('[REDACTED]'));

    // Control-byte smuggling inside secret patterns must still be redacted in resource_link.name
    const smuggledBearerLinks = deriveToolResourceLinks({
      toolName: 'get_file_content',
      rawArgs: {
        repositoryId: 'repo',
        path: '/Bearer \u0000supersecrettoken1234567890.txt',
      },
      resultText: '{}',
      organization: 'org',
      defaultProject: 'proj',
    });
    assert.strictEqual(smuggledBearerLinks.length, 1);
    const smuggledLink = smuggledBearerLinks[0];
    assert.ok(smuggledLink !== undefined);
    assert.strictEqual(
      smuggledLink.name.includes('supersecrettoken1234567890'),
      false,
    );
    assert.ok(smuggledLink.name.includes('[REDACTED]'));

    const smuggledUrlName = sanitizeLinkName(
      'ht\u0000tps://user:secretpat@dev.azure.com/org',
    );
    assert.strictEqual(smuggledUrlName.includes('secretpat'), false);
    assert.ok(smuggledUrlName.includes('[REDACTED]'));

    // Pull request with repository.id fallback and project.id fallback (and no repository -> event link only)
    const prIdFallback = deriveToolResourceLinks({
      toolName: 'get_pull_request',
      rawArgs: { pullRequestId: '77' },
      resultText: JSON.stringify({
        repository: { id: 'repo-guid', project: { id: 'proj-guid' } },
      }),
      organization: 'org',
      eventsEnabled: false,
    });
    assert.strictEqual(prIdFallback.length, 1);
    assert.strictEqual(
      prIdFallback[0]?.uri,
      'ado://org/proj-guid/repo-guid/pullrequests/77/contents',
    );

    const prEventOnly = deriveToolResourceLinks({
      toolName: 'get_pull_request',
      rawArgs: { projectId: 'proj', pullRequestId: 88 },
      resultText: JSON.stringify({ pullRequestId: 88 }),
      organization: 'org',
      eventsEnabled: true,
    });
    assert.strictEqual(prEventOnly.length, 1);
    assert.strictEqual(
      prEventOnly[0]?.uri,
      'ado://org/proj/events/pull-requests/88',
    );

    // Work item and pipeline run string-ID fallback and explicit args.projectId fallback
    const wiFromArgs = deriveToolResourceLinks({
      toolName: 'get_work_item',
      rawArgs: { projectId: 'proj', workItemId: '42' },
      resultText: JSON.stringify({}),
      organization: 'org',
    });
    assert.strictEqual(
      wiFromArgs[0]?.uri,
      'ado://org/proj/events/work-items/42',
    );

    const runFromArgs = deriveToolResourceLinks({
      toolName: 'get_pipeline_run',
      rawArgs: { runId: '99' },
      resultText: JSON.stringify({}),
      organization: 'org',
      defaultProject: 'proj',
    });
    assert.strictEqual(
      runFromArgs[0]?.uri,
      'ado://org/proj/events/pipelines/99',
    );

    // Feed URI round-trip via buildAdoEventResourceUri
    const feedUri = buildAdoEventResourceUri({
      organization: 'MyOrg',
      project: 'My Project',
      target: { kind: 'feed' },
    });
    assert.deepStrictEqual(parseAdoEventResourceUri(feedUri), {
      organization: 'MyOrg',
      project: 'My Project',
      target: { kind: 'feed' },
    });
  });

  void it('never leaks control-byte-smuggled Bearer tokens or URL credentials in resource_link.name', async () => {
    const tokenSecretArb = fc.stringMatching(/^[A-Za-z0-9._-]{20,36}$/);
    const ctrlByteArb = fc.constantFrom('\u0000', '\u0007', '\u001b', '\u007f');
    await fc.assert(
      fc.property(
        safeOrgArb,
        safeSegmentArb,
        safeSegmentArb,
        tokenSecretArb,
        ctrlByteArb,
        (org, project, repo, secret, ctrl) => {
          const bearerLinks = deriveToolResourceLinks({
            toolName: 'get_file_content',
            rawArgs: {
              organizationId: org,
              projectId: project,
              repositoryId: repo,
              path: `/Bearer ${ctrl}${secret}.txt`,
            },
            resultText: '{}',
          });
          assert.strictEqual(bearerLinks.length, 1);
          const bearerLink = bearerLinks[0];
          assert.ok(bearerLink !== undefined);
          assert.strictEqual(bearerLink.name.includes(secret), false);

          const urlName = sanitizeLinkName(
            `ht${ctrl}tps://user:${secret}@dev.azure.com/org`,
          );
          assert.strictEqual(urlName.includes(secret), false);
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('never throws on malformed inputs such as lone UTF-16 surrogates or slash-only branch versions', async () => {
    const malformedStringArb = fc.oneof(
      fc.constant('\uD800'),
      fc.constant('\uDFFF'),
      fc.constant('/'),
      fc.constant('///'),
      fc.constant('..'),
      fc.constant('a/\uD800/b'),
      fc.string({ unit: 'binary-ascii', maxLength: 24 }),
    );
    const toolArb = fc.constantFrom(
      'get_file_content',
      'get_wiki_page',
      'get_pull_request',
      'get_work_item',
      'get_pipeline_run',
    );
    await fc.assert(
      fc.property(
        toolArb,
        malformedStringArb,
        malformedStringArb,
        malformedStringArb,
        malformedStringArb,
        fc.constantFrom('branch', 'commit', 'tag'),
        fc.boolean(),
        (toolName, org, project, repo, version, versionType, eventsEnabled) => {
          const links = deriveToolResourceLinks({
            toolName,
            rawArgs: {
              organizationId: org,
              projectId: project,
              repositoryId: repo,
              wikiId: repo,
              pagePath: version,
              path: version,
              version,
              versionType,
              pullRequestId: 12,
              workItemId: 34,
              runId: 56,
            },
            resultText: JSON.stringify({
              id: 34,
              pullRequestId: 12,
              repository: { name: repo, project: { name: project } },
              fields: { 'System.TeamProject': project },
            }),
            eventsEnabled,
          });
          assert.ok(Array.isArray(links));
          for (const link of links) {
            assert.strictEqual(link.type, 'resource_link');
            if (link.uri.includes('/events/')) {
              parseAdoEventResourceUri(link.uri);
            } else {
              parseAdoResourceUri(link.uri);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
