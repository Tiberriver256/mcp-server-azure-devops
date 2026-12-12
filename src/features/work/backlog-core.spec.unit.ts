import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  BacklogLevelConfiguration,
  BacklogLevelWorkItems,
} from 'azure-devops-node-api/interfaces/WorkInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  DEFAULT_BACKLOG_SKIP,
  DEFAULT_BACKLOG_TOP,
  MAX_BACKLOG_TOP,
  MAX_REORDER_IDS,
  normalizeBacklogId,
  normalizeBacklogLevels,
  normalizeBacklogWorkItems,
  normalizeReorderResults,
  validateBacklogPaging,
  validateReorderRequest,
} from './backlog-core.ts';

void describe('normalizeBacklogLevels', () => {
  void it('maps SDK enum types, trims text, and orders by rank descending then name then id', () => {
    const raw: BacklogLevelConfiguration[] = [
      {
        id: 'Microsoft.TaskCategory',
        name: 'Tasks',
        rank: 0,
        type: 2,
        color: ' 8f8f8f ',
        isHidden: true,
        defaultWorkItemType: { name: 'Task' },
        workItemTypes: [{ name: 'Task' }, { name: '  ' }, {}],
      },
      {
        id: 'Microsoft.EpicCategory',
        name: 'Epics',
        rank: 4,
        type: 0,
        workItemTypes: [{ name: 'Epic' }],
      },
      {
        id: 'b-level',
        name: 'Same',
        rank: 2,
        type: 'Requirement' as unknown as number,
      },
      { id: 'a-level', name: 'Same', rank: 2, type: 1 },
      { id: 'z-level', name: 'Alpha', rank: 2, type: 99 as unknown as number },
      { id: 'no-rank', name: 'No rank', type: undefined },
    ];

    const levels = normalizeBacklogLevels(raw);

    assert.deepStrictEqual(
      levels.map((level) => level.id),
      [
        'Microsoft.EpicCategory',
        'z-level',
        'a-level',
        'b-level',
        'Microsoft.TaskCategory',
        'no-rank',
      ],
    );
    assert.deepStrictEqual(levels[0], {
      id: 'Microsoft.EpicCategory',
      name: 'Epics',
      rank: 4,
      type: 'portfolio',
      color: undefined,
      workItemTypes: ['Epic'],
      defaultWorkItemType: undefined,
      isHidden: false,
    });
    assert.deepStrictEqual(levels[4], {
      id: 'Microsoft.TaskCategory',
      name: 'Tasks',
      rank: 0,
      type: 'task',
      color: '8f8f8f',
      workItemTypes: ['Task'],
      defaultWorkItemType: 'Task',
      isHidden: true,
    });
    assert.strictEqual(levels[1].type, undefined);
    assert.strictEqual(levels[2].type, 'requirement');
    assert.strictEqual(levels[3].type, 'requirement');
    assert.strictEqual(levels[5].rank, undefined);
  });

  void it('drops levels without an id, falls back to id for a missing name, and tolerates null input', () => {
    const levels = normalizeBacklogLevels([
      { name: 'No id' },
      { id: '   ' },
      { id: 'only-id' },
    ]);
    assert.deepStrictEqual(levels, [
      {
        id: 'only-id',
        name: 'only-id',
        rank: undefined,
        type: undefined,
        color: undefined,
        workItemTypes: [],
        defaultWorkItemType: undefined,
        isHidden: false,
      },
    ]);
    assert.deepStrictEqual(normalizeBacklogLevels(undefined), []);
    assert.deepStrictEqual(normalizeBacklogLevels(null), []);
  });
});

void describe('normalizeBacklogId and validateBacklogPaging', () => {
  void it('trims a backlog id and rejects blanks', () => {
    assert.strictEqual(
      normalizeBacklogId(' Microsoft.RequirementCategory '),
      'Microsoft.RequirementCategory',
    );
    for (const bad of ['', '  ', undefined, 5]) {
      assert.throws(() => normalizeBacklogId(bad), AzureDevOpsValidationError);
    }
  });

  void it('applies defaults of top 50 and skip 0 and accepts the maximum', () => {
    assert.deepStrictEqual(validateBacklogPaging({}), {
      top: DEFAULT_BACKLOG_TOP,
      skip: DEFAULT_BACKLOG_SKIP,
    });
    assert.strictEqual(DEFAULT_BACKLOG_TOP, 50);
    assert.deepStrictEqual(
      validateBacklogPaging({ top: MAX_BACKLOG_TOP, skip: 7 }),
      {
        top: 200,
        skip: 7,
      },
    );
  });

  void it('rejects out-of-range or non-integer top and skip', () => {
    for (const top of [0, -1, 201, 1.5, Number.NaN]) {
      assert.throws(
        () => validateBacklogPaging({ top }),
        /Invalid top/,
        String(top),
      );
    }
    for (const skip of [-1, 0.5, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => validateBacklogPaging({ skip }),
        /Invalid skip/,
        String(skip),
      );
    }
  });
});

