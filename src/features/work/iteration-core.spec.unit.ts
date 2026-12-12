import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  MAX_ITERATION_NAME_LENGTH,
  buildCreateIterationRequest,
  normalizeCreatedIteration,
  normalizeParentPath,
  normalizeTeamIteration,
  resolveCurrentIteration,
  validateIterationName,
} from './iteration-core.ts';

void describe('validateIterationName', () => {
  void it('trims valid names, including periods, spaces, and unicode', () => {
    assert.strictEqual(validateIterationName('  Sprint 1.5 '), 'Sprint 1.5');
    assert.strictEqual(validateIterationName('Sprint Ünï 🚀'), 'Sprint Ünï 🚀');
    assert.strictEqual(
      validateIterationName('a'.repeat(MAX_ITERATION_NAME_LENGTH)).length,
      255,
    );
  });

  void it('rejects blanks, non-strings, and names over 255 characters', () => {
    for (const bad of ['', '   ', undefined, null, 5]) {
      assert.throws(
        () => validateIterationName(bad),
        /must not be empty/,
        String(bad),
      );
    }
    assert.throws(
      () => validateIterationName('a'.repeat(MAX_ITERATION_NAME_LENGTH + 1)),
      /must not exceed 255 characters/,
    );
  });

  void it('rejects every forbidden character and control character', () => {
    for (const character of [
      '\\',
      '/',
      ':',
      '*',
      '?',
      '"',
      '<',
      '>',
      '|',
      '#',
      '$',
      '&',
      '+',
      '\u0000',
      '\u001f',
      '\u007f',
      '\n',
      '\t',
    ]) {
      assert.throws(
        () => validateIterationName(`Sprint${character}1`),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message.includes('forbidden character'),
        JSON.stringify(character),
      );
    }
  });

  void it('rejects dot names and reserved device names in any case', () => {
    for (const bad of ['.', '..']) {
      assert.throws(() => validateIterationName(bad), /is not allowed/);
    }
    for (const bad of ['con', 'PRN', 'Aux', 'nul', 'COM1', 'com10', 'LPT9']) {
      assert.throws(
        () => validateIterationName(bad),
        /reserved system name/,
        bad,
      );
    }
    assert.strictEqual(validateIterationName('COM11'), 'COM11');
    assert.strictEqual(validateIterationName('LPT10'), 'LPT10');
    assert.strictEqual(validateIterationName('Console'), 'Console');
  });
});

void describe('normalizeParentPath', () => {
  void it('returns undefined for missing or blank paths', () => {
    assert.strictEqual(normalizeParentPath(undefined), undefined);
    assert.strictEqual(normalizeParentPath('   '), undefined);
    assert.strictEqual(normalizeParentPath('///'), undefined);
  });

  void it('joins relative segments with forward slashes and drops empty segments', () => {
    assert.strictEqual(normalizeParentPath('Release 1'), 'Release 1');
    assert.strictEqual(
      normalizeParentPath('Release 1\\Wave 2'),
      'Release 1/Wave 2',
    );
    assert.strictEqual(
      normalizeParentPath(' Release 1 // Wave 2 / '),
      'Release 1/Wave 2',
    );
  });

  void it('reads a leading separator as the absolute path returned by list_iterations', () => {
    assert.strictEqual(
      normalizeParentPath('\\MyProject\\Iteration\\Release 1\\Wave 2'),
      'Release 1/Wave 2',
    );
    assert.strictEqual(
      normalizeParentPath('/MyProject/Iteration/Release 1'),
      'Release 1',
    );
    assert.strictEqual(
      normalizeParentPath('\\MyProject\\Iteration'),
      undefined,
    );
    assert.strictEqual(normalizeParentPath('\\MyProject'), undefined);
  });

  void it('validates every segment', () => {
    assert.throws(
      () => normalizeParentPath('Release 1\\Wave*2'),
      /forbidden character/,
    );
    assert.throws(() => normalizeParentPath('Release 1\\..'), /is not allowed/);
  });
});

void describe('buildCreateIterationRequest', () => {
  void it('builds a name-only node with no attributes', () => {
    assert.deepStrictEqual(
      buildCreateIterationRequest({ name: ' Sprint 7 ' }),
      {
        postedNode: { name: 'Sprint 7' },
        parentPath: undefined,
      },
    );
  });

  void it('adds both dates and normalizes the parent path', () => {
    const request = buildCreateIterationRequest({
      name: 'Sprint 7',
      parentPath: 'Release 1\\Wave 2',
      startDate: '2026-12-14',
      finishDate: '2026-12-25',
    });
    assert.strictEqual(request.parentPath, 'Release 1/Wave 2');
    assert.strictEqual(
      request.postedNode.attributes?.startDate?.toISOString(),
      '2026-12-14T00:00:00.000Z',
    );
    assert.strictEqual(
      request.postedNode.attributes?.finishDate?.toISOString(),
      '2026-12-25T00:00:00.000Z',
    );
  });

  void it('accepts equal start and finish dates', () => {
    const request = buildCreateIterationRequest({
      name: 'One day',
      startDate: '2026-12-14',
      finishDate: '2026-12-14',
    });
    assert.strictEqual(
      request.postedNode.attributes?.startDate?.getTime(),
      request.postedNode.attributes?.finishDate?.getTime(),
    );
  });

  void it('accepts a single date and leaves the other attribute unset', () => {
    const startOnly = buildCreateIterationRequest({
      name: 'S',
      startDate: '2026-12-14',
    });
    assert.deepStrictEqual(Object.keys(startOnly.postedNode.attributes ?? {}), [
      'startDate',
    ]);
    const finishOnly = buildCreateIterationRequest({
      name: 'S',
      finishDate: '2026-12-25',
    });
    assert.deepStrictEqual(
      Object.keys(finishOnly.postedNode.attributes ?? {}),
      ['finishDate'],
    );
  });

  void it('rejects invalid names, reversed dates, and unparsable dates', () => {
    assert.throws(
      () => buildCreateIterationRequest({ name: 'a/b' }),
      /forbidden character/,
    );
    assert.throws(
      () =>
        buildCreateIterationRequest({
          name: 'S',
          startDate: '2026-12-25',
          finishDate: '2026-12-14',
        }),
      /startDate .* must be on or before finishDate/,
    );
    assert.throws(
      () => buildCreateIterationRequest({ name: 'S', startDate: 'soon' }),
      /Invalid startDate/,
    );
    assert.throws(
      () => buildCreateIterationRequest({ name: 'S', finishDate: 'later' }),
      /Invalid finishDate/,
    );
  });
});

