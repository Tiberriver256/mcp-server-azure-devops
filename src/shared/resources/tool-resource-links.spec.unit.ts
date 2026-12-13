import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deriveToolResourceLinks } from './tool-resource-links.ts';

void describe('tool-resource-links regression unit tests', () => {
  void it('returns [] without throwing when organizationId contains a lone UTF-16 surrogate across all resource-backed tools', () => {
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: {
          organizationId: '\uD800',
          projectId: 'proj',
          repositoryId: 'repo',
          path: '/README.md',
        },
        resultText: JSON.stringify({ content: 'hello', isDirectory: false }),
      }),
      [],
    );

    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_wiki_page',
        rawArgs: {
          organizationId: '\uD800',
          projectId: 'proj',
          wikiId: 'wiki',
          pagePath: '/Home',
        },
        resultText: '# Home',
      }),
      [],
    );

    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_pull_request',
        rawArgs: {
          organizationId: '\uD800',
          projectId: 'proj',
          pullRequestId: 42,
        },
        resultText: JSON.stringify({
          pullRequestId: 42,
          repository: { name: 'repo', project: { name: 'proj' } },
        }),
        eventsEnabled: true,
      }),
      [],
    );

    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_work_item',
        rawArgs: {
          organizationId: '\uD800',
          projectId: 'proj',
          workItemId: 101,
        },
        resultText: JSON.stringify({
          id: 101,
          fields: { 'System.TeamProject': 'proj' },
        }),
        eventsEnabled: true,
      }),
      [],
    );

    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_pipeline_run',
        rawArgs: {
          organizationId: '\uD800',
          projectId: 'proj',
          runId: 77,
        },
        resultText: JSON.stringify({ id: 77 }),
        eventsEnabled: true,
      }),
      [],
    );
  });

  void it('returns [] without throwing for get_file_content when version is "/" with versionType "branch"', () => {
    assert.deepStrictEqual(
      deriveToolResourceLinks({
        toolName: 'get_file_content',
        rawArgs: {
          organizationId: 'org',
          projectId: 'proj',
          repositoryId: 'repo',
          path: '/README.md',
          version: '/',
          versionType: 'branch',
        },
        resultText: JSON.stringify({ content: 'hello', isDirectory: false }),
      }),
      [],
    );
  });
});
