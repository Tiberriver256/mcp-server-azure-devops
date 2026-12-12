import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TOOLSET_NAMES,
  TOOLSET_PRESETS,
} from '../shared/config/tool-filter.ts';
import {
  PAT_SCOPE_AREAS,
  TOOLSET_PAT_SCOPES,
  buildPatCreationUrl,
  formatPatScopeGuidance,
  isPlaceholderValue,
  resolveRequiredPatScopes,
} from './pat-scopes.ts';

void describe('PAT scope resolver (pure core)', () => {
  void it('covers every canonical toolset in TOOLSET_NAMES', () => {
    for (const toolset of TOOLSET_NAMES) {
      const needs = TOOLSET_PAT_SCOPES[toolset];
      assert.ok(
        Array.isArray(needs) && needs.length > 0,
        `Toolset '${toolset}' must map to at least one PAT scope area`,
      );
    }
  });

  void it('builds direct PAT creation URLs for Cloud and Server URLs', () => {
    assert.equal(
      buildPatCreationUrl('https://dev.azure.com/contoso'),
      'https://dev.azure.com/contoso/_usersSettings/tokens',
    );
    assert.equal(
      buildPatCreationUrl('https://ado.corp:8080/tfs/DefaultCollection///'),
      'https://ado.corp:8080/tfs/DefaultCollection/_usersSettings/tokens',
    );
  });

  void it('resolves minimal read-only scopes for pr-review preset without write-only cross-area scopes', () => {
    const scopes = resolveRequiredPatScopes(TOOLSET_PRESETS['pr-review'], true);
    assert.deepEqual(
      scopes.map((s) => s.scope),
      [
        'Code (Read)',
        'Work Items (Read)',
        'Project and Team (Read)',
        'User Profile (Read)',
      ],
    );
    assert.ok(scopes.every((s) => s.access === 'read'));
    assert.equal(
      scopes.some((s) => s.area === 'identity'),
      false,
    );
  });

  void it('includes Identity (Read) and Work Items (Read & Write) for writable pr-review and Test Management (Read) for pipelines', () => {
    const prWritable = resolveRequiredPatScopes(
      TOOLSET_PRESETS['pr-review'],
      false,
    );
    assert.deepEqual(
      prWritable.map((s) => s.scope),
      [
        'Code (Read & Write)',
        'Work Items (Read & Write)',
        'Project and Team (Read)',
        'Identity (Read)',
        'User Profile (Read)',
      ],
    );

    const ciDebugRo = resolveRequiredPatScopes(
      TOOLSET_PRESETS['ci-debug'],
      true,
    );
    assert.ok(ciDebugRo.some((s) => s.scope === 'Test Management (Read)'));

    const testPlansRo = resolveRequiredPatScopes(['test-plans'], true);
    assert.deepEqual(
      testPlansRo.map((s) => s.scope),
      ['Test Management (Read)'],
    );
    const testPlansRw = resolveRequiredPatScopes(['test-plans'], false);
    assert.deepEqual(
      testPlansRw.map((s) => s.scope),
      ['Work Items (Read & Write)', 'Test Management (Read & Write)'],
    );

    const wikisRo = resolveRequiredPatScopes(['wikis'], true);
    assert.deepEqual(
      wikisRo.map((s) => s.scope),
      ['Wiki (Read)'],
    );
    const wikisRw = resolveRequiredPatScopes(['wikis'], false);
    assert.deepEqual(
      wikisRw.map((s) => s.scope),
      ['Project and Team (Read)', 'Wiki (Read & Write)'],
    );

    const workOnly = resolveRequiredPatScopes(['work'], false);
    assert.deepEqual(
      workOnly.map((s) => s.scope),
      ['Work Items (Read & Write)', 'Identity (Read)'],
    );
    const workReadOnly = resolveRequiredPatScopes(['work'], true);
    assert.deepEqual(
      workReadOnly.map((s) => s.scope),
      ['Work Items (Read)'],
    );
  });

  void it('upgrades writable areas when readOnly is false without duplicating shared areas', () => {
    const scopes = resolveRequiredPatScopes(TOOLSET_PRESETS.boards, false);
    assert.deepEqual(
      scopes.map((s) => s.scope),
      [
        'Code (Read)',
        'Work Items (Read & Write)',
        'Project and Team (Read)',
        'Identity (Read)',
        'User Profile (Read)',
        'Wiki (Read)',
      ],
    );
    const workItems = scopes.find((s) => s.area === 'work-items');
    assert.ok(workItems);
    assert.deepEqual(workItems.toolsets, [
      'projects',
      'work-items',
      'search',
      'work',
    ]);
  });

  void it('requires Code (Read) for work-items in read-only and read-write modes (PR links and artifact lookups)', () => {
    const readOnly = resolveRequiredPatScopes(['work-items'], true);
    assert.deepEqual(
      readOnly.map((s) => s.scope),
      ['Code (Read)', 'Work Items (Read)'],
    );
    assert.ok(readOnly.every((s) => s.access === 'read'));
    assert.deepEqual(readOnly.find((s) => s.area === 'code')?.toolsets, [
      'work-items',
    ]);

    const readWrite = resolveRequiredPatScopes(['work-items'], false);
    assert.deepEqual(
      readWrite.map((s) => s.scope),
      ['Code (Read)', 'Work Items (Read & Write)'],
    );
    assert.equal(readWrite.find((s) => s.area === 'code')?.access, 'read');

    const merged = resolveRequiredPatScopes(
      ['work-items', 'repositories'],
      false,
    );
    const code = merged.filter((s) => s.area === 'code');
    assert.equal(code.length, 1);
    assert.equal(code[0]?.scope, 'Code (Read & Write)');
    assert.deepEqual(code[0]?.toolsets, ['work-items', 'repositories']);

    const guidance = formatPatScopeGuidance(
      'https://dev.azure.com/contoso',
      ['work-items'],
      true,
    );
    assert.ok(guidance.some((l) => l.includes('Code (Read)')));
  });

  void it('requires Code (Read) for pipelines only in writable mode (create_pipeline repo lookup)', () => {
    const readOnly = resolveRequiredPatScopes(['pipelines'], true);
    assert.deepEqual(
      readOnly.map((s) => s.scope),
      ['Build (Read)', 'Test Management (Read)'],
    );

    const readWrite = resolveRequiredPatScopes(['pipelines'], false);
    assert.deepEqual(
      readWrite.map((s) => s.scope),
      ['Code (Read)', 'Build (Read & Execute)', 'Test Management (Read)'],
    );
    assert.equal(readWrite.find((s) => s.area === 'code')?.access, 'read');
    assert.deepEqual(readWrite.find((s) => s.area === 'code')?.toolsets, [
      'pipelines',
    ]);
  });

  void it('resolves all 9 audited scope areas for all toolsets without unused Graph scope', () => {
    const rwScopes = resolveRequiredPatScopes(TOOLSET_NAMES, false);
    assert.equal(rwScopes.length, PAT_SCOPE_AREAS.length);
    assert.deepEqual(
      rwScopes.map((s) => s.scope),
      [
        'Code (Read & Write)',
        'Work Items (Read & Write)',
        'Build (Read & Execute)',
        'Project and Team (Read)',
        'Identity (Read)',
        'User Profile (Read)',
        'Wiki (Read & Write)',
        'Test Management (Read & Write)',
        'Analytics (Read)',
      ],
    );

    const roScopes = resolveRequiredPatScopes(TOOLSET_NAMES, true);
    assert.deepEqual(
      roScopes.map((s) => s.scope),
      PAT_SCOPE_AREAS.filter((a) => a.id !== 'identity').map(
        (a) => a.readScope,
      ),
    );
  });

  void it('formats guidance with token URL, Show all scopes tip when needed, and optional probe scope note', () => {
    const withProjects = formatPatScopeGuidance(
      'https://dev.azure.com/contoso',
      TOOLSET_PRESETS['ci-debug'],
      false,
    );
    assert.equal(
      withProjects[0],
      'Create a Personal Access Token (PAT) at: https://dev.azure.com/contoso/_usersSettings/tokens',
    );
    assert.ok(withProjects.some((l) => l.includes('Build (Read & Execute)')));
    assert.ok(withProjects.some((l) => l.includes('Code (Read & Write)')));
    assert.ok(withProjects.some((l) => l.includes('Identity (Read)')));
    assert.ok(withProjects.some((l) => l.includes('Test Management (Read)')));
    assert.ok(withProjects.some((l) => l.includes('Show all scopes')));
    assert.equal(
      withProjects.some((l) => l.includes('live init/doctor')),
      false,
    );

    const withoutHidden = formatPatScopeGuidance(
      'https://dev.azure.com/contoso',
      ['repositories'],
      true,
    );
    assert.ok(withoutHidden.some((l) => l.includes('Code (Read)')));
    assert.ok(
      withoutHidden.some((l) =>
        l.includes(
          'Project and Team (Read) (needed for live init/doctor connection verification)',
        ),
      ),
    );
    assert.equal(
      withoutHidden.some((l) => l.includes('Show all scopes')),
      false,
    );
  });

  void it('detects template placeholder values accurately without flagging real tokens', () => {
    assert.equal(isPlaceholderValue('<YOUR_PAT>'), true);
    assert.equal(isPlaceholderValue('<TENANT_GUID>'), true);
    assert.equal(isPlaceholderValue('https://dev.azure.com/<YOUR_ORG>'), true);
    assert.equal(isPlaceholderValue('<PUBLIC_HOSTNAME>'), true);
    assert.equal(isPlaceholderValue('real-pat-token-12345'), false);
    assert.equal(isPlaceholderValue('a<b>c'), false);
    assert.equal(isPlaceholderValue('https://dev.azure.com/contoso'), false);
  });
});
