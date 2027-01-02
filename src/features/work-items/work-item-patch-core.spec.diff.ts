import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import type { UpdateWorkItemOptions } from './types.ts';
import { buildUpdatePatchDocument } from './work-item-patch-core.ts';

/**
 * Oracle: the patch-building logic copied from the pre-refactor
 * `update-work-item/feature.ts`. The two network reads of `System.Tags` are
 * replaced by the `currentTagsRaw` parameter.
 */
function legacyBuildPatch(
  options: UpdateWorkItemOptions,
  rawTags: unknown,
): Array<{ op: string; path: string; value: unknown }> {
  const document = [];

  if (options.title) {
    document.push({
      op: 'add',
      path: '/fields/System.Title',
      value: options.title,
    });
  }

  if (options.description) {
    document.push({
      op: 'add',
      path: '/fields/System.Description',
      value: options.description,
    });
  }

  if (options.descriptionFormat === 'markdown') {
    document.push({
      op: 'add',
      path: '/multilineFieldsFormat/System.Description',
      value: 'Markdown',
    });
  }

  if (options.assignedTo) {
    document.push({
      op: 'add',
      path: '/fields/System.AssignedTo',
      value: options.assignedTo,
    });
  }

  if (options.areaPath) {
    document.push({
      op: 'add',
      path: '/fields/System.AreaPath',
      value: options.areaPath,
    });
  }

  if (options.iterationPath) {
    document.push({
      op: 'add',
      path: '/fields/System.IterationPath',
      value: options.iterationPath,
    });
  }

  if (options.priority) {
    document.push({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Common.Priority',
      value: options.priority,
    });
  }

  if (options.state) {
    document.push({
      op: 'add',
      path: '/fields/System.State',
      value: options.state,
    });
  }

  if (options.tags !== undefined) {
    const currentTagsStr = typeof rawTags === 'string' ? rawTags : '';
    document.push({
      op: currentTagsStr ? 'replace' : 'add',
      path: '/fields/System.Tags',
      value: options.tags.length > 0 ? options.tags.join('; ') : '',
    });
  } else if (
    (options.tagsToAdd && options.tagsToAdd.length > 0) ||
    (options.tagsToRemove && options.tagsToRemove.length > 0)
  ) {
    const currentTagsStr = typeof rawTags === 'string' ? rawTags : '';
    let tagsList = currentTagsStr
      .split(';')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    if (options.tagsToAdd) {
      for (const tag of options.tagsToAdd) {
        const trimmed = tag.trim();
        const trimmedLower = trimmed.toLowerCase();
        if (
          trimmed &&
          !tagsList.some((t) => t.toLowerCase() === trimmedLower)
        ) {
          tagsList.push(trimmed);
        }
      }
    }

    if (options.tagsToRemove) {
      const toRemove = new Set(
        options.tagsToRemove.map((t) => t.trim().toLowerCase()),
      );
      tagsList = tagsList.filter((t) => !toRemove.has(t.toLowerCase()));
    }

    document.push({
      op: currentTagsStr ? 'replace' : 'add',
      path: '/fields/System.Tags',
      value: tagsList.length > 0 ? tagsList.join('; ') : '',
    });
  }

  if (options.additionalFields) {
    for (const [key, value] of Object.entries(options.additionalFields)) {
      document.push({
        op: 'add',
        path: `/fields/${key}`,
        value: value,
      });
    }
  }

  return document;
}

const smallTagArb = fc.constantFrom(
  'a',
  'A',
  'b',
  'B',
  ' a ',
  'beta',
  'Beta',
  'x y',
  '',
  '  ',
);
const tagListArb = fc.array(smallTagArb, { maxLength: 5 });

const optionsArb: fc.Arbitrary<UpdateWorkItemOptions> = fc.record(
  {
    title: fc.string({ maxLength: 6 }),
    description: fc.string({ maxLength: 6 }),
    descriptionFormat: fc.constantFrom('html' as const, 'markdown' as const),
    assignedTo: fc.string({ maxLength: 6 }),
    areaPath: fc.string({ maxLength: 6 }),
    iterationPath: fc.string({ maxLength: 6 }),
    priority: fc.integer({ min: 0, max: 4 }),
    state: fc.string({ maxLength: 6 }),
    tags: tagListArb,
    tagsToAdd: tagListArb,
    tagsToRemove: tagListArb,
    additionalFields: fc.dictionary(
      fc.stringMatching(/^[A-Za-z][A-Za-z0-9.]{0,8}$/),
      fc.oneof(
        fc.string({ maxLength: 4 }),
        fc.integer(),
        fc.boolean(),
        fc.constant(null),
      ),
      { maxKeys: 4 },
    ),
  },
  { requiredKeys: [] },
);

const currentTagsArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(undefined),
  fc.constant(''),
  fc.array(smallTagArb, { maxLength: 5 }).map((tags) => tags.join(';')),
  fc.array(smallTagArb, { maxLength: 5 }).map((tags) => tags.join('; ')),
  fc.integer(),
  fc.constant(null),
);

void describe('work-item-patch-core differential tests', () => {
  void it('matches the legacy inline patch builder for random options and current tags', async () => {
    await fc.assert(
      fc.property(optionsArb, currentTagsArb, (options, rawTags) => {
        assert.deepEqual(
          buildUpdatePatchDocument(options, rawTags),
          legacyBuildPatch(options, rawTags),
        );
      }),
      { numRuns: 150 },
    );
  });

  void it('matches the legacy builder for tag overwrite cases', async () => {
    await fc.assert(
      fc.property(tagListArb, currentTagsArb, (tags, rawTags) => {
        assert.deepEqual(
          buildUpdatePatchDocument({ tags }, rawTags),
          legacyBuildPatch({ tags }, rawTags),
        );
      }),
      { numRuns: 100 },
    );
  });

  void it('matches the legacy builder for case-insensitive tag merges', async () => {
    await fc.assert(
      fc.property(
        tagListArb,
        tagListArb,
        currentTagsArb,
        (tagsToAdd, tagsToRemove, rawTags) => {
          const options = { tagsToAdd, tagsToRemove };
          assert.deepEqual(
            buildUpdatePatchDocument(options, rawTags),
            legacyBuildPatch(options, rawTags),
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('matches the legacy builder on fixed edge cases', () => {
    const cases: Array<[UpdateWorkItemOptions, unknown]> = [
      [{}, undefined],
      [{ tags: [] }, ''],
      [{ tags: [] }, 'a'],
      [{ tagsToAdd: ['A'] }, 'a; b'],
      [{ tagsToRemove: ['A', 'b'] }, 'a; b'],
      [{ tagsToAdd: [], tagsToRemove: [] }, 'a'],
      [{ additionalFields: { 'Custom.A': 1 } }, undefined],
      [{ priority: 0, title: '' }, undefined],
    ];
    for (const [options, raw] of cases) {
      assert.deepEqual(
        buildUpdatePatchDocument(options, raw),
        legacyBuildPatch(options, raw),
      );
    }
  });
});
