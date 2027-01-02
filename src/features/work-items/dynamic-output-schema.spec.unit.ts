import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import {
  DEFAULT_MAX_DYNAMIC_FIELDS,
  DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES,
  applyDynamicWorkItemOutputSchemas,
  buildProjectWorkItemFieldCatalog,
  mapAzureDevOpsFieldType,
} from './dynamic-output-schema.ts';
import type {
  DynamicWorkItemTypeInput,
  McpListedToolLike,
  WorkItemFieldDefinitionInput,
} from './dynamic-output-schema.ts';
import { CORE_WORK_ITEM_FIELDS } from './form-layout.ts';
import { workItemsFeature } from './index.ts';

const AGILE_STORY_XML = `<FORM>
  <WebLayout>
    <SystemControls>
      <Control FieldName="System.Title" Type="FieldControl" />
      <Control FieldName="System.State" Type="FieldControl" />
      <Control FieldName="System.AssignedTo" Type="FieldControl" />
    </SystemControls>
    <Page Label="Details">
      <Section>
        <Group Label="Planning">
          <Control FieldName="Microsoft.VSTS.Scheduling.StoryPoints" Type="FieldControl" />
          <Control FieldName="Microsoft.VSTS.Common.Priority" Type="FieldControl" />
          <Control FieldName="Custom.ReleaseReady" Type="FieldControl" />
          <Control FieldName="Custom.ExternalRef" Type="FieldControl" />
          <Control FieldName="WEF_ABC_Kanban.Column" Type="FieldControl" />
          <Control FieldName="System.Watermark" Type="FieldControl" />
          <Control FieldName="__proto__" Type="FieldControl" />
        </Group>
        <Group Label="Hidden" Visible="false">
          <Control FieldName="Microsoft.VSTS.Common.StackRank" Type="FieldControl" />
        </Group>
        <Control FieldName="System.BoardColumn" Type="FieldControl" Visible="false" />
      </Section>
    </Page>
  </WebLayout>
</FORM>`;

const AGILE_BUG_XML = `<FORM>
  <WebLayout>
    <SystemControls>
      <Control FieldName="System.Title" Type="FieldControl" />
      <Control FieldName="System.State" Type="FieldControl" />
    </SystemControls>
    <Page Label="Details">
      <Section>
        <Group Label="Bug Details">
          <Control FieldName="Microsoft.VSTS.Common.Priority" Type="FieldControl" />
          <Control FieldName="Microsoft.VSTS.Common.Severity" Type="FieldControl" />
        </Group>
      </Section>
    </Page>
  </WebLayout>
</FORM>`;

