import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import {
  buildMyWorkItemsWiql,
  buildRecentActivityResponse,
  extractIdentityDisplayName,
  normalizeActivityType,
  normalizeFilterValues,
  normalizeWorkItemSummary,
  sortMyWorkItems,
  toIsoDateString,
  validateMyWorkItemsPagination,
} from './my-work-items-query.ts';

void describe('my-work-items-query pure core unit tests', () => {
  void it('normalizes filter values by trimming, dropping blanks, and deduplicating case-insensitively', () => {
    assert.deepStrictEqual(normalizeFilterValues(undefined), []);
    assert.deepStrictEqual(normalizeFilterValues([]), []);
    assert.deepStrictEqual(
      normalizeFilterValues(['  Active ', '', '   ', 'active', 'New', 'NEW']),
      ['Active', 'New'],
    );
  });

  void it('validates top and skip pagination boundaries', () => {
    assert.deepStrictEqual(validateMyWorkItemsPagination(), {
      top: 50,
      skip: 0,
    });
    assert.deepStrictEqual(validateMyWorkItemsPagination(200, 10), {
      top: 200,
      skip: 10,
    });
    assert.throws(
      () => validateMyWorkItemsPagination(0, 0),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyWorkItemsPagination(201, 0),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyWorkItemsPagination(1.5, 0),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyWorkItemsPagination(10, -1),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => validateMyWorkItemsPagination(10, 1.5),
      AzureDevOpsValidationError,
    );
  });

  void it('builds safe WIQL for assigned and created modes with escaping and filters', () => {
    assert.strictEqual(
      buildMyWorkItemsWiql({ mode: 'assigned' }),
      "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.State] NOT IN ('Closed', 'Done', 'Removed') ORDER BY [System.ChangedDate] DESC, [System.Id] ASC",
    );

    assert.strictEqual(
      buildMyWorkItemsWiql({
        mode: 'created',
        projectId: "O'Connor's Project",
        excludeClosed: false,
      }),
      "SELECT [System.Id] FROM WorkItems WHERE [System.CreatedBy] = @Me AND [System.TeamProject] = 'O''Connor''s Project' ORDER BY [System.ChangedDate] DESC, [System.Id] ASC",
    );

    assert.strictEqual(
      buildMyWorkItemsWiql({
        mode: 'assigned',
        projectId: 'Alpha',
        states: ['Active', "Won't Fix"],
        workItemTypes: ['Bug', 'User Story'],
      }),
      "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.TeamProject] = 'Alpha' AND [System.State] IN ('Active', 'Won''t Fix') AND [System.WorkItemType] IN ('Bug', 'User Story') ORDER BY [System.ChangedDate] DESC, [System.Id] ASC",
    );

    assert.throws(
      () =>
        buildMyWorkItemsWiql({
          mode: 'assigned',
          projectId: 'Bad\nProject',
        }),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () =>
        buildMyWorkItemsWiql({
          mode: 'assigned',
          states: ['Active\0'],
        }),
      AzureDevOpsValidationError,
    );
  });

  void it('normalizes activity types, ISO dates, and identity display names', () => {
    assert.strictEqual(normalizeActivityType(0), 'visited');
    assert.strictEqual(normalizeActivityType(1), 'edited');
    assert.strictEqual(normalizeActivityType(2), 'deleted');
    assert.strictEqual(normalizeActivityType(3), 'restored');
    assert.strictEqual(normalizeActivityType(99), 'unknown');
    assert.strictEqual(normalizeActivityType(' Edited '), 'edited');
    assert.strictEqual(normalizeActivityType('other'), 'unknown');
    assert.strictEqual(normalizeActivityType(undefined), 'unknown');

    assert.strictEqual(
      toIsoDateString(new Date('2026-12-10T08:00:00Z')),
      '2026-12-10T08:00:00.000Z',
    );
    assert.strictEqual(toIsoDateString(new Date('invalid')), undefined);
    assert.strictEqual(
      toIsoDateString(' 2026-12-10T08:00:00Z '),
      '2026-12-10T08:00:00.000Z',
    );
    assert.strictEqual(toIsoDateString('   '), undefined);
    assert.strictEqual(toIsoDateString('not-a-date'), undefined);
    assert.strictEqual(toIsoDateString(undefined), undefined);

    assert.strictEqual(extractIdentityDisplayName(' Alice '), 'Alice');
    assert.strictEqual(extractIdentityDisplayName('   '), undefined);
    assert.strictEqual(
      extractIdentityDisplayName({ displayName: ' Bob ', uniqueName: 'bob@x' }),
      'Bob',
    );
    assert.strictEqual(
      extractIdentityDisplayName({ displayName: ' ', uniqueName: 'bob@x' }),
      'bob@x',
    );
    assert.strictEqual(extractIdentityDisplayName({}), undefined);
    assert.strictEqual(extractIdentityDisplayName(null), undefined);
  });

  void it('normalizes hydrated WorkItem records and drops invalid IDs', () => {
    assert.strictEqual(normalizeWorkItemSummary({}), undefined);
    assert.strictEqual(normalizeWorkItemSummary({ id: 1.5 }), undefined);

    assert.deepStrictEqual(normalizeWorkItemSummary({ id: 7 }), { id: 7 });

    assert.deepStrictEqual(
      normalizeWorkItemSummary({
        id: 42,
        url: 'https://dev.azure.com/org/proj/_apis/wit/workItems/42',
        fields: {
          'System.Title': 'Fix login bug',
          'System.State': 'Active',
          'System.WorkItemType': 'Bug',
          'System.TeamProject': 'Core',
          'System.AssignedTo': { displayName: 'Ada Lovelace' },
          'System.CreatedBy': 'grace@example.com',
          'System.ChangedDate': '2026-12-11T10:00:00Z',
          'System.AreaPath': 'Core\\Auth',
          'System.IterationPath': 'Core\\Sprint 1',
          'Microsoft.VSTS.Common.Priority': 1,
        },
      }),
      {
        id: 42,
        title: 'Fix login bug',
        state: 'Active',
        workItemType: 'Bug',
        project: 'Core',
        assignedTo: 'Ada Lovelace',
        createdBy: 'grace@example.com',
        changedDate: '2026-12-11T10:00:00.000Z',
        areaPath: 'Core\\Auth',
        iterationPath: 'Core\\Sprint 1',
        priority: 1,
        url: 'https://dev.azure.com/org/proj/_apis/wit/workItems/42',
      },
    );

    assert.deepStrictEqual(
      normalizeWorkItemSummary({
        id: 43,
        fields: {
          'System.Title': 123,
          'System.ChangedDate': 12345,
          'Microsoft.VSTS.Common.Priority': Number.NaN,
        },
      }),
      { id: 43 },
    );

    assert.deepStrictEqual(
      normalizeWorkItemSummary({
        id: 44,
        fields: {
          'System.Title': '   ',
          'System.ChangedDate': new Date('2026-12-11T12:00:00Z'),
        },
      }),
      { id: 44, changedDate: '2026-12-11T12:00:00.000Z' },
    );
  });

  void it('sorts summaries deterministically with missing or invalid timestamps last and tie-breaks by id ascending', () => {
    const sorted = sortMyWorkItems([
      { id: 5, changedDate: '2026-12-10T00:00:00.000Z' },
      { id: 2 },
      { id: 9, changedDate: 'not-a-date' },
      { id: 3, changedDate: '2026-12-10T00:00:00.000Z' },
      { id: 1, activityDate: '2026-12-12T00:00:00.000Z' },
    ]);
    assert.deepStrictEqual(
      sorted.map((item) => item.id),
      [1, 3, 5, 2, 9],
    );
  });

  void it('filters, sorts, and paginates recent activity items accurately', () => {
    const raw = [
      { id: undefined, title: 'Missing ID' },
      {
        id: 10,
        title: 'Visited bug',
        state: 'Active',
        workItemType: 'Bug',
        teamProject: 'Alpha',
        activityType: 0,
        activityDate: new Date('2026-12-11T10:00:00Z'),
        changedDate: new Date('2026-12-10T10:00:00Z'),
        assignedTo: { displayName: 'Ada' },
      },
      {
        id: 11,
        title: 'Closed task',
        state: 'Closed',
        workItemType: 'Task',
        teamProject: 'Alpha',
        activityType: 1,
        activityDate: new Date('2026-12-12T10:00:00Z'),
      },
      {
        id: 12,
        title: 'Other project item',
        state: 'Active',
        workItemType: 'Bug',
        teamProject: 'Beta',
        activityType: 1,
        activityDate: new Date('2026-12-12T12:00:00Z'),
      },
      {
        id: 13,
        title: 'Edited bug',
        state: 'Active',
        workItemType: 'Bug',
        teamProject: 'Alpha',
        activityType: 1,
        activityDate: new Date('2026-12-12T09:00:00Z'),
      },
      {
        id: 14,
        title: 'Deleted story',
        state: 'Active',
        workItemType: 'User Story',
        teamProject: 'Alpha',
        activityType: 2,
        activityDate: new Date('2026-12-12T08:00:00Z'),
      },
    ];

    const filtered = buildRecentActivityResponse(raw, {
      projectId: 'alpha',
      activityTypes: ['visited', 'edited'],
      excludeClosed: true,
      top: 1,
      skip: 0,
    });

    assert.deepStrictEqual(filtered, {
      mode: 'recent_activity',
      projectId: 'alpha',
      count: 1,
      totalCount: 2,
      hasMore: true,
      items: [
        {
          id: 13,
          title: 'Edited bug',
          state: 'Active',
          workItemType: 'Bug',
          project: 'Alpha',
          activityDate: '2026-12-12T09:00:00.000Z',
          activityType: 'edited',
        },
      ],
    });

    const byStateAndType = buildRecentActivityResponse(raw, {
      states: ['Active'],
      workItemTypes: ['Bug'],
      top: 10,
    });
    assert.deepStrictEqual(
      byStateAndType.items.map((item) => item.id),
      [12, 13, 10],
    );
    assert.strictEqual(byStateAndType.hasMore, false);
    assert.strictEqual(byStateAndType.projectId, undefined);

    const defaults = buildRecentActivityResponse([{ id: 1 }]);
    assert.deepStrictEqual(defaults, {
      mode: 'recent_activity',
      count: 1,
      totalCount: 1,
      hasMore: false,
      items: [{ id: 1, activityType: 'unknown' }],
    });
  });
});
