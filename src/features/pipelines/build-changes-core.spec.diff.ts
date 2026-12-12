import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import { GetBuildChangesOutputSchema } from './get-build-changes/schema.ts';
import { normalizeBuildChanges } from './build-changes-core.ts';

void describe('build-changes-core differential & AJV outputSchema tests', () => {
  void it('validates normalizeBuildChanges output against AJV compiled GetBuildChangesOutputSchema', () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(GetBuildChangesOutputSchema),
    );

    const sample = normalizeBuildChanges(
      [
        {
          id: 'deadbeef1234',
          type: 'TfsGit',
          message: 'Initial commit',
          messageTruncated: false,
          author: { id: 'u1', displayName: 'Alice' },
          timestamp: new Date('2026-04-01T00:00:00Z'),
          location: 'https://dev.azure.com/org/_apis/git/commits/deadbeef1234',
        },
      ],
      {
        projectId: 'Proj',
        buildId: 42,
        continuationToken: 'tok-2',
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
