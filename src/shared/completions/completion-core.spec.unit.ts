import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COMPLETION_CACHE_TTL_MS,
  MCP_MAX_COMPLETION_VALUES,
  buildCompletionCacheKey,
  filterAndBoundCompletions,
  isCompletionCacheFresh,
  resolveCompletionTarget,
} from './completion-core.ts';

void describe('completion-core unit tests', () => {
  void it('filters by case-insensitive prefix, deduplicates, sorts deterministically, and enforces the 100-item MCP cap', () => {
    const result = filterAndBoundCompletions(
      ['  beta ', 'Alpha', 'alpha', 'ALPHA', '', '   ', 'beta', 'gamma'],
      'al',
    );
    assert.deepStrictEqual(result, {
      values: ['ALPHA', 'Alpha', 'alpha'],
      total: 3,
      hasMore: false,
    });

    const reverseTie = filterAndBoundCompletions(['alpha', 'Alpha'], '');
    assert.deepStrictEqual(reverseTie.values, ['Alpha', 'alpha']);

    const many = Array.from({ length: 135 }, (_, idx) => `item-${idx + 1}`);
    const bounded = filterAndBoundCompletions(many, 'item-');
    assert.strictEqual(bounded.values.length, MCP_MAX_COMPLETION_VALUES);
    assert.strictEqual(bounded.total, 135);
    assert.strictEqual(bounded.hasMore, true);

    const customLimit = filterAndBoundCompletions(many, 'item-', 5);
    assert.strictEqual(customLimit.values.length, 5);
    assert.strictEqual(customLimit.total, 135);
    assert.strictEqual(customLimit.hasMore, true);

    // Limits above 100 clamp to 100, below 1 clamp to 1, and non-finite falls back to 100
    assert.strictEqual(
      filterAndBoundCompletions(many, 'item-', 500).values.length,
      100,
    );
    assert.strictEqual(
      filterAndBoundCompletions(many, 'item-', 0).values.length,
      1,
    );
    assert.strictEqual(
      filterAndBoundCompletions(many, 'item-', Number.NaN).values.length,
      100,
    );
  });

  void it('resolves ref/prompt targets including MCP 2025-06-18 contextual arguments', () => {
    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'pr-review' },
        argument: { name: 'projectId', value: 'Co' },
      }),
      { kind: 'projects' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'pr-review' },
        argument: { name: 'repositoryId', value: 'web' },
        context: { arguments: { projectId: 'Core' } },
      }),
      { kind: 'repositories', projectId: 'Core' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'pr-review' },
        argument: { name: 'repositoryId', value: '' },
        context: { arguments: { projectId: '   ', project: 'FallbackCore' } },
      }),
      { kind: 'repositories', projectId: 'FallbackCore' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'pr-review' },
        argument: { name: 'repositoryId', value: '' },
      }),
      { kind: 'repositories' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'sprint-standup' },
        argument: { name: 'teamId', value: 'Plat' },
        context: { arguments: { projectId: 'Core' } },
      }),
      { kind: 'teams', projectId: 'Core' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'sprint-standup' },
        argument: { name: 'teamId', value: '' },
      }),
      { kind: 'teams' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'release-readiness' },
        argument: { name: 'branch', value: 'rel' },
        context: { arguments: { projectId: 'Core', repositoryId: 'api' } },
      }),
      { kind: 'branches', projectId: 'Core', repositoryId: 'api' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'release-readiness' },
        argument: { name: 'branch', value: '' },
      }),
      { kind: 'branches' },
    );

    // Non-completable args, unknown prompts, and undeclared prompt args resolve to 'none'
    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'pr-review' },
        argument: { name: 'pullRequestId', value: '4' },
      }),
      { kind: 'none' },
    );
    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'unknown-prompt' },
        argument: { name: 'projectId', value: '' },
      }),
      { kind: 'none' },
    );
    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/prompt', name: 'sprint-standup' },
        argument: { name: 'branch', value: '' },
      }),
      { kind: 'none' },
    );
  });

  void it('resolves ref/resource targets across all ado:// template variables and rejects unrelated URIs', () => {
    const branchTemplate =
      'ado://{organization}/{project}/{repo}/branches/{branch}/contents{/path*}';
    const witTemplate = 'ado://{organization}/{project}/work-item-types/{type}';

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: branchTemplate },
        argument: { name: 'organization', value: 'con' },
      }),
      { kind: 'organizations' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: branchTemplate },
        argument: { name: 'project', value: '' },
        context: { arguments: { organization: 'contoso' } },
      }),
      { kind: 'projects', organizationId: 'contoso' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: branchTemplate },
        argument: { name: 'project', value: '' },
      }),
      { kind: 'projects' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: branchTemplate },
        argument: { name: 'repo', value: 'api' },
        context: { arguments: { organization: 'contoso', project: 'Core' } },
      }),
      { kind: 'repositories', organizationId: 'contoso', projectId: 'Core' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: branchTemplate },
        argument: { name: 'repo', value: '' },
      }),
      { kind: 'repositories' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: branchTemplate },
        argument: { name: 'branch', value: 'main' },
        context: {
          arguments: {
            organization: 'contoso',
            project: 'Core',
            repo: 'web',
          },
        },
      }),
      {
        kind: 'branches',
        organizationId: 'contoso',
        projectId: 'Core',
        repositoryId: 'web',
      },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: branchTemplate },
        argument: { name: 'branch', value: '' },
      }),
      { kind: 'branches' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: witTemplate },
        argument: { name: 'type', value: 'Bu' },
        context: { arguments: { organization: 'contoso', project: 'Core' } },
      }),
      { kind: 'work-item-types', organizationId: 'contoso', projectId: 'Core' },
    );

    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: witTemplate },
        argument: { name: 'type', value: '' },
      }),
      { kind: 'work-item-types' },
    );

    // Reject non-work-item-type {type}, unsupported variable, non-ado:// URI, or missing placeholder
    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: {
          type: 'ref/resource',
          uri: 'ado://{organization}/{project}/other/{type}',
        },
        argument: { name: 'type', value: '' },
      }),
      { kind: 'none' },
    );
    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: {
          type: 'ref/resource',
          uri: 'ado://{organization}/{project}/{repo}/commits/{commit}/contents{/path*}',
        },
        argument: { name: 'commit', value: '' },
      }),
      { kind: 'none' },
    );
    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: 'https://example.com/{project}' },
        argument: { name: 'project', value: '' },
      }),
      { kind: 'none' },
    );
    assert.deepStrictEqual(
      resolveCompletionTarget({
        ref: { type: 'ref/resource', uri: witTemplate },
        argument: { name: 'repo', value: '' },
      }),
      { kind: 'none' },
    );
  });

  void it('builds deterministic cache keys and evaluates TTL freshness without reading wall clock', () => {
    assert.strictEqual(
      buildCompletionCacheKey('branches', {
        organizationId: ' Contoso ',
        projectId: 'Core',
        repositoryId: 'Web-App',
      }),
      'completion:branches:contoso:core:web-app',
    );
    assert.strictEqual(
      buildCompletionCacheKey('projects', {}),
      'completion:projects:_default:_none:_none',
    );

    const entry = {
      candidates: ['Core'],
      expiresAtMs: 1_000 + COMPLETION_CACHE_TTL_MS,
    };
    assert.strictEqual(isCompletionCacheFresh(entry, 1_000), true);
    assert.strictEqual(
      isCompletionCacheFresh(entry, 1_000 + COMPLETION_CACHE_TTL_MS - 1),
      true,
    );
    assert.strictEqual(
      isCompletionCacheFresh(entry, 1_000 + COMPLETION_CACHE_TTL_MS),
      false,
    );
  });
});
