import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCreatePatchDocument,
  buildUpdatePatchDocument,
  mergeTags,
  parseTags,
  requiresCurrentTags,
} from './work-item-patch-core.ts';

void describe('requiresCurrentTags', () => {
  void it('is false when no tag option is present', () => {
    assert.equal(requiresCurrentTags({}), false);
    assert.equal(requiresCurrentTags({ title: 'x' }), false);
  });

  void it('is false for empty tagsToAdd and tagsToRemove', () => {
    assert.equal(
      requiresCurrentTags({ tagsToAdd: [], tagsToRemove: [] }),
      false,
    );
  });

  void it('is true when tags is set, even when empty', () => {
    assert.equal(requiresCurrentTags({ tags: [] }), true);
    assert.equal(requiresCurrentTags({ tags: ['a'] }), true);
  });

  void it('is true for non-empty tagsToAdd', () => {
    assert.equal(requiresCurrentTags({ tagsToAdd: ['a'] }), true);
  });

  void it('is true for non-empty tagsToRemove', () => {
    assert.equal(requiresCurrentTags({ tagsToRemove: ['a'] }), true);
    assert.equal(
      requiresCurrentTags({ tagsToAdd: [], tagsToRemove: ['a'] }),
      true,
    );
  });
});

void describe('parseTags', () => {
  void it('splits on semicolons, trims, and drops empty entries', () => {
    assert.deepEqual(parseTags(' a ; b;; c ;'), ['a', 'b', 'c']);
  });

  void it('returns an empty list for non-string input', () => {
    assert.deepEqual(parseTags(undefined), []);
    assert.deepEqual(parseTags(null), []);
    assert.deepEqual(parseTags(42), []);
    assert.deepEqual(parseTags({}), []);
  });

  void it('returns an empty list for empty and blank strings', () => {
    assert.deepEqual(parseTags(''), []);
    assert.deepEqual(parseTags('  ;  '), []);
  });
});

void describe('mergeTags', () => {
  void it('returns a copy of the current tags when nothing changes', () => {
    const current = ['a', 'b'];
    const result = mergeTags(current, undefined, undefined);
    assert.deepEqual(result, ['a', 'b']);
    assert.notEqual(result, current);
  });

  void it('adds new tags with supplied casing and skips case-insensitive duplicates', () => {
    assert.deepEqual(
      mergeTags(['Alpha'], ['alpha', ' Beta ', 'BETA', 'gamma'], undefined),
      ['Alpha', 'Beta', 'gamma'],
    );
  });

  void it('ignores blank tags to add', () => {
    assert.deepEqual(mergeTags(['a'], ['', '   '], undefined), ['a']);
  });

  void it('removes tags case-insensitively and trims removal entries', () => {
    assert.deepEqual(
      mergeTags(['Alpha', 'beta', 'Gamma'], undefined, [' ALPHA ', 'gamma']),
      ['beta'],
    );
  });

  void it('applies additions before removals', () => {
    assert.deepEqual(mergeTags(['a'], ['b'], ['b']), ['a']);
  });

  void it('accepts an empty removal list', () => {
    assert.deepEqual(mergeTags(['a'], undefined, []), ['a']);
  });
});

