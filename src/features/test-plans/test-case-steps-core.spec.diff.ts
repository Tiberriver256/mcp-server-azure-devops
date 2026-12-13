import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import { UpdateTestCaseStepsOutputSchema } from './schemas.ts';
import {
  appendTestStepsXml,
  formatTestStepsXml,
  normalizeUpdateTestCaseStepsResult,
  parseTestStepsXml,
} from './test-case-steps-core.ts';

void describe('test-case-steps-core differential & AJV outputSchema tests', () => {
  void it('validates normalizeUpdateTestCaseStepsResult output against AJV compiled UpdateTestCaseStepsOutputSchema', () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(UpdateTestCaseStepsOutputSchema),
    );

    const steps = [
      { action: 'Open login page', expectedResult: 'Form renders' },
      { action: 'Submit valid credentials', expectedResult: 'User logged in' },
    ];
    const stepsXml = formatTestStepsXml(steps);

    const sample = normalizeUpdateTestCaseStepsResult(
      {
        id: 301,
        rev: 4,
        url: 'https://dev.azure.com/org/_apis/wit/workItems/301',
        fields: {
          'System.Title': 'Auth Smoke Test',
          'Microsoft.VSTS.Common.Priority': 1,
          'System.State': 'Ready',
        },
      },
      {
        projectId: 'MyProj',
        testCaseId: 301,
        mode: 'append',
        previousStepCount: 1,
        addedStepCount: 1,
        steps,
        stepsXml,
      },
    );

    const validation = validator(sample);
    assert.strictEqual(
      validation.valid,
      true,
      validation.valid ? undefined : validation.errorMessage,
    );
    assert.deepStrictEqual(parseTestStepsXml(sample.stepsXml), steps);
  });

  void it('appendTestStepsXml matches formatTestStepsXml on plain steps while preserving <compref> on mixed XML', () => {
    const baseSteps = [{ action: 'Step A', expectedResult: 'Res A' }];
    const extraSteps = [{ action: 'Step B' }];
    const baseXml = formatTestStepsXml(baseSteps);
    assert.strictEqual(
      appendTestStepsXml(baseXml, extraSteps),
      formatTestStepsXml([...baseSteps, ...extraSteps]),
    );

    const mixedXml =
      '<steps id="0" last="3"><step id="2" type="ActionStep">' +
      '<parameterizedString isformatted="true">&lt;P&gt;P1&lt;/P&gt;&lt;P&gt;P2&lt;/P&gt;</parameterizedString>' +
      '<parameterizedString isformatted="true"></parameterizedString><description/></step>' +
      '<compref id="3" ref="999"></compref></steps>';
    const spliced = appendTestStepsXml(mixedXml, extraSteps);
    assert.ok(spliced.includes('<compref id="3" ref="999"></compref>'));
    assert.ok(spliced.includes('&lt;P&gt;P1&lt;/P&gt;&lt;P&gt;P2&lt;/P&gt;'));
    assert.ok(spliced.startsWith('<steps id="0" last="4">'));
    assert.ok(spliced.includes('<step id="4" type="ActionStep">'));
  });
});
