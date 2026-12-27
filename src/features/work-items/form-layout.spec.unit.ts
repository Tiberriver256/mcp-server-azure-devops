import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CORE_WORK_ITEM_FIELDS,
  INTERNAL_HIDDEN_FIELDS,
  buildFormLayoutCacheKey,
  buildWorkItemTypeMetadataCacheKey,
  extractWorkItemTypeMetadata,
  isInternalHiddenField,
  parseXmlFormLayout,
  projectWorkItemFields,
} from './form-layout.ts';

void describe('form-layout pure core', () => {
  void describe('parseXmlFormLayout', () => {
    void it('returns empty hasXmlForm=false for missing, empty, or control-free xmlForm', () => {
      assert.deepStrictEqual(parseXmlFormLayout(undefined), {
        visibleFieldNames: [],
        hiddenControlFieldNames: [],
        hasXmlForm: false,
      });
      assert.deepStrictEqual(parseXmlFormLayout('   \n\t '), {
        visibleFieldNames: [],
        hiddenControlFieldNames: [],
        hasXmlForm: false,
      });
      assert.deepStrictEqual(parseXmlFormLayout('<FORM><Layout /></FORM>'), {
        visibleFieldNames: [],
        hiddenControlFieldNames: [],
        hasXmlForm: false,
      });
    });

    void it('extracts ordered visible controls while skipping Visible="false" controls and containers', () => {
      const xml = `
        <?xml version="1.0" encoding="utf-8"?>
        <!DOCTYPE FORM>
        <!-- <Control FieldName="Commented.Field" /> -->
        <!-- nested <!-- comment --> trick -->
        <FORM>
          <Layout>
            <Group Label="Header">
              <Control Type="FieldControl" FieldName="System.Title" EmptyText="&lt;Enter title &gt; here&gt;" />
              <Control Type='FieldControl' FieldName='System.State' />
              <Control Type="LinksControl" Name="Links" />
              <Control Type="FieldControl" FieldName="   " />
              <Control Type="FieldControl" FieldName="System.Title" />
              <Control Type="FieldControl" FieldName="Custom.Hidden" Visible="False" />
              <Control Type="FieldControl" FieldName="Custom.Hidden" Visible="false" />
              <Group Label="HiddenGroup" Visible="false">
                <Control Type="FieldControl" FieldName="Custom.InsideHiddenGroup" />
              </Group>
              <wit:Control FieldName="Custom.Namespaced" />
              <![CDATA[<Control FieldName="Cdata.Ignored" />]]>
            </Group>
          </Layout>
        </FORM>
      `;

      const parsed = parseXmlFormLayout(xml);
      assert.strictEqual(parsed.hasXmlForm, true);
      assert.deepStrictEqual(parsed.visibleFieldNames, [
        'System.Title',
        'System.State',
        'Custom.Namespaced',
      ]);
      assert.deepStrictEqual(parsed.hiddenControlFieldNames, [
        'Custom.Hidden',
        'Custom.InsideHiddenGroup',
      ]);
    });

    void it('prefers WebLayout over legacy Layout when WebLayout has controls, and falls back when WebLayout is empty', () => {
      const withBoth = `
        <FORM>
          <WebLayout>
            <SystemControls>
              <Control FieldName="System.Title" />
              <Control FieldName="System.Tags" Visible="false" />
            </SystemControls>
          </WebLayout>
          <Layout>
            <Control FieldName="System.Title" />
            <Control FieldName="System.Tags" />
            <Control FieldName="Legacy.Only" />
          </Layout>
        </FORM>
      `;
      const parsedBoth = parseXmlFormLayout(withBoth);
      assert.deepStrictEqual(parsedBoth.visibleFieldNames, ['System.Title']);
      assert.deepStrictEqual(parsedBoth.hiddenControlFieldNames, [
        'System.Tags',
      ]);

      const emptyWebLayout = `
        <FORM>
          <WebLayout><Page Label="Empty"></Page></WebLayout>
          <Layout>
            <Control FieldName="System.Title" />
            <Control FieldName="System.Description" />
          </Layout>
        </FORM>
      `;
      const parsedFallback = parseXmlFormLayout(emptyWebLayout);
      assert.deepStrictEqual(parsedFallback.visibleFieldNames, [
        'System.Title',
        'System.Description',
      ]);
    });

    void it('handles visible control overriding an earlier hidden control for the same field', () => {
      const xml = `
        <FORM>
          <Control FieldName="Custom.Dual" Visible="false" />
          <Control FieldName="custom.dual" Visible="true" />
          <Control FieldName="Custom.Dual" Visible="false" />
        </FORM>
      `;
      const parsed = parseXmlFormLayout(xml);
      assert.deepStrictEqual(parsed.visibleFieldNames, ['custom.dual']);
      assert.deepStrictEqual(parsed.hiddenControlFieldNames, []);
    });

    void it('decodes XML entities in attribute values including numeric decimal, hex, and out-of-range entities', () => {
      const xml = `
        <FORM>
          <Control FieldName="Custom.&lt;&gt;&quot;&apos;&amp;&#65;&#x42;&#X43;&#x99999999;" />
        </FORM>
      `;
      const parsed = parseXmlFormLayout(xml);
      assert.deepStrictEqual(parsed.visibleFieldNames, [
        `Custom.<>"'&ABC&#x99999999;`,
      ]);
    });

    void it('tolerates malformed, truncated, and non-standard attribute syntax without throwing', () => {
      const malformedCases = [
        '<FORM><Control 123="bad" bareAttr FieldName = "Custom.Spaced" unquoted=foo />',
        '<FORM><Control FieldName="Custom.UnclosedQuote',
        '<FORM><Control FieldName="Custom.Ok" /><![CDATA[unterminated',
        '<FORM><?xml unterminated',
        '<FORM><123bad /><Control FieldName="Custom.AfterBad" /></FORM',
        '<FORM><Control FieldName="Custom.TruncatedTag"',
        '<FORM><Group Visible="false"><Control FieldName="Custom.H" /></Other></Group><Control FieldName="Custom.After" /></FORM>',
        '<FORM><Control FieldName="Custom.A" trailingAttr=',
        '<FORM><Control FieldName="Custom.B"  />   <',
        '<FORM><Control FieldName="Custom.C" Visible="true"   ></Control></FORM>',
      ];

      for (const sample of malformedCases) {
        const result = parseXmlFormLayout(sample);
        assert.strictEqual(typeof result.hasXmlForm, 'boolean');
      }

      assert.deepStrictEqual(
        parseXmlFormLayout(malformedCases[0]).visibleFieldNames,
        ['Custom.Spaced'],
      );
      assert.deepStrictEqual(
        parseXmlFormLayout(malformedCases[2]).visibleFieldNames,
        ['Custom.Ok'],
      );
      assert.deepStrictEqual(
        parseXmlFormLayout(malformedCases[4]).visibleFieldNames,
        ['Custom.AfterBad'],
      );
      assert.deepStrictEqual(
        parseXmlFormLayout(malformedCases[6]).visibleFieldNames,
        ['Custom.After'],
      );
      assert.deepStrictEqual(
        parseXmlFormLayout(malformedCases[6]).hiddenControlFieldNames,
        ['Custom.H'],
      );
      assert.deepStrictEqual(
        parseXmlFormLayout(malformedCases[9]).visibleFieldNames,
        ['Custom.C'],
      );
    });
  });

  void describe('isInternalHiddenField and buildFormLayoutCacheKey', () => {
    void it('identifies WEF_* and internal system fields case-insensitively', () => {
      assert.strictEqual(
        isInternalHiddenField(
          'WEF_6CB513B6E70E43499BC9FC943111D929_Kanban.Column',
        ),
        true,
      );
      assert.strictEqual(isInternalHiddenField('wef_custom_marker'), true);
      for (const field of INTERNAL_HIDDEN_FIELDS) {
        assert.strictEqual(isInternalHiddenField(field), true);
        assert.strictEqual(isInternalHiddenField(field.toLowerCase()), true);
      }
      for (const field of CORE_WORK_ITEM_FIELDS) {
        assert.strictEqual(isInternalHiddenField(field), false);
      }
      assert.strictEqual(isInternalHiddenField('Custom.StoryPoints'), false);
    });

    void it('normalizes org, project, and work item type in cache keys', () => {
      assert.strictEqual(
        buildFormLayoutCacheKey(' Contoso ', ' MyProject ', ' User Story '),
        buildFormLayoutCacheKey('contoso', 'myproject', 'user story'),
      );
      assert.notStrictEqual(
        buildFormLayoutCacheKey('orgA', 'proj', 'Bug'),
        buildFormLayoutCacheKey('orgB', 'proj', 'Bug'),
      );
    });

    void it('builds normalized metadata cache keys distinct from form layout cache keys', () => {
      const metadataKey = buildWorkItemTypeMetadataCacheKey(
        ' Contoso ',
        ' MyProject ',
        ' User Story ',
      );
      assert.strictEqual(
        metadataKey,
        buildWorkItemTypeMetadataCacheKey('contoso', 'myproject', 'user story'),
      );
      assert.ok(metadataKey.startsWith('workItemTypeMetadata:'));
      assert.notStrictEqual(
        metadataKey,
        buildFormLayoutCacheKey('contoso', 'myproject', 'user story'),
      );
      assert.notStrictEqual(
        buildWorkItemTypeMetadataCacheKey('orgA', 'proj', 'Bug'),
        buildWorkItemTypeMetadataCacheKey('orgB', 'proj', 'Bug'),
      );
    });
  });

  void describe('extractWorkItemTypeMetadata', () => {
    void it('combines xmlForm visibility with fieldInstances metadata and preserves form order', () => {
      const meta = extractWorkItemTypeMetadata(
        {
          name: 'Bug',
          referenceName: 'Microsoft.VSTS.WorkItemTypes.Bug',
          description: 'Tracks defects',
          xmlForm: `
            <FORM>
              <Layout>
                <Control FieldName="system.title" />
                <Control FieldName="Custom.NotInInstances" />
                <Control FieldName="Custom.HiddenControl" Visible="false" />
                <Control FieldName="Custom.HiddenNotInInstances" Visible="false" />
              </Layout>
            </FORM>
          `,
          fieldInstances: [
            { referenceName: '   ', name: 'Ignored' },
            {
              referenceName: 'System.Title',
              name: 'Title',
              alwaysRequired: true,
              helpText: 'Short summary',
            },
            {
              referenceName: 'system.title',
              name: 'Duplicate Title',
              alwaysRequired: false,
            },
            {
              referenceName: 'Custom.HiddenControl',
              name: 'Hidden Control',
              alwaysRequired: false,
              defaultValue: 'off',
              allowedValues: ['off', 'on'],
            },
            {
              referenceName: 'System.Watermark',
              name: 'Watermark',
              alwaysRequired: false,
            },
          ],
        },
        'FallbackBug',
      );

      assert.strictEqual(meta.name, 'Bug');
      assert.strictEqual(
        meta.referenceName,
        'Microsoft.VSTS.WorkItemTypes.Bug',
      );
      assert.strictEqual(meta.description, 'Tracks defects');
      assert.deepStrictEqual(meta.visibleFields, [
        'System.Title',
        'Custom.NotInInstances',
      ]);
      assert.deepStrictEqual(meta.requiredFields, ['System.Title']);
      assert.deepStrictEqual(meta.hiddenFields, [
        'Custom.HiddenControl',
        'Custom.HiddenNotInInstances',
        'System.Watermark',
      ]);
      assert.deepStrictEqual(meta.fields, [
        {
          referenceName: 'System.Title',
          name: 'Title',
          alwaysRequired: true,
          visibleOnForm: true,
          helpText: 'Short summary',
        },
        {
          referenceName: 'Custom.NotInInstances',
          name: 'Custom.NotInInstances',
          alwaysRequired: false,
          visibleOnForm: true,
        },
        {
          referenceName: 'Custom.HiddenControl',
          name: 'Hidden Control',
          alwaysRequired: false,
          visibleOnForm: false,
          defaultValue: 'off',
          allowedValues: ['off', 'on'],
        },
        {
          referenceName: 'Custom.HiddenNotInInstances',
          name: 'Custom.HiddenNotInInstances',
          alwaysRequired: false,
          visibleOnForm: false,
        },
        {
          referenceName: 'System.Watermark',
          name: 'Watermark',
          alwaysRequired: false,
          visibleOnForm: false,
        },
      ]);
    });

    void it('falls back to fields array and internal-field classification when xmlForm is absent', () => {
      const meta = extractWorkItemTypeMetadata(
        {
          fields: [
            {
              referenceName: 'System.Title',
              name: 'Title',
              alwaysRequired: true,
            },
            {
              referenceName: 'WEF_123_Kanban.Column',
              name: 'Kanban Column',
              alwaysRequired: false,
            },
          ],
        },
        'Task',
      );

      assert.strictEqual(meta.name, 'Task');
      assert.strictEqual(meta.referenceName, undefined);
      assert.strictEqual(meta.description, undefined);
      assert.deepStrictEqual(meta.visibleFields, ['System.Title']);
      assert.deepStrictEqual(meta.hiddenFields, ['WEF_123_Kanban.Column']);
      assert.deepStrictEqual(meta.requiredFields, ['System.Title']);
    });

    void it('reuses preParsedLayout without re-reading or re-parsing xmlForm', () => {
      let xmlFormReads = 0;
      const preParsedLayout = parseXmlFormLayout(
        '<FORM><Layout><Control FieldName="System.Title" /><Control FieldName="Custom.Hidden" Visible="false" /></Layout></FORM>',
      );
      const input = {
        name: 'Bug',
        get xmlForm(): string {
          xmlFormReads += 1;
          return '<FORM><Layout><Control FieldName="Should.Not.Be.Parsed" /></Layout></FORM>';
        },
        fieldInstances: [
          {
            referenceName: 'System.Title',
            name: 'Title',
            alwaysRequired: true,
          },
          {
            referenceName: 'Custom.Hidden',
            name: 'Hidden',
            alwaysRequired: false,
          },
          {
            referenceName: 'System.Watermark',
            name: 'Watermark',
            alwaysRequired: false,
          },
        ],
      };

      const meta = extractWorkItemTypeMetadata(input, 'Bug', preParsedLayout);
      assert.strictEqual(xmlFormReads, 0);
      assert.deepStrictEqual(meta.visibleFields, ['System.Title']);
      assert.deepStrictEqual(meta.hiddenFields, [
        'Custom.Hidden',
        'System.Watermark',
      ]);
      assert.deepStrictEqual(meta.requiredFields, ['System.Title']);
    });

    void it('handles empty WorkItemTypeInput without fieldInstances or fields', () => {
      const meta = extractWorkItemTypeMetadata({});
      assert.deepStrictEqual(meta, {
        name: '',
        visibleFields: [],
        requiredFields: [],
        hiddenFields: [],
        fields: [],
      });
    });

    void it('keeps hidden scope across nested same-tag containers and handles bare <Control/> tags', () => {
      const xml = [
        '<FORM><WebLayout><Page Label="Main">',
        '<Control/>',
        '<Control FieldName="System.Title" />',
        '<Group Visible="false">',
        '  <Group>',
        '    <Group Label="Deep">',
        '      <Control FieldName="Custom.DeepHidden" />',
        '    </Group>',
        '    <Control FieldName="Custom.MidHidden" />',
        '  </Group>',
        '  <Control FieldName="Custom.OuterHiddenAfterNestedClose" />',
        '</Group>',
        '<Control FieldName="System.State" />',
        '</Page></WebLayout></FORM>',
      ].join('');

      const parsed = parseXmlFormLayout(xml);
      assert.deepStrictEqual(parsed.visibleFieldNames, [
        'System.Title',
        'System.State',
      ]);
      assert.deepStrictEqual(parsed.hiddenControlFieldNames, [
        'Custom.DeepHidden',
        'Custom.MidHidden',
        'Custom.OuterHiddenAfterNestedClose',
      ]);
    });
  });

  void describe('projectWorkItemFields', () => {
    void it('handles empty fields object cleanly', () => {
      assert.deepStrictEqual(projectWorkItemFields({}), {
        fields: {},
        hiddenFieldCount: 0,
        hiddenFieldNames: [],
      });
    });

    void it('returns all fields when includeHiddenFields is true', () => {
      const raw = {
        'System.Title': 'Bug 1',
        'WEF_ABC_Kanban.Column': 'Doing',
        'System.Watermark': 42,
      };
      const projected = projectWorkItemFields(raw, undefined, {
        includeHiddenFields: true,
      });
      assert.deepStrictEqual(projected, {
        fields: raw,
        hiddenFieldCount: 0,
        hiddenFieldNames: [],
      });
    });

    void it('respects explicit fields allowlist including hidden and internal fields', () => {
      const raw = {
        'System.Title': 'Bug 1',
        'System.State': 'Active',
        'WEF_ABC_Kanban.Column': 'Doing',
        'System.Watermark': 42,
      };
      const projected = projectWorkItemFields(raw, undefined, {
        fields: ['System.Title', 'wef_abc_kanban.column', '  '],
      });
      assert.deepStrictEqual(projected, {
        fields: {
          'System.Title': 'Bug 1',
          'WEF_ABC_Kanban.Column': 'Doing',
        },
        hiddenFieldCount: 2,
        hiddenFieldNames: ['System.State', 'System.Watermark'],
      });
    });

    void it('projects using xmlForm order, retains non-hidden core fields, and hides non-form fields', () => {
      const layout = parseXmlFormLayout(`
        <FORM>
          <Layout>
            <Control FieldName="Custom.Second" />
            <Control FieldName="System.Title" />
            <Control FieldName="System.Tags" Visible="false" />
          </Layout>
        </FORM>
      `);
      const raw = {
        'System.State': 'Active',
        'System.Title': 'Title',
        'Custom.Second': 'two',
        'System.Tags': 'hidden-by-form',
        'Custom.Unlisted': 'secret',
        'WEF_1_Kanban.Column': 'New',
      };
      const projected = projectWorkItemFields(raw, layout);
      assert.deepStrictEqual(Object.keys(projected.fields), [
        'Custom.Second',
        'System.Title',
        'System.State',
      ]);
      assert.strictEqual(projected.hiddenFieldCount, 3);
      assert.deepStrictEqual(projected.hiddenFieldNames, [
        'System.Tags',
        'Custom.Unlisted',
        'WEF_1_Kanban.Column',
      ]);
    });

    void it('falls back cleanly when xmlForm is absent by hiding only internal fields', () => {
      const raw = {
        'System.Title': 'Story',
        'Custom.TeamField': 'Platform',
        'WEF_99_Board.Column': 'Doing',
        'System.Watermark': 7,
      };
      const projected = projectWorkItemFields(raw, parseXmlFormLayout(''));
      assert.deepStrictEqual(projected, {
        fields: {
          'System.Title': 'Story',
          'Custom.TeamField': 'Platform',
        },
        hiddenFieldCount: 2,
        hiddenFieldNames: ['WEF_99_Board.Column', 'System.Watermark'],
      });
    });
  });

  void describe('extractWorkItemTypeMetadata nullable fieldInstances', () => {
    void it('handles null allowedValues, helpText, name, and referenceName without crashing', () => {
      const metadata = extractWorkItemTypeMetadata({
        name: 'Bug',
        xmlForm:
          '<FORM><WebLayout><Control FieldName="System.Title" /></WebLayout></FORM>',
        fieldInstances: [
          {
            referenceName: 'System.Title',
            name: 'Title',
            allowedValues: null,
            helpText: null,
          },
          {
            referenceName: 'System.State',
            name: null,
            allowedValues: null,
            helpText: null,
          },
          {
            referenceName: null,
            name: 'Ignored',
          },
        ],
      });
      const titleField = metadata.fields.find(
        (f) => f.referenceName === 'System.Title',
      );
      assert.deepStrictEqual(titleField, {
        referenceName: 'System.Title',
        name: 'Title',
        alwaysRequired: false,
        visibleOnForm: true,
      });
      const stateField = metadata.fields.find(
        (f) => f.referenceName === 'System.State',
      );
      assert.deepStrictEqual(stateField, {
        referenceName: 'System.State',
        name: 'System.State',
        alwaysRequired: false,
        visibleOnForm: false,
      });
    });
  });
});