void describe('buildUpdatePatchDocument', () => {
  void it('returns an empty document for empty options', () => {
    assert.deepEqual(buildUpdatePatchDocument({}), []);
  });

  void it('ignores falsy scalar values', () => {
    assert.deepEqual(
      buildUpdatePatchDocument({
        title: '',
        description: '',
        assignedTo: '',
        areaPath: '',
        iterationPath: '',
        priority: 0,
        state: '',
        descriptionFormat: 'html',
      }),
      [],
    );
  });

  void it('emits every scalar field in a stable order', () => {
    assert.deepEqual(
      buildUpdatePatchDocument({
        title: 'T',
        description: 'D',
        descriptionFormat: 'markdown',
        assignedTo: 'me@example.com',
        areaPath: 'P\\A',
        iterationPath: 'P\\I',
        priority: 2,
        state: 'Active',
        additionalFields: { 'Custom.Flag': true, 'Custom.Nil': null },
      }),
      [
        { op: 'add', path: '/fields/System.Title', value: 'T' },
        { op: 'add', path: '/fields/System.Description', value: 'D' },
        {
          op: 'add',
          path: '/multilineFieldsFormat/System.Description',
          value: 'Markdown',
        },
        {
          op: 'add',
          path: '/fields/System.AssignedTo',
          value: 'me@example.com',
        },
        { op: 'add', path: '/fields/System.AreaPath', value: 'P\\A' },
        { op: 'add', path: '/fields/System.IterationPath', value: 'P\\I' },
        {
          op: 'add',
          path: '/fields/Microsoft.VSTS.Common.Priority',
          value: 2,
        },
        { op: 'add', path: '/fields/System.State', value: 'Active' },
        { op: 'add', path: '/fields/Custom.Flag', value: true },
        { op: 'add', path: '/fields/Custom.Nil', value: null },
      ],
    );
  });

  void it('uses replace when overwriting tags on a work item that has tags', () => {
    assert.deepEqual(buildUpdatePatchDocument({ tags: ['x', 'y'] }, 'old'), [
      { op: 'replace', path: '/fields/System.Tags', value: 'x; y' },
    ]);
  });

  void it('uses add when overwriting tags on a work item without tags', () => {
    assert.deepEqual(buildUpdatePatchDocument({ tags: ['x'] }, ''), [
      { op: 'add', path: '/fields/System.Tags', value: 'x' },
    ]);
    assert.deepEqual(buildUpdatePatchDocument({ tags: ['x'] }), [
      { op: 'add', path: '/fields/System.Tags', value: 'x' },
    ]);
    assert.deepEqual(buildUpdatePatchDocument({ tags: ['x'] }, 123), [
      { op: 'add', path: '/fields/System.Tags', value: 'x' },
    ]);
  });

  void it('clears tags with an empty value when tags is an empty list', () => {
    assert.deepEqual(buildUpdatePatchDocument({ tags: [] }, 'old'), [
      { op: 'replace', path: '/fields/System.Tags', value: '' },
    ]);
  });

  void it('ignores tagsToAdd and tagsToRemove when tags is set', () => {
    assert.deepEqual(
      buildUpdatePatchDocument(
        { tags: ['x'], tagsToAdd: ['y'], tagsToRemove: ['x'] },
        'old',
      ),
      [{ op: 'replace', path: '/fields/System.Tags', value: 'x' }],
    );
  });

  void it('merges tagsToAdd and tagsToRemove into the current tags', () => {
    assert.deepEqual(
      buildUpdatePatchDocument(
        { tagsToAdd: ['New', 'alpha'], tagsToRemove: ['BETA'] },
        'Alpha; Beta; Gamma',
      ),
      [
        {
          op: 'replace',
          path: '/fields/System.Tags',
          value: 'Alpha; Gamma; New',
        },
      ],
    );
  });

  void it('uses add and an empty value when removal empties a tagless item', () => {
    assert.deepEqual(buildUpdatePatchDocument({ tagsToRemove: ['a'] }), [
      { op: 'add', path: '/fields/System.Tags', value: '' },
    ]);
  });

  void it('places tags after scalar fields and before additional fields', () => {
    const paths = buildUpdatePatchDocument(
      {
        state: 'Active',
        tagsToAdd: ['t'],
        additionalFields: { 'Custom.X': 1 },
      },
      'a',
    ).map((op) => op.path);
    assert.deepEqual(paths, [
      '/fields/System.State',
      '/fields/System.Tags',
      '/fields/Custom.X',
    ]);
  });

  void it('emits nothing for empty tag lists and empty additional fields', () => {
    assert.deepEqual(
      buildUpdatePatchDocument({
        tagsToAdd: [],
        tagsToRemove: [],
        additionalFields: {},
      }),
      [],
    );
  });
});

