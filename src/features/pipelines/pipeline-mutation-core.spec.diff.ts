import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import { CreatePipelineOutputSchema } from './create-pipeline/schema.ts';
import { RenamePipelineOutputSchema } from './rename-pipeline/schema.ts';
import {
  normalizeCreatePipelineResult,
  normalizeRenamePipelineResult,
} from './pipeline-mutation-core.ts';

void describe('pipeline-mutation-core differential & AJV outputSchema tests', () => {
  void it('validates normalizeCreatePipelineResult against AJV compiled CreatePipelineOutputSchema', () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(CreatePipelineOutputSchema),
    );

    const sample = normalizeCreatePipelineResult(
      {
        id: 42,
        name: 'Build-Web',
        folder: '\\apps\\web',
        revision: 1,
        url: 'https://dev.azure.com/org/proj/_apis/pipelines/42',
        _links: {
          web: {
            href: 'https://dev.azure.com/org/proj/_build?definitionId=42',
          },
        },
      },
      {
        projectId: 'Proj',
        fallbackName: 'Build-Web',
        fallbackFolder: '\\apps\\web',
        yamlPath: '/azure-pipelines.yml',
        repositoryType: 'azureReposGit',
        repositoryId: '11111111-2222-3333-4444-555555555555',
        repositoryName: 'web',
      },
    );

    const validation = validator(sample);
    assert.strictEqual(
      validation.valid,
      true,
      validation.valid ? undefined : validation.errorMessage,
    );
  });

  void it('validates normalizeRenamePipelineResult against AJV compiled RenamePipelineOutputSchema', () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(RenamePipelineOutputSchema),
    );

    const sample = normalizeRenamePipelineResult(
      {
        id: 42,
        name: 'Build-Web-Renamed',
        path: '\\platform\\web',
        revision: 3,
        url: 'https://dev.azure.com/org/proj/_apis/build/Definitions/42',
      },
      {
        projectId: 'Proj',
        pipelineId: 42,
        previousName: 'Build-Web',
        previousFolder: '\\apps\\web',
        fallbackName: 'Build-Web-Renamed',
        fallbackFolder: '\\platform\\web',
        comment: 'Move to platform folder',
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
