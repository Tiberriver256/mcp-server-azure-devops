import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';

export const TEST_CASE_STEPS_MAX = 200;
export const TEST_CASE_STEP_MODES = ['replace', 'append'] as const;
export type TestCaseStepMode = (typeof TEST_CASE_STEP_MODES)[number];

export interface TestCaseStepData {
  readonly action: string;
  readonly expectedResult?: string | undefined;
}

export interface NumberedTestCaseStep {
  readonly stepNumber: number;
  readonly action: string;
  readonly expectedResult?: string;
}

export interface TestCasePatchOperation {
  readonly op: 'add' | 'replace' | 'test';
  readonly path: string;
  readonly value: unknown;
}

export interface UpdateTestCaseStepsResult {
  readonly projectId: string;
  readonly testCaseId: number;
  readonly mode: TestCaseStepMode;
  readonly revision?: number;
  readonly title?: string;
  readonly priority?: number;
  readonly state?: string;
  readonly previousStepCount?: number;
  readonly addedStepCount: number;
  readonly stepCount: number;
  readonly steps: NumberedTestCaseStep[];
  readonly stepsXml: string;
  readonly url?: string;
}

const STEP_BLOCK_RE = /<step\b[^>]*>([\s\S]*?)<\/step>/gi;
const PARAM_STRING_RE =
  /<parameterizedString\b[^>]*>([\s\S]*?)<\/parameterizedString>/gi;
