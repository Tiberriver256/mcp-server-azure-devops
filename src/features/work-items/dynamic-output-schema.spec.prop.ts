import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  applyDynamicWorkItemOutputSchemas,
  buildProjectWorkItemFieldCatalog,
} from './dynamic-output-schema.ts';
import type { DynamicWorkItemTypeInput } from './dynamic-output-schema.ts';
import { isInternalHiddenField } from './form-layout.ts';
import { workItemsFeature } from './index.ts';

const safeFieldNameArb = fc
  .tuple(
    fc.constantFrom('Custom', 'Contoso', 'Microsoft.VSTS.Common'),
    fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{1,18}$/),
  )
  .map(([ns, name]) => `${ns}.${name}`);

const internalFieldNameArb = fc.constantFrom(
  'WEF_123456_Kanban.Column',
  'System.Watermark',
  'System.PersonId',
  'System.IsDeleted',
);

void describe('dynamic-output-schema property tests', () => {
  void it('never emits internal hidden fields, enforces maxFields bound, and is deterministic across input permutations', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            name: fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{1,15}$/),
            isDisabled: fc.boolean(),
            visibleFields: fc.array(
              fc.oneof(safeFieldNameArb, internalFieldNameArb),
              { maxLength: 10 },
            ),
            hiddenFields: fc.array(safeFieldNameArb, { maxLength: 5 }),
          }),
          { maxLength: 8 },
        ),
        fc.integer({ min: 1, max: 30 }),
        (typeSpecs, maxFields) => {
          const workItemTypes: DynamicWorkItemTypeInput[] = typeSpecs.map(
            (spec) => ({
              name: spec.name,
              isDisabled: spec.isDisabled,
              xmlForm: [
                '<FORM><WebLayout><Page Label="Details"><Section>',
                ...spec.visibleFields.map(
                  (f) => `<Control FieldName="${f}" Type="FieldControl" />`,
                ),
                ...spec.hiddenFields.map(
                  (f) =>
                    `<Control FieldName="${f}" Type="FieldControl" Visible="false" />`,
                ),
                '</Section></Page></WebLayout></FORM>',
              ].join(''),
            }),
          );

          const catalogA = buildProjectWorkItemFieldCatalog({
            projectId: 'PropProject',
            workItemTypes,
            maxFields,
          });
          const catalogB = buildProjectWorkItemFieldCatalog({
            projectId: 'PropProject',
            workItemTypes: [...workItemTypes].reverse(),
            maxFields,
          });

          // Bounded size
          assert.ok(catalogA.fields.length <= maxFields);
          assert.strictEqual(
            catalogA.truncated,
            catalogA.totalVisibleFieldCount > maxFields,
          );

          // Never includes internal hidden fields
          for (const field of catalogA.fields) {
            assert.strictEqual(
              isInternalHiddenField(field.referenceName),
              false,
            );
          }

          // Deterministic field ordering regardless of workItemTypes input order
          assert.deepStrictEqual(
            catalogA.fields.map((f) => f.referenceName),
            catalogB.fields.map((f) => f.referenceName),
          );
          assert.deepStrictEqual(
            catalogA.workItemTypeNames,
            catalogB.workItemTypeNames,
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('never mutates input tool definitions during applyDynamicWorkItemOutputSchemas', async () => {
    const staticTools = workItemsFeature.tools.map((tool) => {
      const def = tool.toDefinition();
      return {
        name: def.name,
        description: def.description,
        inputSchema: def.inputSchema,
        outputSchema: def.outputSchema,
      };
    });
    const baseline = JSON.stringify(staticTools);

    await fc.assert(
      fc.property(
        fc.array(safeFieldNameArb, { minLength: 1, maxLength: 12 }),
        (fields) => {
          const catalog = buildProjectWorkItemFieldCatalog({
            projectId: 'NoMutate',
            workItemTypes: [
              {
                name: 'User Story',
                xmlForm: `<FORM><WebLayout>${fields
                  .map((f) => `<Control FieldName="${f}" />`)
                  .join('')}</WebLayout></FORM>`,
              },
            ],
          });
          applyDynamicWorkItemOutputSchemas(staticTools, catalog);
          assert.strictEqual(JSON.stringify(staticTools), baseline);
        },
      ),
      { numRuns: 50 },
    );
  });
});