void describe('normalizeBacklogWorkItems', () => {
  const raw: BacklogLevelWorkItems = {
    workItems: [
      { source: { id: 100 }, target: { id: 1, url: ' https://x/1 ' } },
      { source: undefined, target: { id: 2 } },
      { target: { id: 1 } },
      { target: { id: undefined } },
      { target: { id: 3.5 } },
      {},
      { source: { id: 200 }, target: { id: 3 } },
      { target: { id: 4 } },
    ],
  };

  void it('keeps backlog order, drops duplicates and invalid targets, and reports totals', () => {
    const page = normalizeBacklogWorkItems(
      raw,
      'Microsoft.RequirementCategory',
      {
        top: 10,
        skip: 0,
      },
    );
    assert.deepStrictEqual(page.workItemIds, [1, 2, 3, 4]);
    assert.strictEqual(page.total, 4);
    assert.strictEqual(page.count, 4);
    assert.strictEqual(page.hasMore, false);
    assert.strictEqual(page.nextSkip, undefined);
    assert.deepStrictEqual(page.references[0], {
      id: 1,
      parentId: 100,
      url: 'https://x/1',
    });
    assert.strictEqual(page.references[1].parentId, undefined);
    assert.strictEqual(page.references[2].parentId, 200);
  });

  void it('slices pages and reports the next offset while more items remain', () => {
    const first = normalizeBacklogWorkItems(raw, 'b', { top: 2, skip: 0 });
    assert.deepStrictEqual(first.workItemIds, [1, 2]);
    assert.strictEqual(first.hasMore, true);
    assert.strictEqual(first.nextSkip, 2);

    const second = normalizeBacklogWorkItems(raw, 'b', { top: 2, skip: 2 });
    assert.deepStrictEqual(second.workItemIds, [3, 4]);
    assert.strictEqual(second.hasMore, false);
    assert.strictEqual(second.total, 4);
  });

  void it('returns an empty page when skip passes the end or the response is empty', () => {
    const past = normalizeBacklogWorkItems(raw, 'b', { top: 5, skip: 50 });
    assert.deepStrictEqual(past.workItemIds, []);
    assert.strictEqual(past.hasMore, false);
    assert.strictEqual(past.total, 4);
    assert.strictEqual(
      normalizeBacklogWorkItems(undefined, 'b', { top: 5, skip: 0 }).total,
      0,
    );
    assert.strictEqual(
      normalizeBacklogWorkItems({}, 'b', { top: 5, skip: 0 }).total,
      0,
    );
  });
});

void describe('validateReorderRequest', () => {
  void it('builds the REST operation from ids and one anchor', () => {
    assert.deepStrictEqual(
      validateReorderRequest({ ids: [3, 1], previousId: 9 }),
      {
        ids: [3, 1],
        previousId: 9,
        nextId: undefined,
        iterationPath: undefined,
      },
    );
    assert.deepStrictEqual(
      validateReorderRequest({ ids: [3], nextId: 0 }).nextId,
      0,
    );
    assert.strictEqual(
      validateReorderRequest({ ids: [3], previousId: 0 }).previousId,
      0,
    );
  });

  void it('accepts iterationPath alone and trims it', () => {
    const op = validateReorderRequest({
      ids: [5],
      iterationPath: ' Proj\\Sprint 1 ',
    });
    assert.strictEqual(op.iterationPath, 'Proj\\Sprint 1');
  });

  void it('requires an anchor or an iterationPath', () => {
    assert.throws(
      () => validateReorderRequest({ ids: [1] }),
      /previousId, nextId, or iterationPath/,
    );
    assert.throws(
      () => validateReorderRequest({ ids: [1], iterationPath: '   ' }),
      /previousId, nextId, or iterationPath/,
    );
  });

  void it('rejects empty, oversized, duplicate, and non-positive ids', () => {
    assert.throws(
      () => validateReorderRequest({ ids: [], previousId: 1 }),
      /between 1 and 200/,
    );
    const tooMany = Array.from(
      { length: MAX_REORDER_IDS + 1 },
      (_, i) => i + 1,
    );
    assert.throws(
      () => validateReorderRequest({ ids: tooMany, previousId: 0 }),
      /between 1 and 200/,
    );
    const max = Array.from({ length: MAX_REORDER_IDS }, (_, i) => i + 1);
    assert.strictEqual(
      validateReorderRequest({ ids: max, previousId: 0 }).ids.length,
      200,
    );
    assert.throws(
      () => validateReorderRequest({ ids: [1, 2, 1], previousId: 9 }),
      /Duplicate work item ID 1/,
    );
    for (const bad of [0, -3, 1.5, Number.NaN]) {
      assert.throws(
        () => validateReorderRequest({ ids: [bad], previousId: 9 }),
        /must be a positive integer/,
        String(bad),
      );
    }
  });

  void it('rejects negative or fractional anchors and anchors that are also moved', () => {
    assert.throws(
      () => validateReorderRequest({ ids: [1], previousId: -1 }),
      /Invalid previousId/,
    );
    assert.throws(
      () => validateReorderRequest({ ids: [1], nextId: 1.5 }),
      /Invalid nextId/,
    );
    assert.throws(
      () => validateReorderRequest({ ids: [1, 2], previousId: 2 }),
      /previousId 2 must not also appear/,
    );
    assert.throws(
      () => validateReorderRequest({ ids: [1, 2], nextId: 1 }),
      /nextId 1 must not also appear/,
    );
  });

  void it('does not alias the caller ids array', () => {
    const ids = [4, 5];
    const op = validateReorderRequest({ ids, previousId: 0 });
    ids.push(6);
    assert.deepStrictEqual(op.ids, [4, 5]);
  });
});

void describe('normalizeReorderResults', () => {
  void it('keeps entries with numeric ids and preserves order values', () => {
    assert.deepStrictEqual(
      normalizeReorderResults([
        { id: 7, order: 1000 },
        { id: 8 },
        { order: 5 },
        {},
      ]),
      [
        { id: 7, order: 1000 },
        { id: 8, order: undefined },
      ],
    );
    assert.deepStrictEqual(normalizeReorderResults(undefined), []);
    assert.deepStrictEqual(normalizeReorderResults(null), []);
  });
});