void describe('normalizeCreatedIteration', () => {
  const request = buildCreateIterationRequest({
    name: 'Sprint 7',
    parentPath: 'Release 1',
  });

  void it('maps node fields and ISO dates', () => {
    assert.deepStrictEqual(
      normalizeCreatedIteration(
        {
          id: 42,
          identifier: ' 3d2a0e5b-0000-4000-8000-000000000042 ',
          name: 'Sprint 7',
          path: '\\Proj\\Iteration\\Release 1\\Sprint 7',
          url: 'https://dev.azure.com/org/Proj/_apis/wit/classificationNodes/Iterations/Release%201/Sprint%207',
          attributes: {
            startDate: new Date('2026-12-14T00:00:00Z'),
            finishDate: '2026-12-25T00:00:00Z',
          },
        },
        request,
      ),
      {
        id: 42,
        identifier: '3d2a0e5b-0000-4000-8000-000000000042',
        name: 'Sprint 7',
        path: '\\Proj\\Iteration\\Release 1\\Sprint 7',
        parentPath: 'Release 1',
        startDate: '2026-12-14T00:00:00.000Z',
        finishDate: '2026-12-25T00:00:00.000Z',
        url: 'https://dev.azure.com/org/Proj/_apis/wit/classificationNodes/Iterations/Release%201/Sprint%207',
      },
    );
  });

  void it('falls back to the requested name when the service omits fields', () => {
    assert.deepStrictEqual(normalizeCreatedIteration({}, request), {
      id: undefined,
      identifier: undefined,
      name: 'Sprint 7',
      path: undefined,
      parentPath: 'Release 1',
      startDate: undefined,
      finishDate: undefined,
      url: undefined,
    });
  });
});

void describe('normalizeTeamIteration and resolveCurrentIteration', () => {
  void it('maps SDK time frames and returns undefined without an id', () => {
    assert.strictEqual(normalizeTeamIteration({ name: 'No id' }), undefined);
    assert.strictEqual(normalizeTeamIteration(undefined), undefined);
    assert.strictEqual(normalizeTeamIteration(null), undefined);
    assert.deepStrictEqual(
      normalizeTeamIteration({
        id: 'it-1',
        name: 'Sprint 1',
        path: 'Proj\\Sprint 1',
        attributes: {
          startDate: new Date('2026-12-14T00:00:00Z'),
          finishDate: new Date('2026-12-25T00:00:00Z'),
          timeFrame: 1,
        },
      }),
      {
        id: 'it-1',
        name: 'Sprint 1',
        path: 'Proj\\Sprint 1',
        startDate: '2026-12-14T00:00:00.000Z',
        finishDate: '2026-12-25T00:00:00.000Z',
        timeFrame: 'current',
      },
    );
    assert.strictEqual(
      normalizeTeamIteration({ id: 'a', attributes: { timeFrame: 0 } })
        ?.timeFrame,
      'past',
    );
    assert.strictEqual(
      normalizeTeamIteration({ id: 'a', attributes: { timeFrame: 2 } })
        ?.timeFrame,
      'future',
    );
    assert.strictEqual(
      normalizeTeamIteration({
        id: 'a',
        attributes: { timeFrame: 'Future' as unknown as number },
      })?.timeFrame,
      'future',
    );
    assert.strictEqual(
      normalizeTeamIteration({ id: 'a' })?.timeFrame,
      undefined,
    );
  });

  void it('picks the latest-starting current iteration, then the lowest id', () => {
    const early = {
      id: 'it-b',
      attributes: { startDate: new Date('2026-12-01T00:00:00Z') },
    };
    const late = {
      id: 'it-z',
      attributes: { startDate: new Date('2026-12-10T00:00:00Z') },
    };
    const lateTie = {
      id: 'it-a',
      attributes: { startDate: new Date('2026-12-10T00:00:00Z') },
    };
    const undated = { id: 'it-0' };
    assert.strictEqual(
      resolveCurrentIteration([
        early,
        late,
        lateTie,
        undated,
        { name: 'no id' },
      ])?.id,
      'it-a',
    );
    assert.strictEqual(resolveCurrentIteration([undated, early])?.id, 'it-b');
  });

  void it('returns undefined when there is no usable current iteration', () => {
    assert.strictEqual(resolveCurrentIteration([]), undefined);
    assert.strictEqual(resolveCurrentIteration(undefined), undefined);
    assert.strictEqual(resolveCurrentIteration(null), undefined);
    assert.strictEqual(resolveCurrentIteration([{ name: 'no id' }]), undefined);
  });
});