void describe('buildCreatePatchDocument', () => {
  void it('throws when title is empty', () => {
    assert.throws(() => buildCreatePatchDocument({ title: '' }), {
      message: 'Title is required',
    });
  });

  void it('emits only System.Title for minimal options', () => {
    assert.deepEqual(buildCreatePatchDocument({ title: 'New task' }), [
      { op: 'add', path: '/fields/System.Title', value: 'New task' },
    ]);
  });

  void it('emits every field, parent relation, tags, and additional fields in a stable order', () => {
    assert.deepEqual(
      buildCreatePatchDocument(
        {
          title: 'T',
          description: 'D',
          descriptionFormat: 'markdown',
          assignedTo: 'me@example.com',
          areaPath: 'P\\A',
          iterationPath: 'P\\I',
          priority: 2,
          parentId: 42,
          tags: ['bug', 'frontend'],
          additionalFields: { 'Custom.Flag': true, 'Custom.Nil': null },
        },
        'https://dev.azure.com/org',
      ),
      [
        { op: 'add', path: '/fields/System.Title', value: 'T' },
        { op: 'add', path: '/fields/System.Description', value: 'D' },
        {
          op: 'add',
          path: '/multilineFieldsFormat/System.Description',
          value: 'Markdown',
        },
        {
          op: 'add',
          path: '/fields/System.AssignedTo',
          value: 'me@example.com',
        },
        { op: 'add', path: '/fields/System.AreaPath', value: 'P\\A' },
        { op: 'add', path: '/fields/System.IterationPath', value: 'P\\I' },
        {
          op: 'add',
          path: '/fields/Microsoft.VSTS.Common.Priority',
          value: 2,
        },
        {
          op: 'add',
          path: '/relations/-',
          value: {
            rel: 'System.LinkTypes.Hierarchy-Reverse',
            url: 'https://dev.azure.com/org/_apis/wit/workItems/42',
          },
        },
        { op: 'add', path: '/fields/System.Tags', value: 'bug; frontend' },
        { op: 'add', path: '/fields/Custom.Flag', value: true },
        { op: 'add', path: '/fields/Custom.Nil', value: null },
      ],
    );
  });

  void it('emits priority when set to 0 and omits it when undefined', () => {
    assert.deepEqual(
      buildCreatePatchDocument({ title: 'Zero priority', priority: 0 }),
      [
        { op: 'add', path: '/fields/System.Title', value: 'Zero priority' },
        {
          op: 'add',
          path: '/fields/Microsoft.VSTS.Common.Priority',
          value: 0,
        },
      ],
    );
    assert.deepEqual(
      buildCreatePatchDocument({ title: 'No priority', priority: undefined }),
      [{ op: 'add', path: '/fields/System.Title', value: 'No priority' }],
    );
  });

  void it('omits System.Tags when tags is empty or undefined', () => {
    assert.deepEqual(buildCreatePatchDocument({ title: 'T', tags: [] }), [
      { op: 'add', path: '/fields/System.Title', value: 'T' },
    ]);
    assert.deepEqual(
      buildCreatePatchDocument({ title: 'T', tags: undefined }),
      [{ op: 'add', path: '/fields/System.Title', value: 'T' }],
    );
  });

  void it('places /relations/- between priority and tags when parentId is truthy', () => {
    const paths = buildCreatePatchDocument(
      {
        title: 'Child',
        priority: 1,
        parentId: 99,
        tags: ['t1'],
        additionalFields: { 'Custom.X': 1 },
      },
      'https://dev.azure.com/org',
    ).map((op) => op.path);
    assert.deepEqual(paths, [
      '/fields/System.Title',
      '/fields/Microsoft.VSTS.Common.Priority',
      '/relations/-',
      '/fields/System.Tags',
      '/fields/Custom.X',
    ]);
  });

  void it('omits /relations/- when parentId is 0 or undefined', () => {
    assert.deepEqual(
      buildCreatePatchDocument(
        { title: 'T', parentId: 0 },
        'https://dev.azure.com/org',
      ),
      [{ op: 'add', path: '/fields/System.Title', value: 'T' }],
    );
    assert.deepEqual(
      buildCreatePatchDocument(
        { title: 'T', parentId: undefined },
        'https://dev.azure.com/org',
      ),
      [{ op: 'add', path: '/fields/System.Title', value: 'T' }],
    );
  });

  void it('ignores falsy optional scalar fields, html descriptionFormat, and empty additionalFields', () => {
    assert.deepEqual(
      buildCreatePatchDocument({
        title: 'T',
        description: '',
        descriptionFormat: 'html',
        assignedTo: '',
        areaPath: '',
        iterationPath: '',
        additionalFields: {},
      }),
      [{ op: 'add', path: '/fields/System.Title', value: 'T' }],
    );
  });
});
