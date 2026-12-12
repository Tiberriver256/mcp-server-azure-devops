import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import { ListPipelineRevisionsOutputSchema } from './list-pipeline-revisions/schema.ts';
import { normalizePipelineRevisions } from './pipeline-revisions-core.ts';

void describe('pipeline-revisions-core differential & AJV outputSchema tests', () => {
  void it('validates normalizePipelineRevisions output against AJV compiled ListPipelineRevisionsOutputSchema', () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(ListPipelineRevisionsOutputSchema),
    );

    const sample = normalizePipelineRevisions(
      [
        {
          revision: 1,
          name: 'Build-CI',
          changedDate: new Date('2026-04-01T10:00:00Z'),
          changedBy: { id: 'u1', displayName: 'Alice' },
          changeType: 1,
          comment: 'Initial',
        },
        {
          revision: 2,
          name: 'Build-CI-v2',
          changedDate: new Date('2026-04-02T10:00:00Z'),
          changedBy: { id: 'u2', displayName: 'Bob' },
          changeType: 2,
          comment: 'Renamed',
        },
      ],
      {
        projectId: 'Proj',
        pipelineId: 12,
        top: 10,
        order: 'desc',
      },
    );

    const validation = validator(sample);
    assert.strictEqual(
      validation.valid,
      true,
      validation.valid ? undefined : validation.errorMessage,
    );
  });
});
