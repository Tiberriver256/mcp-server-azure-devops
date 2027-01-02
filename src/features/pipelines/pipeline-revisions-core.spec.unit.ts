import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { BuildDefinitionRevision } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import { ListPipelineRevisionsOutputSchema } from './list-pipeline-revisions/schema.ts';
import {
  DEFAULT_PIPELINE_REVISIONS_TOP,
  MAX_PIPELINE_REVISIONS_TOP,
  normalizePipelineRevisions,
  validatePipelineRevisionsInput,
} from './pipeline-revisions-core.ts';

void describe('pipeline-revisions-core unit tests', () => {
  void describe('validatePipelineRevisionsInput', () => {
    void it('applies defaults and accepts valid inputs', () => {
      assert.deepStrictEqual(
        validatePipelineRevisionsInput({ pipelineId: 5 }),
        {
          pipelineId: 5,
          top: DEFAULT_PIPELINE_REVISIONS_TOP,
          order: 'desc',
        },
      );
      assert.deepStrictEqual(
        validatePipelineRevisionsInput({
          pipelineId: 5,
          top: 10,
          order: 'asc',
        }),
        { pipelineId: 5, top: 10, order: 'asc' },
      );
    });

    void it('rejects invalid pipelineId or out-of-range top', () => {
      for (const badId of [0, -3, 1.2]) {
        assert.throws(
          () => validatePipelineRevisionsInput({ pipelineId: badId }),
          AzureDevOpsValidationError,
        );
      }
      for (const badTop of [0, -1, MAX_PIPELINE_REVISIONS_TOP + 1, 2.5]) {
        assert.throws(
          () => validatePipelineRevisionsInput({ pipelineId: 1, top: badTop }),
          AzureDevOpsValidationError,
        );
      }
    });
  });

  void describe('normalizePipelineRevisions', () => {
    void it('sorts desc/asc, slices to top, skips invalid revisions, and normalizes fields', () => {
      const raw = [
        {
          revision: 1,
          name: 'CI',
          changedDate: new Date('2026-01-01T00:00:00Z'),
          changedBy: {
            id: 'u1',
            displayName: 'Alice',
            uniqueName: 'alice@corp.com',
          },
          changeType: 1,
          comment: 'Created',
          definitionUrl:
            'https://dev.azure.com/org/proj/_apis/build/Definitions/5?revision=1',
        },
        {
          revision: 3,
          name: 'CI-Renamed',
          changedDate: '2026-01-03T00:00:00Z' as unknown as Date,
          changedBy: {},
          changeType: 'Update' as unknown as number,
        },
        {
          revision: 2,
          changedDate: new Date('invalid'),
          changeType: '   ' as unknown as number,
        },
        {
          revision: 0,
          changedDate: '   ' as unknown as Date,
        },
        {
          revision: -1,
          name: 'invalid negative',
        },
        {
          name: 'missing revision',
        },
      ];

      const desc = normalizePipelineRevisions(raw, {
        projectId: 'MyProj',
        pipelineId: 5,
        top: 2,
        order: 'desc',
      });
      assert.strictEqual(desc.totalCount, 4);
      assert.strictEqual(desc.count, 2);
      assert.strictEqual(desc.order, 'desc');
      assert.deepStrictEqual(
        desc.revisions.map((r) => r.revision),
        [3, 2],
      );
      assert.strictEqual(desc.revisions[0]?.changeType, 'update');
      assert.strictEqual(desc.revisions[1]?.changeType, undefined);

      const asc = normalizePipelineRevisions(raw, {
        projectId: 'MyProj',
        pipelineId: 5,
        top: 10,
        order: 'asc',
      });
      assert.deepStrictEqual(
        asc.revisions.map((r) => r.revision),
        [0, 1, 2, 3],
      );
      assert.strictEqual(asc.revisions[1]?.changeType, 'add');
      assert.deepStrictEqual(asc.revisions[1]?.changedBy, {
        id: 'u1',
        displayName: 'Alice',
        uniqueName: 'alice@corp.com',
      });
    });

    void it('handles null/undefined revisions list', () => {
      const res = normalizePipelineRevisions(null, {
        projectId: 'P',
        pipelineId: 1,
      });
      assert.deepStrictEqual(res, {
        projectId: 'P',
        pipelineId: 1,
        order: 'desc',
        totalCount: 0,
        count: 0,
        revisions: [],
      });
    });

    void it('omits null nullable fields and null changedDate without crashing and satisfies AJV outputSchema', () => {
      const rawWithNulls = [
        {
          revision: 4,
          name: null,
          comment: null,
          changedDate: null,
          changedBy: null,
          changeType: null,
          definitionUrl: null,
        } as unknown as BuildDefinitionRevision,
      ];
      const res = normalizePipelineRevisions(rawWithNulls, {
        projectId: 'MyProj',
        pipelineId: 7,
      });
      assert.deepStrictEqual(res.revisions, [{ revision: 4 }]);
      const validate = new AjvJsonSchemaValidator().getValidator(
        toOutputJsonSchema(ListPipelineRevisionsOutputSchema),
      );
      assert.strictEqual(validate(res).valid, true);
    });
  });
});
