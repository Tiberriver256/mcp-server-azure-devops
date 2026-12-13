import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  TEST_CASE_STEPS_MAX,
  appendTestStepsXml,
  assertIsTestCaseWorkItem,
  buildUpdateTestCaseStepsPatch,
  escapeXml,
  formatTestStepsXml,
  mergeTestCaseSteps,
  normalizeUpdateTestCaseStepsResult,
  parseFormattedStepsText,
  parseTestStepsXml,
  resolveIncomingSteps,
  unescapeXml,
} from './test-case-steps-core.ts';

void describe('test-case-steps-core unit tests', () => {
  void describe('escapeXml / unescapeXml', () => {
    void it('escapes and unescapes all XML entities losslessly', () => {
      const sample = `<tag attr="a" single='b'> &amp; & value`;
      const escaped = escapeXml(sample);
      assert.strictEqual(unescapeXml(escaped), sample);
      assert.strictEqual(unescapeXml('a&#39;b'), "a'b");
    });
  });

  void describe('formatTestStepsXml & parseTestStepsXml', () => {
    void it('formats empty steps and parses empty/blank XML', () => {
      assert.strictEqual(
        formatTestStepsXml([]),
        '<steps id="0" last="1"></steps>',
      );
      assert.deepStrictEqual(parseTestStepsXml(undefined), []);
      assert.deepStrictEqual(parseTestStepsXml('   '), []);
      assert.deepStrictEqual(
        parseTestStepsXml('<steps id="0" last="1"></steps>'),
        [],
      );
    });

    void it('round-trips ValidateStep and ActionStep with XML special characters', () => {
      const steps = [
        {
          action: 'Open <login> & click "Sign in"',
          expectedResult: "Sees 'Home' & status > 0",
        },
        { action: 'Click Logout' },
      ];
      const xml = formatTestStepsXml(steps);
      assert.deepStrictEqual(parseTestStepsXml(xml), steps);
    });

    void it('parses plain unformatted parameterizedString and skips empty action steps', () => {
      const xml =
        '<steps id="0" last="4">' +
        '<step id="2" type="ActionStep"><parameterizedString>Plain action</parameterizedString><parameterizedString></parameterizedString></step>' +
        '<step id="3" type="ActionStep"><parameterizedString>   </parameterizedString><parameterizedString>Ignored</parameterizedString></step>' +
        '<step id="4" type="ActionStep"></step>' +
        '</steps>';
      assert.deepStrictEqual(parseTestStepsXml(xml), [
        { action: 'Plain action' },
      ]);
    });
  });

  void describe('parseFormattedStepsText & resolveIncomingSteps', () => {
    void it('parses numbered and unnumbered lines with and without pipe expectedResult', () => {
      const text =
        '1. Navigate to /login | Login form is shown\r\n' +
        '2) Enter credentials\n\n' +
        'Click Submit | Redirected to /home | with banner\r';
      assert.deepStrictEqual(parseFormattedStepsText(text), [
        { action: 'Navigate to /login', expectedResult: 'Login form is shown' },
        { action: 'Enter credentials' },
        {
          action: 'Click Submit',
          expectedResult: 'Redirected to /home | with banner',
        },
      ]);
    });

    void it('rejects blank stepsText or empty action before pipe', () => {
      assert.throws(
        () => parseFormattedStepsText('   \n  '),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => parseFormattedStepsText('1.  | Expected only'),
        AzureDevOpsValidationError,
      );
    });

    void it('enforces mutual exclusivity, non-empty actions, and 1..200 bounds', () => {
      assert.throws(
        () =>
          resolveIncomingSteps({
            steps: [{ action: 'A' }],
            stepsText: 'A',
          }),
        AzureDevOpsValidationError,
      );
      assert.throws(() => resolveIncomingSteps({}), AzureDevOpsValidationError);
      assert.throws(
        () => resolveIncomingSteps({ steps: [] }),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => resolveIncomingSteps({ steps: [{ action: '   ' }] }),
        AzureDevOpsValidationError,
      );

      const tooMany = Array.from(
        { length: TEST_CASE_STEPS_MAX + 1 },
        (_, i) => ({
          action: `Step ${i + 1}`,
        }),
      );
      assert.throws(
        () => resolveIncomingSteps({ steps: tooMany }),
        AzureDevOpsValidationError,
      );

      assert.deepStrictEqual(
        resolveIncomingSteps({
          steps: [
            { action: '  Do A  ', expectedResult: '  See B  ' },
            { action: 'Do C', expectedResult: '   ' },
          ],
        }),
        [{ action: 'Do A', expectedResult: 'See B' }, { action: 'Do C' }],
      );

      assert.deepStrictEqual(
        resolveIncomingSteps({ stepsText: '1. Run | Pass' }),
        [{ action: 'Run', expectedResult: 'Pass' }],
      );
    });
  });

  void describe('mergeTestCaseSteps & assertIsTestCaseWorkItem', () => {
    void it('merges replace and append modes and enforces combined max', () => {
      const existing = [{ action: 'Existing 1' }];
      const incoming = [{ action: 'New 1' }];
      assert.deepStrictEqual(
        mergeTestCaseSteps(existing, incoming, 'replace'),
        [{ action: 'New 1' }],
      );
      assert.deepStrictEqual(mergeTestCaseSteps(existing, incoming, 'append'), [
        { action: 'Existing 1' },
        { action: 'New 1' },
      ]);

      const full = Array.from({ length: TEST_CASE_STEPS_MAX }, (_, i) => ({
        action: `S${i}`,
      }));
      assert.throws(
        () => mergeTestCaseSteps(full, incoming, 'append'),
        AzureDevOpsValidationError,
      );
    });

    void it('validates Test Case work item type case-insensitively', () => {
      assert.doesNotThrow(() => assertIsTestCaseWorkItem(10, 'Test Case'));
      assert.doesNotThrow(() => assertIsTestCaseWorkItem(10, '  test case '));
      assert.throws(
        () => assertIsTestCaseWorkItem(10, 'Bug'),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => assertIsTestCaseWorkItem(10, undefined),
        AzureDevOpsValidationError,
      );
    });
  });

  void describe('buildUpdateTestCaseStepsPatch & normalizeUpdateTestCaseStepsResult', () => {
    void it('builds patch with test /rev guard and optional title/priority/state', () => {
      const patch = buildUpdateTestCaseStepsPatch({
        stepsXml: '<steps id="0" last="2"></steps>',
        expectedRevision: 5,
        title: '  Updated Title  ',
        priority: 2,
        state: '  Ready  ',
      });
      assert.deepStrictEqual(patch, [
        { op: 'test', path: '/rev', value: 5 },
        {
          op: 'add',
          path: '/fields/Microsoft.VSTS.TCM.Steps',
          value: '<steps id="0" last="2"></steps>',
        },
        { op: 'add', path: '/fields/System.Title', value: 'Updated Title' },
        { op: 'add', path: '/fields/Microsoft.VSTS.Common.Priority', value: 2 },
        { op: 'add', path: '/fields/System.State', value: 'Ready' },
      ]);
    });

    void it('rejects invalid expectedRevision, title, priority, or state', () => {
      assert.throws(
        () =>
          buildUpdateTestCaseStepsPatch({
            stepsXml: '<steps/>',
            expectedRevision: -1,
          }),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () =>
          buildUpdateTestCaseStepsPatch({ stepsXml: '<steps/>', title: ' ' }),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () =>
          buildUpdateTestCaseStepsPatch({ stepsXml: '<steps/>', priority: 5 }),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () =>
          buildUpdateTestCaseStepsPatch({ stepsXml: '<steps/>', state: '' }),
        AzureDevOpsValidationError,
      );
    });

    void it('normalizes full and minimal work item responses with 1-based stepNumber', () => {
      const full = normalizeUpdateTestCaseStepsResult(
        {
          id: 500,
          rev: 6,
          url: 'https://dev.azure.com/org/_apis/wit/workItems/500',
          fields: {
            'System.Title': 'Login Flow',
            'Microsoft.VSTS.Common.Priority': 1,
            'System.State': 'Ready',
          },
        },
        {
          projectId: 'MyProj',
          testCaseId: 500,
          mode: 'append',
          previousStepCount: 1,
          addedStepCount: 1,
          steps: [
            { action: 'Open app' },
            { action: 'Click login', expectedResult: 'Dashboard loads' },
          ],
          stepsXml: '<steps/>',
        },
      );
      assert.deepStrictEqual(full, {
        projectId: 'MyProj',
        testCaseId: 500,
        mode: 'append',
        revision: 6,
        title: 'Login Flow',
        priority: 1,
        state: 'Ready',
        previousStepCount: 1,
        addedStepCount: 1,
        stepCount: 2,
        steps: [
          { stepNumber: 1, action: 'Open app' },
          {
            stepNumber: 2,
            action: 'Click login',
            expectedResult: 'Dashboard loads',
          },
        ],
        stepsXml: '<steps/>',
        url: 'https://dev.azure.com/org/_apis/wit/workItems/500',
      });

      const minimal = normalizeUpdateTestCaseStepsResult(
        {},
        {
          projectId: 'MyProj',
          testCaseId: 501,
          mode: 'replace',
          addedStepCount: 1,
          steps: [{ action: 'Step 1' }],
          stepsXml: '<steps/>',
        },
      );
      assert.deepStrictEqual(minimal, {
        projectId: 'MyProj',
        testCaseId: 501,
        mode: 'replace',
        addedStepCount: 1,
        stepCount: 1,
        steps: [{ stepNumber: 1, action: 'Step 1' }],
        stepsXml: '<steps/>',
      });
    });
  });

  void describe('appendTestStepsXml', () => {
    void it('preserves <compref> Shared Steps and multi-paragraph HTML byte-for-byte with strictly increasing IDs and updated last', () => {
      const existingXml =
        '<steps id="0" last="3">' +
        '<step id="2" type="ValidateStep">' +
        '<parameterizedString isformatted="true">&lt;DIV&gt;&lt;P&gt;Line 1&lt;/P&gt;&lt;P&gt;Line 2&lt;/P&gt;&lt;/DIV&gt;</parameterizedString>' +
        '<parameterizedString isformatted="true">&lt;P&gt;Expect A&lt;/P&gt;&lt;P&gt;Expect B&lt;/P&gt;</parameterizedString>' +
        '<description/>' +
        '</step>' +
        '<compref id="3" ref="999"></compref>' +
        '</steps>';

      const appended = appendTestStepsXml(existingXml, [
        { action: 'Verify logout', expectedResult: 'Session cleared' },
        { action: 'Close browser' },
      ]);

      assert.ok(appended.startsWith('<steps id="0" last="5">'));
      assert.ok(
        appended.includes(
          '&lt;DIV&gt;&lt;P&gt;Line 1&lt;/P&gt;&lt;P&gt;Line 2&lt;/P&gt;&lt;/DIV&gt;',
        ),
      );
      assert.ok(appended.includes('<compref id="3" ref="999"></compref>'));
      assert.ok(appended.includes('<step id="4" type="ValidateStep">'));
      assert.ok(appended.includes('<step id="5" type="ActionStep">'));
      assert.ok(appended.endsWith('</steps>'));
    });

    void it('handles empty, self-closing, missing-last, stale-last, unclosed, and non-steps XML inputs cleanly', () => {
      // No new steps
      assert.strictEqual(
        appendTestStepsXml(undefined, []),
        '<steps id="0" last="1"></steps>',
      );
      const untouched =
        '<steps id="0" last="2"><compref id="2" ref="1"/></steps>';
      assert.strictEqual(appendTestStepsXml(untouched, []), untouched);

      // Empty existing XML
      assert.strictEqual(
        appendTestStepsXml('   ', [{ action: 'First' }]),
        formatTestStepsXml([{ action: 'First' }]),
      );

      // Self-closing <steps id="0" last="0" />
      const fromSelfClosing = appendTestStepsXml('<steps id="0" last="0" />', [
        { action: 'Start' },
      ]);
      assert.ok(fromSelfClosing.startsWith('<steps id="0" last="2">'));
      assert.ok(fromSelfClosing.includes('<step id="2" type="ActionStep">'));
      assert.ok(fromSelfClosing.endsWith('</steps>'));

      // Missing last attribute and compref ID higher than default 1
      const fromMissingLast = appendTestStepsXml(
        '<steps id="0"><compref id="7" ref="42"></compref><step id="2" type="ActionStep"></step></steps>',
        [{ action: 'After compref' }],
      );
      assert.ok(fromMissingLast.startsWith('<steps id="0" last="8">'));
      assert.ok(
        fromMissingLast.includes('<compref id="7" ref="42"></compref>'),
      );
      assert.ok(fromMissingLast.includes('<step id="8" type="ActionStep">'));

      // Unclosed <steps> tag
      const fromUnclosed = appendTestStepsXml(
        '<steps id="0" last="2"><compref id="2" ref="10"/>',
        [{ action: 'Tail' }],
      );
      assert.ok(fromUnclosed.startsWith('<steps id="0" last="3">'));
      assert.ok(fromUnclosed.includes('<compref id="2" ref="10"/>'));
      assert.ok(fromUnclosed.includes('<step id="3" type="ActionStep">'));
      assert.ok(fromUnclosed.endsWith('</steps>'));

      // Degenerate non-<steps> XML falls back to formatTestStepsXml
      const fromFallback = appendTestStepsXml('<other/>', [{ action: 'Only' }]);
      assert.strictEqual(
        fromFallback,
        formatTestStepsXml([{ action: 'Only' }]),
      );
    });
  });
});
