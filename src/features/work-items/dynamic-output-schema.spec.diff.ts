import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import {
  DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES,
  applyDynamicWorkItemOutputSchemas,
  buildProjectWorkItemFieldCatalog,
} from './dynamic-output-schema.ts';
import { parseXmlFormLayout, projectWorkItemFields } from './form-layout.ts';
import { workItemsFeature } from './index.ts';

const PROCESS_XML_FORM = `<FORM>
  <WebLayout>
    <SystemControls>
      <Control FieldName="System.Title" Type="FieldControl" />
      <Control FieldName="System.State" Type="FieldControl" />
      <Control FieldName="System.AssignedTo" Type="FieldControl" />
    </SystemControls>
    <Page Label="Details">
      <Section>
        <Group Label="Planning">
          <Control FieldName="Microsoft.VSTS.Common.Priority" Type="FieldControl" />
          <Control FieldName="Microsoft.VSTS.Scheduling.StoryPoints" Type="FieldControl" />
          <Control FieldName="Custom.CustomerVisible" Type="FieldControl" />
        </Group>
        <Control FieldName="System.BoardColumn" Type="FieldControl" Visible="false" />
      </Section>
    </Page>
  </WebLayout>
</FORM>`;

void describe('dynamic-output-schema differential contract tests', () => {
  void it('compiles every synthesized outputSchema under AjvJsonSchemaValidator, passes ListToolsResultSchema, and validates both default projected and includeHiddenFields payloads', () => {
    const catalog = buildProjectWorkItemFieldCatalog({
      projectId: 'Contoso',
      workItemTypes: [
        {
          name: 'User Story',
          xmlForm: PROCESS_XML_FORM,
          fieldInstances: [
            {
              referenceName: 'System.State',
              name: 'State',
              allowedValues: ['New', 'Active', 'Closed'],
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
              referenceName: 'Custom.CustomerVisible',
              name: 'Customer Visible',
            },
          ],
        },
      ],
      fieldDefinitions: [
        { referenceName: 'System.Id', name: 'ID', type: 1 },
        { referenceName: 'System.Title', name: 'Title', type: 0 },
        { referenceName: 'System.State', name: 'State', type: 0 },
        { referenceName: 'System.AssignedTo', name: 'Assigned To', type: 10 },
        {
          referenceName: 'Microsoft.VSTS.Common.Priority',
          name: 'Priority',
          type: 1,
        },
        {
          referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
          name: 'Story Points',
          type: 7,
        },
        {
          referenceName: 'Custom.CustomerVisible',
          name: 'Customer Visible',
          type: 9,
        },
      ],
    });

    const staticTools = workItemsFeature.tools.map((tool) => {
      const def = tool.toDefinition();
      return {
        name: def.name,
        title: def.annotations.title,
        description: def.description,
        inputSchema: def.inputSchema,
        ...(def.outputSchema ? { outputSchema: def.outputSchema } : {}),
        execution: { taskSupport: 'optional' as const },
        annotations: def.annotations,
      };
    });

    const enrichedTools = applyDynamicWorkItemOutputSchemas(
      staticTools,
      catalog,
    );

    // 1. Validate wire tools/list payload against official MCP ListToolsResultSchema
    const parsedList = ListToolsResultSchema.parse({ tools: enrichedTools });
    assert.strictEqual(parsedList.tools.length, staticTools.length);

    // 2. Compile every synthesized outputSchema under AjvJsonSchemaValidator
    const ajv = new AjvJsonSchemaValidator();
    const validators = new Map<
      string,
      ReturnType<AjvJsonSchemaValidator['getValidator']>
    >();
    for (const tool of enrichedTools) {
      assert.ok(tool.outputSchema);
      const validator = ajv.getValidator(tool.outputSchema);
      assert.strictEqual(typeof validator, 'function');
      validators.set(tool.name, validator);
    }

    // 3. Build real projected and includeHiddenFields work item payloads
    const rawFields: Record<string, unknown> = {
      'System.Id': 42,
      'System.TeamProject': 'Contoso',
      'System.WorkItemType': 'User Story',
      'System.Title': 'Ship dynamic schemas',
      'System.State': 'LegacyArchivedState', // must still validate (examples, not closed enum)
      'System.AssignedTo': {
        displayName: 'Ada Lovelace',
        uniqueName: 'ada@contoso.com',
      },
      'Microsoft.VSTS.Common.Priority': 2,
      'Microsoft.VSTS.Scheduling.StoryPoints': 3.5,
      'Custom.CustomerVisible': true,
      'System.BoardColumn': 'Doing',
      'System.Watermark': 987654,
      'WEF_12345_Kanban.Column': 'Active',
    };

    const layout = parseXmlFormLayout(PROCESS_XML_FORM);
    const defaultProjected = projectWorkItemFields(rawFields, layout);
    const hiddenIncluded = projectWorkItemFields(rawFields, layout, {
      includeHiddenFields: true,
    });

    const getWorkItemValidator = validators.get('get_work_item');
    assert.ok(getWorkItemValidator);

    const projectedPayload = {
      id: 42,
      rev: 3,
      fields: defaultProjected.fields,
      hiddenFieldCount: defaultProjected.hiddenFieldCount,
      hiddenFieldNames: defaultProjected.hiddenFieldNames,
    };
    const projectedResult = getWorkItemValidator(projectedPayload);
    assert.strictEqual(
      projectedResult.valid,
      true,
      projectedResult.valid ? '' : projectedResult.errorMessage,
    );

    // includeHiddenFields: true payload (contains WEF_* and System.Watermark) must also validate
    const fullPayload = {
      id: 42,
      rev: 3,
      fields: hiddenIncluded.fields,
      hiddenFieldCount: hiddenIncluded.hiddenFieldCount,
      hiddenFieldNames: hiddenIncluded.hiddenFieldNames,
    };
    const fullResult = getWorkItemValidator(fullPayload);
    assert.strictEqual(
      fullResult.valid,
      true,
      fullResult.valid ? '' : fullResult.errorMessage,
    );

    // String AssignedTo (older Server / REST expand variants) and null values must also validate
    const stringIdentityPayload = {
      id: 43,
      fields: {
        'System.Title': 'String identity test',
        'System.AssignedTo': 'Ada Lovelace <ada@contoso.com>',
        'Microsoft.VSTS.Common.Priority': null,
      },
      hiddenFieldCount: 0,
      hiddenFieldNames: [],
    };
    assert.strictEqual(getWorkItemValidator(stringIdentityPayload).valid, true);

    // Validate all remaining enriched tools
    for (const toolName of DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES) {
      assert.ok(validators.has(toolName));
    }

    const listValidator = validators.get('list_work_items');
    assert.ok(listValidator);
    assert.strictEqual(
      listValidator({ items: [{ id: 42, fields: rawFields }], count: 1 }).valid,
      true,
    );

    const batchGetValidator = validators.get('get_work_items_batch');
    assert.ok(batchGetValidator);
    assert.strictEqual(
      batchGetValidator({
        items: [{ id: 42, fields: rawFields }],
        count: 1,
        requestedCount: 1,
        missingIds: [],
      }).valid,
      true,
    );

    const batchUpdateValidator = validators.get('update_work_items_batch');
    assert.ok(batchUpdateValidator);
    assert.strictEqual(
      batchUpdateValidator({
        total: 1,
        succeededCount: 1,
        failedCount: 0,
        skippedCount: 0,
        results: [
          {
            workItemId: 42,
            status: 'succeeded',
            workItem: { id: 42, fields: rawFields },
          },
        ],
      }).valid,
      true,
    );

    // All 6 enriched tools must accept fields: null while still validating field types on non-null objects
    const createValidator = validators.get('create_work_item');
    const updateValidator = validators.get('update_work_item');
    assert.ok(createValidator);
    assert.ok(updateValidator);

    for (const [toolName, validator, nullPayload, badTypePayload] of [
      [
        'get_work_item',
        getWorkItemValidator,
        {
          id: 42,
          fields: null,
          hiddenFieldCount: 0,
          hiddenFieldNames: [],
        },
        {
          id: 42,
          fields: { 'Microsoft.VSTS.Common.Priority': 'not-a-number' },
          hiddenFieldCount: 0,
          hiddenFieldNames: [],
        },
      ],
      [
        'create_work_item',
        createValidator,
        { id: 42, fields: null },
        {
          id: 42,
          fields: { 'Microsoft.VSTS.Common.Priority': 'not-a-number' },
        },
      ],
      [
        'update_work_item',
        updateValidator,
        { id: 42, fields: null },
        {
          id: 42,
          fields: { 'Microsoft.VSTS.Common.Priority': 'not-a-number' },
        },
      ],
      [
        'list_work_items',
        listValidator,
        { items: [{ id: 42, fields: null }], count: 1 },
        {
          items: [
            {
              id: 42,
              fields: { 'Microsoft.VSTS.Common.Priority': 'not-a-number' },
            },
          ],
          count: 1,
        },
      ],
      [
        'get_work_items_batch',
        batchGetValidator,
        {
          items: [{ id: 42, fields: null }],
          count: 1,
          requestedCount: 1,
          missingIds: [],
        },
        {
          items: [
            {
              id: 42,
              fields: { 'Microsoft.VSTS.Common.Priority': 'not-a-number' },
            },
          ],
          count: 1,
          requestedCount: 1,
          missingIds: [],
        },
      ],
      [
        'update_work_items_batch',
        batchUpdateValidator,
        {
          total: 1,
          succeededCount: 1,
          failedCount: 0,
          skippedCount: 0,
          results: [
            {
              workItemId: 42,
              status: 'succeeded',
              workItem: { id: 42, fields: null },
            },
          ],
        },
        {
          total: 1,
          succeededCount: 1,
          failedCount: 0,
          skippedCount: 0,
          results: [
            {
              workItemId: 42,
              status: 'succeeded',
              workItem: {
                id: 42,
                fields: { 'Microsoft.VSTS.Common.Priority': 'not-a-number' },
              },
            },
          ],
        },
      ],
    ] as const) {
      const nullCheck = validator(nullPayload);
      assert.strictEqual(
        nullCheck.valid,
        true,
        `${toolName} rejected fields: null (${nullCheck.valid ? '' : nullCheck.errorMessage})`,
      );
      const badTypeCheck = validator(badTypePayload);
      assert.strictEqual(
        badTypeCheck.valid,
        false,
        `${toolName} accepted non-numeric Priority on non-null fields`,
      );
    }
  });

  void it('validates live IdentityRef objects under AjvJsonSchemaValidator when witApi.getFields returns type: 0 or string with isIdentity: true', () => {
    const catalog = buildProjectWorkItemFieldCatalog({
      projectId: 'Contoso',
      workItemTypes: [
        {
          name: 'User Story',
          xmlForm: `<FORM><WebLayout><Control FieldName="System.Title" /><Control FieldName="System.AssignedTo" /><Control FieldName="Custom.Reviewer" /></WebLayout></FORM>`,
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

    const getWorkItemTool = workItemsFeature.tools
      .map((tool) => tool.toDefinition())
      .find((def) => def.name === 'get_work_item');
    assert.ok(getWorkItemTool?.outputSchema);

    const [enriched] = applyDynamicWorkItemOutputSchemas(
      [
        {
          name: getWorkItemTool.name,
          outputSchema: getWorkItemTool.outputSchema,
        },
      ],
      catalog,
    );
    assert.ok(enriched?.outputSchema);

    const validate = new AjvJsonSchemaValidator().getValidator(
      enriched.outputSchema,
    );
    const result = validate({
      id: 101,
      fields: {
        'System.Title': 'IdentityRef validation',
        'System.AssignedTo': {
          displayName: 'Ada Lovelace',
          uniqueName: 'ada@contoso.com',
          id: '00000000-0000-0000-0000-000000000001',
        },
        'Custom.Reviewer': {
          displayName: 'Grace Hopper',
          uniqueName: 'grace@contoso.com',
          id: '00000000-0000-0000-0000-000000000002',
        },
      },
      hiddenFieldCount: 0,
      hiddenFieldNames: [],
    });
    assert.strictEqual(
      result.valid,
      true,
      result.valid ? '' : result.errorMessage,
    );
  });
});