const LEADING_STEP_NUMBER_RE = /^\d+[.)]\s+/;
const OUTER_WRAPPER_TAG_RE = /^<(?:p|div)\b[^>]*>([\s\S]*)<\/(?:p|div)>$/i;
const STEPS_OPEN_TAG_RE = /<steps\b([^>]*)>/i;
const LAST_ATTR_RE = /\blast\s*=\s*["'](\d+)["']/i;
const NODE_ID_RE = /<(?:step|compref)\b[^>]*\bid\s*=\s*["'](\d+)["']/gi;

const XML_ESCAPE_RE = /[&<>"']/g;
const XML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

const XML_UNESCAPE_RE = /&(?:apos|#39|quot|gt|lt|amp);/g;
const XML_UNESCAPE_MAP: Readonly<Record<string, string>> = {
  '&apos;': "'",
  '&#39;': "'",
  '&quot;': '"',
  '&gt;': '>',
  '&lt;': '<',
  '&amp;': '&',
};

/**
 * Escape XML special characters in a single pass.
 */
export function escapeXml(value: string): string {
  return value.replace(XML_ESCAPE_RE, (ch) => XML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Unescape XML character entities in a single pass without double-unescaping.
 */
export function unescapeXml(value: string): string {
  return value.replace(
    XML_UNESCAPE_RE,
    (entity) => XML_UNESCAPE_MAP[entity] ?? entity,
  );
}

function formatStepElement(step: TestCaseStepData, stepId: number): string {
  const trimmedExpected = step.expectedResult?.trim() ?? '';
  const hasExpected = trimmedExpected !== '';
  const stepType = hasExpected ? 'ValidateStep' : 'ActionStep';
  const actionXml = escapeXml(`<P>${escapeXml(step.action)}</P>`);
  const expectedXml = hasExpected
    ? escapeXml(`<P>${escapeXml(trimmedExpected)}</P>`)
    : '';

  return (
    `<step id="${stepId}" type="${stepType}">` +
    `<parameterizedString isformatted="true">${actionXml}</parameterizedString>` +
    `<parameterizedString isformatted="true">${expectedXml}</parameterizedString>` +
    `<description/>` +
    `</step>`
  );
}

/**
 * Encode structured test steps into Azure DevOps `Microsoft.VSTS.TCM.Steps` XML.
 * Step IDs are sequential integers starting at 2 so Azure DevOps persists
 * step-level execution outcomes correctly.
 */
export function formatTestStepsXml(steps: readonly TestCaseStepData[]): string {
  if (steps.length === 0) {
    return '<steps id="0" last="1"></steps>';
  }

  const lastId = steps.length + 1;
  const stepElements = steps
    .map((step, index) => formatStepElement(step, index + 2))
    .join('');

  return `<steps id="0" last="${lastId}">${stepElements}</steps>`;
}

/**
 * Losslessly splice new `<step>` elements into existing `Microsoft.VSTS.TCM.Steps`
 * XML without parsing or re-encoding existing `<step>` or `<compref>` (Shared Steps)
 * nodes, preserving multi-paragraph HTML, nested tags, and attributes byte-for-byte.
 */
export function appendTestStepsXml(
  existingXml: string | undefined,
  newSteps: readonly TestCaseStepData[],
): string {
  if (newSteps.length === 0) {
    return existingXml && existingXml.trim().length > 0
      ? existingXml
      : '<steps id="0" last="1"></steps>';
  }

  if (!existingXml || existingXml.trim().length === 0) {
    return formatTestStepsXml(newSteps);
  }

  const openMatch = STEPS_OPEN_TAG_RE.exec(existingXml);
  if (!openMatch) {
    return formatTestStepsXml([...parseTestStepsXml(existingXml), ...newSteps]);
  }

  const rawAttrs = openMatch[1] ?? '';
  const trimmedRightAttrs = rawAttrs.trimEnd();
  const isSelfClosing = trimmedRightAttrs.endsWith('/');
  const cleanAttrs = isSelfClosing
    ? trimmedRightAttrs.slice(0, -1).trimEnd()
    : rawAttrs;

  const lastMatch = LAST_ATTR_RE.exec(cleanAttrs);
  const lastAttrVal = lastMatch?.[1];
  let maxId = Math.max(
    lastAttrVal !== undefined ? Number.parseInt(lastAttrVal, 10) : 1,
    1,
  );

  NODE_ID_RE.lastIndex = 0;
  let idMatch = NODE_ID_RE.exec(existingXml);
  while (idMatch !== null) {
    const idVal = idMatch[1];
    if (idVal !== undefined) {
      const parsedId = Number.parseInt(idVal, 10);
      if (parsedId > maxId) {
        maxId = parsedId;
      }
    }
    idMatch = NODE_ID_RE.exec(existingXml);
  }

  const appendedXml = newSteps
    .map((step, index) => formatStepElement(step, maxId + 1 + index))
    .join('');
  const newLast = maxId + newSteps.length;

  const updatedAttrs = LAST_ATTR_RE.test(cleanAttrs)
    ? cleanAttrs.replace(LAST_ATTR_RE, `last="${newLast}"`)
    : `${cleanAttrs} last="${newLast}"`;
  const updatedOpenTag = `<steps${updatedAttrs}>`;
  const openStart = openMatch.index;
  const openEnd = openStart + openMatch[0].length;

  if (isSelfClosing) {
    return (
      existingXml.slice(0, openStart) +
      updatedOpenTag +
      appendedXml +
      '</steps>' +
      existingXml.slice(openEnd)
    );
  }

  const closeIdx = existingXml.toLowerCase().lastIndexOf('</steps>');
  if (closeIdx === -1) {
    return (
      existingXml.slice(0, openStart) +
      updatedOpenTag +
      existingXml.slice(openEnd) +
      appendedXml +
      '</steps>'
    );
  }

  return (
    existingXml.slice(0, openStart) +
    updatedOpenTag +
    existingXml.slice(openEnd, closeIdx) +
    appendedXml +
    existingXml.slice(closeIdx)
  );
}

function decodeParameterizedString(rawInner: string): string {
  const unescapedOuter = unescapeXml(rawInner).trim();
  const wrapperMatch = OUTER_WRAPPER_TAG_RE.exec(unescapedOuter);
  const inner = wrapperMatch?.[1];
  if (inner !== undefined) {
    return unescapeXml(inner).trim();
  }
  return unescapedOuter;
}

/**
 * Parse existing `<step>` elements from `Microsoft.VSTS.TCM.Steps` XML into
 * normalized `{ action, expectedResult? }` entries.
 */
export function parseTestStepsXml(xml: string | undefined): TestCaseStepData[] {
  if (!xml || xml.trim().length === 0) {
    return [];
  }

  const parsed: TestCaseStepData[] = [];
  STEP_BLOCK_RE.lastIndex = 0;
  let stepMatch = STEP_BLOCK_RE.exec(xml);
  while (stepMatch !== null) {
    const stepBody = stepMatch[1] ?? '';
    PARAM_STRING_RE.lastIndex = 0;
    let action = '';
    let expected = '';
    let paramIndex = 0;
    let paramMatch = PARAM_STRING_RE.exec(stepBody);
    while (paramMatch !== null && paramIndex < 2) {
      const decoded = decodeParameterizedString(paramMatch[1] ?? '');
      if (paramIndex === 0) {
        action = decoded;
      } else {
        expected = decoded;
      }
      paramIndex += 1;
      paramMatch = PARAM_STRING_RE.exec(stepBody);
    }

    if (action.length > 0) {
      parsed.push(
        expected.length > 0 ? { action, expectedResult: expected } : { action },
      );
    }
    stepMatch = STEP_BLOCK_RE.exec(xml);
  }

  return parsed;
}

/**
 * Parse formatted text steps (one step per line, optional `1.` / `1)` prefix,
 * optional `|` separator between action and expected result).
 */
export function parseFormattedStepsText(stepsText: string): TestCaseStepData[] {
  const lines = stepsText
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    throw new AzureDevOpsValidationError(
      'stepsText must contain at least one non-empty step line',
    );
  }

  const parsed: TestCaseStepData[] = [];
  for (const line of lines) {
    const withoutPrefix = line.replace(LEADING_STEP_NUMBER_RE, '').trim();
    const pipeIndex = withoutPrefix.indexOf('|');
    const action = (
      pipeIndex >= 0 ? withoutPrefix.slice(0, pipeIndex) : withoutPrefix
    ).trim();
    const expectedResult =
      pipeIndex >= 0 ? withoutPrefix.slice(pipeIndex + 1).trim() : '';

    if (action.length === 0) {
      throw new AzureDevOpsValidationError(
        `Invalid step line "${line}": step action must be non-empty`,
      );
    }

    parsed.push(
      expectedResult.length > 0 ? { action, expectedResult } : { action },
    );
  }

  return parsed;
}

/**
 * Validate and resolve incoming steps from either `steps` or `stepsText` (mutually exclusive).
 */
export function resolveIncomingSteps(input: {
  readonly steps?: readonly TestCaseStepData[] | undefined;
  readonly stepsText?: string | undefined;
}): TestCaseStepData[] {
  const { steps, stepsText } = input;
  let rawSteps: readonly TestCaseStepData[];
  if (steps !== undefined) {
    if (stepsText !== undefined) {
      throw new AzureDevOpsValidationError(
        'Provide either steps or stepsText, not both',
      );
    }
    rawSteps = steps;
  } else if (stepsText !== undefined) {
    rawSteps = parseFormattedStepsText(stepsText);
  } else {
    throw new AzureDevOpsValidationError(
      'Either steps or stepsText is required',
    );
  }

  if (rawSteps.length === 0) {
    throw new AzureDevOpsValidationError('At least one step is required');
  }
  if (rawSteps.length > TEST_CASE_STEPS_MAX) {
    throw new AzureDevOpsValidationError(
      `At most ${TEST_CASE_STEPS_MAX} steps are allowed`,
    );
  }

  const normalized: TestCaseStepData[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const step = rawSteps[i];
    if (step === undefined) {
      continue;
    }
    const action = step.action.trim();
    if (action.length === 0) {
      throw new AzureDevOpsValidationError(
        `Step ${i + 1} action must be non-empty`,
      );
    }
    const expected = step.expectedResult?.trim();
    normalized.push(
      expected && expected.length > 0
        ? { action, expectedResult: expected }
        : { action },
    );
  }

  return normalized;
}

/**
 * Merge existing steps with incoming steps according to `mode` and enforce max count.
 */
export function mergeTestCaseSteps(
  existingSteps: readonly TestCaseStepData[],
  incomingSteps: readonly TestCaseStepData[],
  mode: TestCaseStepMode,
): TestCaseStepData[] {
  const merged =
    mode === 'append'
      ? [...existingSteps, ...incomingSteps]
      : [...incomingSteps];

  if (merged.length > TEST_CASE_STEPS_MAX) {
    throw new AzureDevOpsValidationError(
      `Combined step count (${merged.length}) exceeds maximum of ${TEST_CASE_STEPS_MAX}`,
    );
  }

  return merged;
}

/**
 * Assert that a fetched work item is a Test Case.
 */
export function assertIsTestCaseWorkItem(
  workItemId: number,
  workItemType: unknown,
): void {
  if (
    typeof workItemType !== 'string' ||
    workItemType.trim().toLowerCase() !== 'test case'
  ) {
    const actual =
      typeof workItemType === 'string' && workItemType.trim().length > 0
        ? workItemType.trim()
        : 'unknown';
    throw new AzureDevOpsValidationError(
      `Work item ${workItemId} is of type "${actual}", expected "Test Case"`,
    );
  }
}

/**
 * Build the JSON Patch document for updating a Test Case's steps and optional metadata.
 */
export function buildUpdateTestCaseStepsPatch(options: {
  readonly stepsXml: string;
  readonly expectedRevision?: number | undefined;
  readonly title?: string | undefined;
  readonly priority?: number | undefined;
  readonly state?: string | undefined;
}): TestCasePatchOperation[] {
  const ops: TestCasePatchOperation[] = [];

  if (options.expectedRevision !== undefined) {
    if (
      !Number.isInteger(options.expectedRevision) ||
      options.expectedRevision < 0
    ) {
      throw new AzureDevOpsValidationError(
        'expectedRevision must be a non-negative integer',
      );
    }
    ops.push({
      op: 'test',
      path: '/rev',
      value: options.expectedRevision,
    });
  }

  ops.push({
    op: 'add',
    path: '/fields/Microsoft.VSTS.TCM.Steps',
    value: options.stepsXml,
  });

  if (options.title !== undefined) {
    const trimmedTitle = options.title.trim();
    if (trimmedTitle.length === 0) {
      throw new AzureDevOpsValidationError('title must be non-empty');
    }
    ops.push({
      op: 'add',
      path: '/fields/System.Title',
      value: trimmedTitle,
    });
  }

  if (options.priority !== undefined) {
    if (
      !Number.isInteger(options.priority) ||
      options.priority < 1 ||
      options.priority > 4
    ) {
      throw new AzureDevOpsValidationError(
        'priority must be an integer between 1 and 4',
      );
    }
    ops.push({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Common.Priority',
      value: options.priority,
    });
  }

  if (options.state !== undefined) {
    const trimmedState = options.state.trim();
    if (trimmedState.length === 0) {
      throw new AzureDevOpsValidationError('state must be non-empty');
    }
    ops.push({
      op: 'add',
      path: '/fields/System.State',
      value: trimmedState,
    });
  }

  return ops;
}

/**
 * Build the normalized `update_test_case_steps` structured output.
 */
export function normalizeUpdateTestCaseStepsResult(
  workItem: {
    readonly id?: number | undefined;
    readonly rev?: number | undefined;
    readonly url?: string | undefined;
    readonly fields?: Record<string, unknown> | undefined;
  },
  context: {
    readonly projectId: string;
    readonly testCaseId: number;
    readonly mode: TestCaseStepMode;
    readonly previousStepCount?: number | undefined;
    readonly addedStepCount: number;
    readonly steps: readonly TestCaseStepData[];
    readonly stepsXml: string;
  },
): UpdateTestCaseStepsResult {
  const fields = workItem.fields ?? {};
  const title =
    typeof fields['System.Title'] === 'string'
      ? fields['System.Title']
      : undefined;
  const priority =
    typeof fields['Microsoft.VSTS.Common.Priority'] === 'number'
      ? fields['Microsoft.VSTS.Common.Priority']
      : undefined;
  const state =
    typeof fields['System.State'] === 'string'
      ? fields['System.State']
      : undefined;

  const numberedSteps: NumberedTestCaseStep[] = context.steps.map(
    (step, index) => ({
      stepNumber: index + 1,
      action: step.action,
      ...(step.expectedResult ? { expectedResult: step.expectedResult } : {}),
    }),
  );

  return {
    projectId: context.projectId,
    testCaseId: workItem.id ?? context.testCaseId,
    mode: context.mode,
    ...(typeof workItem.rev === 'number' ? { revision: workItem.rev } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(state !== undefined ? { state } : {}),
    ...(context.previousStepCount !== undefined
      ? { previousStepCount: context.previousStepCount }
      : {}),
    addedStepCount: context.addedStepCount,
    stepCount: numberedSteps.length,
    steps: numberedSteps,
    stepsXml: context.stepsXml,
    ...(workItem.url ? { url: workItem.url } : {}),
  };
}