void describe('dynamic-output-schema unit tests', () => {
  void it('maps all Azure DevOps FieldType numeric and string variants safely', () => {
    for (const numType of [1, 7, 12, 13]) {
      assert.deepStrictEqual(mapAzureDevOpsFieldType(numType), [
        'number',
        'null',
      ]);
    }
    assert.deepStrictEqual(mapAzureDevOpsFieldType(9), ['boolean', 'null']);
    assert.deepStrictEqual(mapAzureDevOpsFieldType(10), [
      'object',
      'string',
      'null',
    ]);
    for (const strType of [0, 2, 3, 4, 5, 6, 8, 11]) {
      assert.deepStrictEqual(mapAzureDevOpsFieldType(strType), [
        'string',
        'null',
      ]);
    }
    assert.strictEqual(mapAzureDevOpsFieldType(99), undefined);

    for (const strName of [
      'Integer',
      'double',
      'picklistInteger',
      'PicklistDouble',
    ]) {
      assert.deepStrictEqual(mapAzureDevOpsFieldType(strName), [
        'number',
        'null',
      ]);
    }
    assert.deepStrictEqual(mapAzureDevOpsFieldType('  Boolean  '), [
      'boolean',
      'null',
    ]);
    assert.deepStrictEqual(mapAzureDevOpsFieldType('identity'), [
      'object',
      'string',
      'null',
    ]);
    for (const strName of [
      'string',
      'dateTime',
      'plainText',
      'html',
      'treePath',
      'history',
      'guid',
      'picklistString',
    ]) {
      assert.deepStrictEqual(mapAzureDevOpsFieldType(strName), [
        'string',
        'null',
      ]);
    }
    assert.strictEqual(mapAzureDevOpsFieldType('unknownType'), undefined);
    assert.strictEqual(mapAzureDevOpsFieldType(undefined), undefined);
  });

  void it('returns an empty catalog when no active work item types exist', () => {
    const empty = buildProjectWorkItemFieldCatalog({
      projectId: 'Demo',
      workItemTypes: [],
    });
    assert.deepStrictEqual(empty, {
      projectId: 'Demo',
      workItemTypeNames: [],
      fields: [],
      totalVisibleFieldCount: 0,
      truncated: false,
      formLayouts: [],
    });

    const allDisabled = buildProjectWorkItemFieldCatalog({
      projectId: 'Demo',
      workItemTypes: [
        { name: 'Disabled Type', isDisabled: true, xmlForm: AGILE_STORY_XML },
      ],
    });
    assert.strictEqual(allDisabled.fields.length, 0);
    assert.strictEqual(allDisabled.formLayouts.length, 0);
  });

  void it('excludes disabled types, hidden controls, WEF_*, System.Watermark, and prototype keys while ordering core -> frequency -> alphabetical', () => {
    const workItemTypes: DynamicWorkItemTypeInput[] = [
      {
        name: 'User Story',
        xmlForm: AGILE_STORY_XML,
        fieldInstances: [
          {
            referenceName: 'System.State',
            name: 'State',
            allowedValues: [
              'New',
              'Active',
              'active',
              'Resolved',
              'Closed',
              '  ',
              'New',
            ],
            helpText: 'Current\tworkflow\nstate',
          },
          {
            referenceName: 'Microsoft.VSTS.Common.Priority',
            name: 'Priority',
            allowedValues: ['1', '2', '3', '4'],
          },
          {
            referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
            name: 'Story Points',
          },
          {
            referenceName: 'Custom.ReleaseReady',
            name: 'Release Ready',
          },
          {
            referenceName: 'Custom.UnreferencedBackend',
            name: 'Backend Only',
          },
        ],
      },
      {
        // Duplicate type name (different case) should not duplicate formLayouts or workItemTypeNames
        name: 'user story',
        xmlForm: AGILE_STORY_XML,
      },
      {
        name: 'Bug',
        xmlForm: AGILE_BUG_XML,
        fieldInstances: [
          {
            referenceName: 'Microsoft.VSTS.Common.Priority',
            name: 'Priority',
          },
          {
            referenceName: 'Microsoft.VSTS.Common.Severity',
            name: 'Severity',
            allowedValues: Array.from(
              { length: 20 },
              (_, i) => `Sev ${String(i + 1).padStart(2, '0')}`,
            ),
          },
        ],
      },
      {
        name: 'Archived Issue',
        isDisabled: true,
        xmlForm: `<FORM><WebLayout><Control FieldName="Custom.DisabledOnly" /></WebLayout></FORM>`,
      },
      {
        // Nameless active type still contributes visible fields safely
        xmlForm: `<FORM><WebLayout><Control FieldName="Custom.NamelessTypeField" /></WebLayout></FORM>`,
      },
    ];

    const fieldDefinitions: WorkItemFieldDefinitionInput[] = [
      { referenceName: '  ' }, // blank referenceName ignored
      {
        referenceName: 'Microsoft.VSTS.Common.Priority',
        name: 'Priority',
        type: 1,
        description: 'Relative business priority',
      },
      {
        referenceName: 'Microsoft.VSTS.Common.Priority',
        name: 'Duplicate Priority',
        type: 0,
      },
      {
        referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
        name: 'Story Points',
        type: 'double',
      },
      {
        referenceName: 'Custom.ReleaseReady',
        name: 'Release Ready',
        type: 'boolean',
      },
      {
        referenceName: 'Custom.ExternalRef',
        name: 'External Reference',
      },
    ];

    const catalog = buildProjectWorkItemFieldCatalog({
      projectId: '  Contoso  ',
      workItemTypes,
      fieldDefinitions,
    });

    assert.strictEqual(catalog.projectId, 'Contoso');
    assert.deepStrictEqual(catalog.workItemTypeNames, ['Bug', 'User Story']);
    assert.strictEqual(catalog.formLayouts.length, 2);
    assert.strictEqual(catalog.truncated, false);

    const refNames = catalog.fields.map((f) => f.referenceName);
    // Core fields come first in canonical order
    assert.deepStrictEqual(
      refNames.slice(0, CORE_WORK_ITEM_FIELDS.length),
      CORE_WORK_ITEM_FIELDS,
    );

    // Non-core fields sorted by frequency desc (Priority on 2 types), then alphabetical
    const nonCore = refNames.slice(CORE_WORK_ITEM_FIELDS.length);
    assert.strictEqual(nonCore[0], 'Microsoft.VSTS.Common.Priority');
    assert.deepStrictEqual(nonCore.slice(1), [
      'Custom.ExternalRef',
      'Custom.ReleaseReady',
      'Microsoft.VSTS.Common.Severity',
      'Microsoft.VSTS.Scheduling.StoryPoints',
      'Custom.NamelessTypeField',
    ]);

    // Hidden and internal fields must be excluded
    for (const forbidden of [
      'WEF_ABC_Kanban.Column',
      'System.Watermark',
      'System.BoardColumn',
      'Microsoft.VSTS.Common.StackRank',
      'Custom.UnreferencedBackend',
      'Custom.DisabledOnly',
      '__proto__',
    ]) {
      assert.strictEqual(refNames.includes(forbidden), false);
    }

    const byRef = new Map(catalog.fields.map((f) => [f.referenceName, f]));
    assert.deepStrictEqual(byRef.get('System.AssignedTo')?.type, [
      'object',
      'string',
      'null',
    ]);
    assert.deepStrictEqual(byRef.get('Microsoft.VSTS.Common.Priority')?.type, [
      'number',
      'null',
    ]);
    assert.match(
      byRef.get('Microsoft.VSTS.Common.Priority')?.description ?? '',
      /Shown on: Bug, User Story\./,
    );
    assert.match(
      byRef.get('Microsoft.VSTS.Common.Priority')?.description ?? '',
      /Relative business priority/,
    );
    assert.deepStrictEqual(byRef.get('Custom.ReleaseReady')?.type, [
      'boolean',
      'null',
    ]);
    // Unknown/absent type omits `type`
    assert.strictEqual(byRef.get('Custom.ExternalRef')?.type, undefined);
    // Examples bounded to 12
    assert.strictEqual(
      byRef.get('Microsoft.VSTS.Common.Severity')?.examples?.length,
      12,
    );
    // Core field not explicitly on form gets fallback description
    assert.strictEqual(
      byRef.get('System.Id')?.description,
      'Core work item field.',
    );
    assert.strictEqual(
      byRef.get('System.State')?.description,
      'Shown on: Bug, User Story. Current workflow state',
    );
  });

  void it('caps catalog at maxFields, summarizes >6 work item types, and truncates long descriptions/titles', () => {
    const manyTypes: DynamicWorkItemTypeInput[] = Array.from(
      { length: 8 },
      (_, idx) => ({
        name: `Type ${idx + 1}`,
        xmlForm: `<FORM><WebLayout><Control FieldName="Custom.SharedField" /></WebLayout></FORM>`,
        fieldInstances: [
          {
            referenceName: 'Custom.SharedField',
            name: 'A'.repeat(100),
            helpText: 'B'.repeat(300),
          },
        ],
      }),
    );

    const catalog = buildProjectWorkItemFieldCatalog({
      projectId: '',
      workItemTypes: manyTypes,
      maxFields: 5,
    });
    assert.strictEqual(catalog.fields.length, 5);
    assert.strictEqual(catalog.truncated, true);
    assert.strictEqual(
      catalog.totalVisibleFieldCount,
      CORE_WORK_ITEM_FIELDS.length + 1,
    );

    const uncapped = buildProjectWorkItemFieldCatalog({
      projectId: '',
      workItemTypes: manyTypes,
      maxFields: -1, // invalid maxFields falls back to DEFAULT_MAX_DYNAMIC_FIELDS
    });
    assert.strictEqual(
      uncapped.fields.length <= DEFAULT_MAX_DYNAMIC_FIELDS,
      true,
    );
    const shared = uncapped.fields.find(
      (f) => f.referenceName === 'Custom.SharedField',
    );
    assert.ok(shared);
    assert.ok(shared.title.endsWith('...'));
    assert.strictEqual(shared.title.length <= 80, true);
    assert.match(shared.description, /\(\+2 more\)\./);
    assert.ok(shared.description.endsWith('...'));
    assert.strictEqual(shared.description.length <= 240, true);
  });

  void it('non-mutatingly enriches all 6 target work-item tools and preserves identity on untouched tools', () => {
    const catalog = buildProjectWorkItemFieldCatalog({
      projectId: 'Alpha',
      workItemTypes: [
        {
          name: 'Task',
          xmlForm: `<FORM><WebLayout><Control FieldName="Microsoft.VSTS.Scheduling.RemainingWork" /></WebLayout></FORM>`,
        },
      ],
      fieldDefinitions: [
        {
          referenceName: 'Microsoft.VSTS.Scheduling.RemainingWork',
          name: 'Remaining Work',
          type: 7,
        },
      ],
    });

    const staticTools: McpListedToolLike[] = workItemsFeature.tools.map(
      (tool) => {
        const def = tool.toDefinition();
        return {
          name: def.name,
          description: def.description,
          inputSchema: def.inputSchema,
          outputSchema: def.outputSchema,
        };
      },
    );
    // Add edge-case tool shapes for branch coverage: target without outputSchema, target with malformed path
    const malformedTools: McpListedToolLike[] = [
      ...staticTools,
      { name: 'get_work_item' },
      { name: 'get_work_item', outputSchema: { type: 'object' } },
      {
        name: 'get_work_item',
        outputSchema: { type: 'object', properties: 'not-an-object' },
      },
      {
        name: 'list_work_items',
        outputSchema: {
          type: 'object',
          properties: { items: { type: 'array' } },
        },
      },
    ];

    const beforeSnapshot = JSON.stringify(staticTools);
    const enriched = applyDynamicWorkItemOutputSchemas(malformedTools, catalog);
    // Static tools must never be mutated
    assert.strictEqual(JSON.stringify(staticTools), beforeSnapshot);

    // Every non-target tool keeps exact object identity
    for (let i = 0; i < staticTools.length; i += 1) {
      const orig = staticTools[i];
      const next = enriched[i];
      assert.ok(orig && next);
      if (!DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES.has(orig.name)) {
        assert.strictEqual(next, orig);
      } else {
        assert.notStrictEqual(next, orig);
        assert.notStrictEqual(next.outputSchema, orig.outputSchema);
      }
    }

    // Malformed targets keep exact object identity
    for (let i = staticTools.length; i < malformedTools.length; i += 1) {
      assert.strictEqual(enriched[i], malformedTools[i]);
    }

    // Verify fields.properties and additionalProperties: true on all 6 target tools
    const byName = new Map(
      enriched.slice(0, staticTools.length).map((t) => [t.name, t]),
    );
    const getWorkItemEnriched = byName.get('get_work_item');
    assert.ok(getWorkItemEnriched?.outputSchema);
    const getFields = (
      getWorkItemEnriched.outputSchema as {
        properties: { fields: Record<string, unknown> };
      }
    ).properties.fields;
    assert.deepStrictEqual(getFields['type'], ['object', 'null']);
    assert.strictEqual(getFields['additionalProperties'], true);
    assert.match(String(getFields['description']), /1 active work item type/);
    assert.ok(
      Object.hasOwn(
        getFields['properties'] as Record<string, unknown>,
        'Microsoft.VSTS.Scheduling.RemainingWork',
      ),
    );

    const batchUpdateEnriched = byName.get('update_work_items_batch');
    assert.ok(batchUpdateEnriched?.outputSchema);
    const batchUpdateFields = (
      batchUpdateEnriched.outputSchema as {
        properties: {
          results: {
            items: {
              properties: {
                workItem: {
                  properties: { fields: Record<string, unknown> };
                };
              };
            };
          };
        };
      }
    ).properties.results.items.properties.workItem.properties.fields;
    assert.strictEqual(batchUpdateFields['additionalProperties'], true);
    assert.ok(
      Object.hasOwn(
        batchUpdateFields['properties'] as Record<string, unknown>,
        'Microsoft.VSTS.Scheduling.RemainingWork',
      ),
    );

    // Empty catalog returns shallow copy with identical tool references
    const emptyCatalog = buildProjectWorkItemFieldCatalog({
      projectId: '',
      workItemTypes: [],
    });
    const unchanged = applyDynamicWorkItemOutputSchemas(
      staticTools,
      emptyCatalog,
    );
    assert.strictEqual(unchanged.length, staticTools.length);
    for (let i = 0; i < staticTools.length; i += 1) {
      assert.strictEqual(unchanged[i], staticTools[i]);
    }

    // Empty projectId description wording
    const namelessProjectCatalog = buildProjectWorkItemFieldCatalog({
      projectId: '',
      workItemTypes: [
        {
          name: 'Task',
          xmlForm: `<FORM><WebLayout><Control FieldName="System.Title" /></WebLayout></FORM>`,
        },
        {
          name: 'Bug',
          xmlForm: `<FORM><WebLayout><Control FieldName="System.Title" /></WebLayout></FORM>`,
        },
      ],
    });
    const firstStaticTool = staticTools[0];
    assert.ok(firstStaticTool);
    const enrichedNameless = applyDynamicWorkItemOutputSchemas(
      [firstStaticTool],
      namelessProjectCatalog,
    );
    const firstEnriched = enrichedNameless[0];
    assert.ok(firstEnriched);
    const listFields = (
      firstEnriched.outputSchema as {
        properties: {
          items: { items: { properties: { fields: Record<string, unknown> } } };
        };
      }
    ).properties.items.items.properties.fields;
    assert.match(
      String(listFields['description']),
      /the active project \(2 active work item types\)/,
    );
  });

  void it('maps isIdentity: true fields to object/string/null even when type is 0 or string', () => {
    const catalog = buildProjectWorkItemFieldCatalog({
      projectId: 'Contoso',
      workItemTypes: [
        {
          name: 'User Story',
          xmlForm: `<FORM><WebLayout><Control FieldName="System.AssignedTo" /><Control FieldName="Custom.Reviewer" /></WebLayout></FORM>`,
          fieldInstances: [
            { referenceName: 'System.AssignedTo', name: 'Assigned To' },
            { referenceName: 'Custom.Reviewer', name: 'Reviewer' },
          ],
        },
      ],
      fieldDefinitions: [
        {
          referenceName: 'System.AssignedTo',
          name: 'Assigned To',
          type: 0,
          isIdentity: true,
        },
        {
          referenceName: 'Custom.Reviewer',
          name: 'Reviewer',
          type: 'string',
          isIdentity: true,
        },
      ],
    });

    const byRef = new Map(catalog.fields.map((f) => [f.referenceName, f]));
    assert.deepStrictEqual(byRef.get('System.AssignedTo')?.type, [
      'object',
      'string',
      'null',
    ]);
    assert.deepStrictEqual(byRef.get('Custom.Reviewer')?.type, [
      'object',
      'string',
      'null',
    ]);
  });

  void it('emits nullable fields schema on all 6 enriched tools and validates fields: null while enforcing field types on objects', () => {
    const catalog = buildProjectWorkItemFieldCatalog({
      projectId: 'Contoso',
      workItemTypes: [
        {
          name: 'User Story',
          xmlForm: `<FORM><WebLayout><Control FieldName="System.Title" /><Control FieldName="Microsoft.VSTS.Common.Priority" /></WebLayout></FORM>`,
        },
      ],
      fieldDefinitions: [
        { referenceName: 'System.Title', name: 'Title', type: 0 },
        {
          referenceName: 'Microsoft.VSTS.Common.Priority',
          name: 'Priority',
          type: 1,
        },
      ],
    });

    const staticTools: McpListedToolLike[] = workItemsFeature.tools.map(
      (tool) => {
        const def = tool.toDefinition();
        return {
          name: def.name,
          description: def.description,
          inputSchema: def.inputSchema,
          outputSchema: def.outputSchema,
        };
      },
    );
    const enriched = applyDynamicWorkItemOutputSchemas(staticTools, catalog);
    const byName = new Map(enriched.map((t) => [t.name, t]));
    const ajv = new AjvJsonSchemaValidator();

    const cases: Array<{
      name: string;
      nullPayload: Record<string, unknown>;
      validObjectPayload: Record<string, unknown>;
      invalidObjectPayload: Record<string, unknown>;
    }> = [
      {
        name: 'get_work_item',
        nullPayload: {
          id: 1,
          fields: null,
          hiddenFieldCount: 0,
          hiddenFieldNames: [],
        },
        validObjectPayload: {
          id: 1,
          fields: { 'Microsoft.VSTS.Common.Priority': 2 },
          hiddenFieldCount: 0,
          hiddenFieldNames: [],
        },
        invalidObjectPayload: {
          id: 1,
          fields: { 'Microsoft.VSTS.Common.Priority': 'high' },
          hiddenFieldCount: 0,
          hiddenFieldNames: [],
        },
      },
      {
        name: 'create_work_item',
        nullPayload: { id: 2, fields: null },
        validObjectPayload: {
          id: 2,
          fields: { 'Microsoft.VSTS.Common.Priority': 1 },
        },
        invalidObjectPayload: {
          id: 2,
          fields: { 'Microsoft.VSTS.Common.Priority': 'high' },
        },
      },
      {
        name: 'update_work_item',
        nullPayload: { id: 3, fields: null },
        validObjectPayload: {
          id: 3,
          fields: { 'Microsoft.VSTS.Common.Priority': 3 },
        },
        invalidObjectPayload: {
          id: 3,
          fields: { 'Microsoft.VSTS.Common.Priority': 'high' },
        },
      },
      {
        name: 'list_work_items',
        nullPayload: { items: [{ id: 4, fields: null }], count: 1 },
        validObjectPayload: {
          items: [{ id: 4, fields: { 'Microsoft.VSTS.Common.Priority': 2 } }],
          count: 1,
        },
        invalidObjectPayload: {
          items: [
            { id: 4, fields: { 'Microsoft.VSTS.Common.Priority': 'high' } },
          ],
          count: 1,
        },
      },
      {
        name: 'get_work_items_batch',
        nullPayload: {
          items: [{ id: 5, fields: null }],
          count: 1,
          requestedCount: 1,
          missingIds: [],
        },
        validObjectPayload: {
          items: [{ id: 5, fields: { 'Microsoft.VSTS.Common.Priority': 2 } }],
          count: 1,
          requestedCount: 1,
          missingIds: [],
        },
        invalidObjectPayload: {
          items: [
            { id: 5, fields: { 'Microsoft.VSTS.Common.Priority': 'high' } },
          ],
          count: 1,
          requestedCount: 1,
          missingIds: [],
        },
      },
      {
        name: 'update_work_items_batch',
        nullPayload: {
          total: 1,
          succeededCount: 1,
          failedCount: 0,
          skippedCount: 0,
          results: [
            {
              workItemId: 6,
              status: 'succeeded',
              workItem: { id: 6, fields: null },
            },
          ],
        },
        validObjectPayload: {
          total: 1,
          succeededCount: 1,
          failedCount: 0,
          skippedCount: 0,
          results: [
            {
              workItemId: 6,
              status: 'succeeded',
              workItem: {
                id: 6,
                fields: { 'Microsoft.VSTS.Common.Priority': 4 },
              },
            },
          ],
        },
        invalidObjectPayload: {
          total: 1,
          succeededCount: 1,
          failedCount: 0,
          skippedCount: 0,
          results: [
            {
              workItemId: 6,
              status: 'succeeded',
              workItem: {
                id: 6,
                fields: { 'Microsoft.VSTS.Common.Priority': 'high' },
              },
            },
          ],
        },
      },
    ];

    assert.strictEqual(cases.length, DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES.size);
    for (const testCase of cases) {
      const tool = byName.get(testCase.name);
      assert.ok(
        tool?.outputSchema,
        `missing outputSchema for ${testCase.name}`,
      );
      const validate = ajv.getValidator(tool.outputSchema);

      const nullResult = validate(testCase.nullPayload);
      assert.strictEqual(
        nullResult.valid,
        true,
        `${testCase.name} should accept fields: null (${nullResult.valid ? '' : nullResult.errorMessage})`,
      );

      const validObjResult = validate(testCase.validObjectPayload);
      assert.strictEqual(
        validObjResult.valid,
        true,
        `${testCase.name} should accept typed fields (${validObjResult.valid ? '' : validObjResult.errorMessage})`,
      );

      const invalidObjResult = validate(testCase.invalidObjectPayload);
      assert.strictEqual(
        invalidObjResult.valid,
        false,
        `${testCase.name} should reject invalid field type on non-null fields`,
      );
    }
  });
});
