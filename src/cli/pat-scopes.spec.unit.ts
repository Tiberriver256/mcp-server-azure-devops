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

  void it('resolves minimal read-only scopes for pr-review preset', () => {
    const scopes = resolveRequiredPatScopes(TOOLSET_PRESETS['pr-review'], true);
    assert.deepEqual(
      scopes.map((s) => s.scope),
      ['Code (Read)', 'Project and Team (Read)', 'Graph (Read)'],
    );
    assert.ok(scopes.every((s) => s.access === 'read'));
  });

  void it('upgrades writable areas when readOnly is false without duplicating shared areas', () => {
    const scopes = resolveRequiredPatScopes(TOOLSET_PRESETS.boards, false);
    assert.deepEqual(
      scopes.map((s) => s.scope),
      [
        'Code (Read)',
        'Work Items (Read & Write)',
        'Project and Team (Read)',
        'Graph (Read)',
        'Wiki (Read)',
      ],
    );
    const workItems = scopes.find((s) => s.area === 'work-items');
    assert.ok(workItems);
    assert.deepEqual(workItems.toolsets, ['work-items', 'search', 'work']);
  });

  void it('resolves all 8 documented scope areas for all toolsets', () => {
    const rwScopes = resolveRequiredPatScopes(TOOLSET_NAMES, false);
    assert.equal(rwScopes.length, PAT_SCOPE_AREAS.length);
    assert.deepEqual(
      rwScopes.map((s) => s.scope),
      [
        'Code (Read & Write)',
        'Work Items (Read & Write)',
        'Build (Read & Execute)',
        'Project and Team (Read)',
        'Graph (Read)',
        'Wiki (Read & Write)',
        'Test Management (Read & Write)',
        'Analytics (Read)',
      ],
    );

    const roScopes = resolveRequiredPatScopes(TOOLSET_NAMES, true);
    assert.deepEqual(
      roScopes.map((s) => s.scope),
      PAT_SCOPE_AREAS.map((a) => a.readScope),
    );
  });

  void it('formats guidance with token URL and optional probe scope note when projects is omitted', () => {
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
    assert.equal(
      withProjects.some((l) => l.includes('live init/doctor')),
      false,
    );

    const withoutProjects = formatPatScopeGuidance(
      'https://dev.azure.com/contoso',
      ['repositories'],
      true,
    );
    assert.ok(withoutProjects.some((l) => l.includes('Code (Read)')));
    assert.ok(
      withoutProjects.some((l) =>
        l.includes(
          'Project and Team (Read) (needed for live init/doctor connection verification)',
        ),
      ),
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
