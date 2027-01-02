import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it, mock } from 'node:test';
import * as fc from 'fast-check';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import {
  CallToolResultSchema,
  ListToolsResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { WebApi } from 'azure-devops-node-api';
import { AuthenticationMethod } from '../../shared/auth/index.ts';
import { createAzureDevOpsSession } from '../../shared/session/azure-devops-session.ts';
import {
  formatToolSourceLabel,
  wrapToolResultWithSpotlighting,
} from '../../shared/security/spotlighting.ts';
import {
  CORE_WORK_ITEM_FIELDS,
  parseXmlFormLayout,
  projectWorkItemFields,
} from './form-layout.ts';
import type { ParsedWorkItemFormLayout } from './form-layout.ts';
import { workItemsFeature } from './index.ts';

/**
 * Independent XML tokenizer oracle used to differentially validate
 * `parseXmlFormLayout` without sharing any scanning code with `form-layout.ts`.
 */
function oracleParseXmlForm(xmlForm: string): {
  visibleFieldNames: string[];
  hiddenControlFieldNames: string[];
  hasXmlForm: boolean;
} {
  if (!xmlForm || xmlForm.trim().length === 0) {
    return {
      visibleFieldNames: [],
      hiddenControlFieldNames: [],
      hasXmlForm: false,
    };
  }

  let cleaned = xmlForm;
  while (cleaned.includes('<!--')) {
    const next = cleaned.replace(/<!--[\s\S]*?-->/g, '');
    if (next === cleaned) {
      break;
    }
    cleaned = next;
  }

  const scan = (src: string) => {
    const withoutCdata = src.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
    const tagRe =
      /<(\/?)([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)((?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?)(\/?)>/g;
    const attrRe = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

    const decode = (v: string) =>
      v
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');

    const visible: string[] = [];
    const visibleLower = new Set<string>();
    const hiddenMap = new Map<string, string>();
    const hiddenStack: Array<{ tag: string; depth: number }> = [];

    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(withoutCdata)) !== null) {
      const isClose = m[1] === '/';
      const fullName = m[2];
      if (fullName === undefined) {
        continue;
      }
      const attrBlob = m[3] ?? '';
      const isSelfClose = m[4] === '/';
      const localName = fullName.includes(':')
        ? fullName.slice(fullName.indexOf(':') + 1).toLowerCase()
        : fullName.toLowerCase();

      if (isClose) {
        const top = hiddenStack[hiddenStack.length - 1];
        if (top !== undefined && top.tag === localName) {
          top.depth -= 1;
          if (top.depth === 0) {
            hiddenStack.pop();
          }
        }
        continue;
      }

      const attrs = new Map<string, string>();
      attrRe.lastIndex = 0;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrBlob)) !== null) {
        const attrKey = am[1];
        if (attrKey !== undefined) {
          attrs.set(attrKey.toLowerCase(), decode(am[2] ?? am[3] ?? ''));
        }
      }

      const explicitHidden =
        (attrs.get('visible') ?? '').trim().toLowerCase() === 'false';

      if (localName === 'control') {
        const fieldName = (attrs.get('fieldname') ?? '').trim();
        if (fieldName.length > 0) {
          const lower = fieldName.toLowerCase();
          if (explicitHidden || hiddenStack.length > 0) {
            if (!visibleLower.has(lower) && !hiddenMap.has(lower)) {
              hiddenMap.set(lower, fieldName);
            }
          } else if (!visibleLower.has(lower)) {
            visibleLower.add(lower);
            hiddenMap.delete(lower);
            visible.push(fieldName);
          }
        }
      } else if (!isSelfClose) {
        const top = hiddenStack[hiddenStack.length - 1];
        if (top !== undefined && top.tag === localName) {
          top.depth += 1;
        } else if (explicitHidden) {
          hiddenStack.push({ tag: localName, depth: 1 });
        }
      }
    }

    const hidden = [...hiddenMap.values()];
    return {
      visibleFieldNames: visible,
      hiddenControlFieldNames: hidden,
      hasXmlForm: visible.length > 0 || hidden.length > 0,
    };
  };

  const webMatch =
    /<(?:[A-Za-z_][\w.-]*:)?WebLayout\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?WebLayout>/i.exec(
      cleaned,
    );
  if (webMatch?.[1] !== undefined) {
    const webParsed = scan(webMatch[1]);
    if (webParsed.hasXmlForm) {
      return webParsed;
    }
  }
  return scan(cleaned);
}

void describe('work-items differential tests: xmlForm oracle and AJV outputSchema validation', () => {
  void it('matches independent XML token oracle across realistic and randomized xmlForm documents', async () => {
    const fieldNameArb = fc
      .tuple(
        fc.constantFrom('System', 'Microsoft.VSTS.Scheduling', 'Custom'),
        fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{1,10}$/),
      )
      .map(([ns, leaf]) => `${ns}.${leaf}`);

    const xmlDocArb = fc
      .record({
        includeWebLayout: fc.boolean(),
        webControls: fc.array(
          fc.record({
            fieldName: fieldNameArb,
            visible: fc.constantFrom(undefined, 'true', 'false', 'False'),
            singleQuote: fc.boolean(),
            inHiddenGroup: fc.boolean(),
            nestedSameTagDepth: fc.integer({ min: 0, max: 3 }),
          }),
          { minLength: 0, maxLength: 10 },
        ),
        legacyControls: fc.array(
          fc.record({
            fieldName: fieldNameArb,
            visible: fc.constantFrom(undefined, 'true', 'false'),
          }),
          { minLength: 0, maxLength: 8 },
        ),
      })
      .map(({ includeWebLayout, webControls, legacyControls }) => {
        const renderCtrl = (c: {
          fieldName: string;
          visible?: string | undefined;
          singleQuote?: boolean | undefined;
          inHiddenGroup?: boolean | undefined;
          nestedSameTagDepth?: number | undefined;
        }) => {
          const q = c.singleQuote ? "'" : '"';
          const vis =
            c.visible !== undefined ? ` Visible=${q}${c.visible}${q}` : '';
          const tag = `<Control Type=${q}FieldControl${q} FieldName=${q}${c.fieldName}${q}${vis} />`;
          if (!c.inHiddenGroup) {
            return tag;
          }
          const depth = c.nestedSameTagDepth ?? 0;
          const innerOpen = '<Group>'.repeat(depth);
          const innerClose = '</Group>'.repeat(depth);
          return `<Group Visible="false">${innerOpen}<Control FieldName="Custom.InnerHidden" />${innerClose}${tag}</Group>`;
        };
        const webSection = includeWebLayout
          ? `<WebLayout><Page Label="Details">${webControls.map(renderCtrl).join('')}</Page></WebLayout>`
          : '';
        const legacySection = `<Layout>${legacyControls.map(renderCtrl).join('')}</Layout>`;
        return `<FORM><!-- comment --><Control Name="LinksOnly" />${webSection}${legacySection}</FORM>`;
      });

    await fc.assert(
      fc.property(xmlDocArb, (xml) => {
        assert.deepStrictEqual(
          parseXmlFormLayout(xml),
          oracleParseXmlForm(xml),
        );
      }),
      { numRuns: 150 },
    );
  });

  void it('validates EVERY work-items tool structuredContent against its emitted JSON outputSchema via AjvJsonSchemaValidator', async () => {
    assert.strictEqual(workItemsFeature.tools.length, 19);

    const ajvValidator = new AjvJsonSchemaValidator();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ado-wit-diff-'));
    const uploadPath = path.join(tmpDir, 'sample.txt');
    const downloadPath = path.join(tmpDir, 'downloaded.txt');
    fs.writeFileSync(uploadPath, 'hello attachment', 'utf8');

    try {
      const sampleWorkItem = {
        id: 101,
        rev: 2,
        url: 'https://dev.azure.com/org/DemoProject/_apis/wit/workItems/101',
        fields: {
          'System.TeamProject': 'DemoProject',
          'System.WorkItemType': 'User Story',
          'System.Title': 'Implement outputSchema',
          'System.State': 'Active',
          'WEF_123_Kanban.Column': 'Doing',
        },
        relations: [
          {
            rel: 'AttachedFile',
            url: 'https://dev.azure.com/org/_apis/wit/attachments/att-uuid-1',
            attributes: { name: 'sample.txt' },
          },
          {
            rel: 'System.LinkTypes.Hierarchy-Forward',
            url: 'https://dev.azure.com/org/_apis/wit/workItems/102',
            attributes: { comment: 'child' },
          },
        ],
      };

      const sampleWorkItemType = {
        name: 'User Story',
        referenceName: 'Microsoft.VSTS.WorkItemTypes.UserStory',
        description: 'Tracks user stories',
        xmlForm:
          '<FORM><Layout><Control FieldName="System.Title" /><Control FieldName="System.State" /><Control FieldName="Custom.Hidden" Visible="false" /></Layout></FORM>',
        fieldInstances: [
          {
            referenceName: 'System.Title',
            name: 'Title',
            alwaysRequired: true,
          },
          {
            referenceName: 'System.State',
            name: 'State',
            alwaysRequired: true,
          },
          {
            referenceName: 'Custom.Hidden',
            name: 'Hidden',
            alwaysRequired: false,
          },
        ],
      };

      let useFallbackComment = false;
      let savedQueryHasWiql = true;

      const prUri =
        'vstfs:///Git/PullRequestId/11111111-2222-3333-4444-555555555555%2Faaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee%2F42';
      const sampleSavedQuery = {
        id: '22222222-3333-4444-5555-666666666666',
        name: 'Active Bugs',
        path: 'Shared Queries/Active Bugs',
        isFolder: false,
        isPublic: true,
        queryType: 1,
        wiql: "SELECT [System.Id] FROM WorkItems WHERE [System.State] = 'Active'",
        columns: [{ referenceName: 'System.Title' }],
        sortColumns: [
          { descending: false, field: { referenceName: 'System.Id' } },
        ],
        createdDate: new Date('2026-12-01T00:00:00.000Z'),
        lastModifiedDate: new Date('2026-12-02T00:00:00.000Z'),
      };

      const mockWitApi = {
        queryByWiql: mock.fn(() =>
          Promise.resolve({ workItems: [{ id: 101 }] }),
        ),
        getRecentActivityData: mock.fn(() =>
          Promise.resolve([
            {
              id: 101,
              title: 'Implement outputSchema',
              state: 'Active',
              workItemType: 'User Story',
              teamProject: 'DemoProject',
              activityType: 1,
              activityDate: new Date('2026-12-12T10:00:00.000Z'),
            },
          ]),
        ),
        queryById: mock.fn(() => Promise.resolve({ workItems: [{ id: 101 }] })),
        getWorkItems: mock.fn(() => Promise.resolve([sampleWorkItem])),
        getWorkItemsBatch: mock.fn(() => Promise.resolve([sampleWorkItem])),
        queryWorkItemsForArtifactUris: mock.fn(() =>
          Promise.resolve({
            artifactUrisQueryResult: { [prUri]: [{ id: 101 }] },
          }),
        ),
        getQuery: mock.fn(() =>
          Promise.resolve(
            savedQueryHasWiql
              ? sampleSavedQuery
              : { ...sampleSavedQuery, wiql: undefined },
          ),
        ),
        getQueries: mock.fn(() =>
          Promise.resolve([
            {
              id: '33333333-4444-5555-6666-777777777777',
              name: 'Shared Queries',
              path: 'Shared Queries',
              isFolder: true,
              hasChildren: true,
            },
          ]),
        ),
        getWorkItem: mock.fn(() => Promise.resolve(sampleWorkItem)),
        getWorkItemType: mock.fn(() => Promise.resolve(sampleWorkItemType)),
        createWorkItem: mock.fn(() => Promise.resolve(sampleWorkItem)),
        updateWorkItem: mock.fn(() => Promise.resolve(sampleWorkItem)),
        getComments: mock.fn(() =>
          Promise.resolve({
            totalCount: 1,
            count: 1,
            comments: [
              {
                id: 1,
                workItemId: 101,
                version: 1,
                text: 'Looks good',
                createdDate: new Date('2026-12-12T10:00:00.000Z'),
              },
            ],
            continuationToken: null,
          }),
        ),
        vsoClient: {
          beginGetLocation: mock.fn(() =>
            Promise.resolve(
              useFallbackComment ? undefined : { resourceVersion: 4 },
            ),
          ),
          getVersioningData: mock.fn(() =>
            Promise.resolve({
              requestUrl:
                'https://dev.azure.com/org/DemoProject/_apis/wit/workItems/101/comments',
              apiVersion: '7.1-preview.4',
            }),
          ),
        },
        createRequestOptions: () => ({}),
        rest: {
          update: mock.fn(() =>
            Promise.resolve({
              statusCode: 200,
              result: {
                id: 2,
                workItemId: 101,
                version: 2,
                text: 'Edited comment',
                createdDate: new Date('2026-12-12T10:05:00.000Z'),
                modifiedDate: new Date('2026-12-12T10:10:00.000Z'),
              },
            }),
          ),
          create: mock.fn(() =>
            Promise.resolve({
              statusCode: 200,
              result: {
                id: 2,
                workItemId: 101,
                version: 1,
                text: 'Added comment',
                createdDate: new Date('2026-12-12T10:05:00.000Z'),
              },
            }),
          ),
        },
        getRevisions: mock.fn(() =>
          Promise.resolve([
            { ...sampleWorkItem, rev: 1 },
            { ...sampleWorkItem, rev: 2 },
          ]),
        ),
        getRevision: mock.fn(() =>
          Promise.resolve({ ...sampleWorkItem, rev: 1 }),
        ),
        createAttachment: mock.fn(() =>
          Promise.resolve({
            id: 'att-uuid-1',
            url: 'https://dev.azure.com/org/_apis/wit/attachments/att-uuid-1',
          }),
        ),
        getAttachmentContent: mock.fn(() =>
          Promise.resolve(Readable.from(['downloaded payload'])),
        ),
      };

      const mockWebApi = {
        serverUrl: 'https://dev.azure.com/org',
        getWorkItemTrackingApi: mock.fn(() => Promise.resolve(mockWitApi)),
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRepository: mock.fn(() =>
              Promise.resolve({
                id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
                project: { id: '11111111-2222-3333-4444-555555555555' },
              }),
            ),
          }),
        ),
      } as unknown as WebApi;

      const ctx = createAzureDevOpsSession(
        {
          organizationUrl: 'https://dev.azure.com/org',
          authMethod: AuthenticationMethod.PersonalAccessToken,
          personalAccessToken: 'test-pat',
          defaultProject: 'DemoProject',
        },
        { webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)) },
      );

      const invocations: Array<{
        name: string;
        args: Record<string, unknown>;
        setup?: () => void;
      }> = [
        { name: 'list_work_items', args: { projectId: 'DemoProject' } },
        {
          name: 'list_my_work_items',
          args: { projectId: 'DemoProject', mode: 'assigned' },
        },
        {
          name: 'list_my_work_items',
          args: { projectId: 'DemoProject', mode: 'recent_activity' },
        },
        { name: 'get_work_item', args: { workItemId: 101 } },
        {
          name: 'get_work_item_type',
          args: { projectId: 'DemoProject', workItemType: 'User Story' },
        },
        {
          name: 'create_work_item',
          args: {
            projectId: 'DemoProject',
            workItemType: 'User Story',
            title: 'New item',
          },
        },
        {
          name: 'update_work_item',
          args: { workItemId: 101, state: 'Resolved' },
        },
        {
          name: 'manage_work_item_link',
          args: {
            sourceWorkItemId: 101,
            targetWorkItemId: 102,
            operation: 'add',
            relationType: 'System.LinkTypes.Hierarchy-Forward',
          },
        },
        {
          name: 'get_work_item_comments',
          args: { workItemId: 101, projectId: 'DemoProject' },
        },
        {
          name: 'add_work_item_comment',
          args: {
            workItemId: 101,
            projectId: 'DemoProject',
            text: 'Added comment',
          },
          setup: () => {
            useFallbackComment = false;
          },
        },
        {
          name: 'add_work_item_comment',
          args: {
            workItemId: 101,
            projectId: 'DemoProject',
            text: 'Fallback comment',
          },
          setup: () => {
            useFallbackComment = true;
          },
        },
        {
          name: 'get_work_item_revisions',
          args: { workItemId: 101, projectId: 'DemoProject' },
        },
        {
          name: 'get_work_item_revisions',
          args: {
            workItemId: 101,
            projectId: 'DemoProject',
            revisionNumber: 1,
          },
        },
        {
          name: 'create_work_item_attachment',
          args: { workItemId: 101, filePath: uploadPath },
        },
        {
          name: 'get_work_item_attachment',
          args: { attachmentId: 'att-uuid-1', outputPath: downloadPath },
        },
        {
          name: 'delete_work_item_attachment',
          args: { workItemId: 101, attachmentId: 'att-uuid-1' },
        },
        {
          name: 'get_work_items_batch',
          args: { ids: [101, 999], projectId: 'DemoProject' },
        },
        {
          name: 'list_work_items_for_artifact',
          args: { artifactUris: [prUri] },
        },
        {
          name: 'list_work_items_for_artifact',
          args: {
            gitArtifacts: [
              {
                kind: 'pullRequest',
                repositoryId: 'MyRepo',
                pullRequestId: 42,
              },
            ],
            projectId: 'DemoProject',
            includeWorkItemDetails: true,
          },
        },
        {
          name: 'get_saved_query',
          args: {
            projectId: 'DemoProject',
            query: 'Shared Queries/Active Bugs',
          },
        },
        { name: 'get_saved_query', args: { projectId: 'DemoProject' } },
        {
          name: 'get_saved_query',
          args: {
            projectId: 'DemoProject',
            query: 'Shared Queries/Active Bugs',
            execute: true,
          },
          setup: () => {
            savedQueryHasWiql = true;
          },
        },
        {
          name: 'get_saved_query',
          args: {
            projectId: 'DemoProject',
            query: 'Shared Queries/Active Bugs',
            execute: true,
          },
          setup: () => {
            savedQueryHasWiql = false;
          },
        },
        {
          name: 'update_work_items_batch',
          args: {
            items: [
              { workItemId: 101, state: 'Resolved' },
              { workItemId: 102, title: 'Renamed' },
            ],
          },
        },
        {
          name: 'update_work_item_comment',
          args: {
            workItemId: 101,
            commentId: 2,
            projectId: 'DemoProject',
            text: 'Edited comment',
            format: 'markdown',
          },
          setup: () => {
            useFallbackComment = false;
          },
        },
        {
          name: 'link_work_item_to_pr',
          args: {
            workItemId: 101,
            pullRequestId: 42,
            repositoryId: 'MyRepo',
            projectId: 'DemoProject',
          },
        },
        {
          name: 'link_work_item_to_pr',
          args: {
            workItemId: 101,
            pullRequestId: 42,
            repositoryId: 'MyRepo',
            projectId: 'DemoProject',
            action: 'remove',
          },
        },
      ];

      const toolByName = new Map(
        workItemsFeature.tools.map((t) => [t.name, t]),
      );
      const testedToolNames = new Set<string>();

      for (const invocation of invocations) {
        invocation.setup?.();
        const tool = toolByName.get(invocation.name);
        assert.ok(tool, `Missing tool ${invocation.name}`);
        testedToolNames.add(tool.name);

        const def = tool.toDefinition();
        assert.ok(
          def.outputSchema,
          `Tool ${tool.name} must declare outputSchema`,
        );
        assert.strictEqual(def.outputSchema['type'], 'object');

        // Verify definition passes MCP ListToolsResultSchema
        ListToolsResultSchema.parse({
          tools: [
            {
              name: def.name,
              title: def.title,
              description: def.description,
              inputSchema: def.inputSchema,
              outputSchema: def.outputSchema,
              annotations: def.annotations,
            },
          ],
        });

        const rawResult = await tool.execute(ctx, invocation.args);
        assert.ok(
          rawResult.structuredContent,
          `Tool ${tool.name} must emit structuredContent`,
        );

        // Validate structuredContent against emitted JSON outputSchema via AJV
        const validate = ajvValidator.getValidator(def.outputSchema);
        const validation = validate(rawResult.structuredContent);
        assert.strictEqual(
          validation.valid,
          true,
          `AJV validation failed for ${tool.name}: ${validation.errorMessage ?? 'unknown error'}`,
        );

        // Validate spotlighted result still matches CallToolResultSchema and preserves structuredContent
        const spotlighted = wrapToolResultWithSpotlighting(
          rawResult,
          formatToolSourceLabel(tool.name),
        );
        CallToolResultSchema.parse(spotlighted);
        assert.deepStrictEqual(
          spotlighted.structuredContent,
          rawResult.structuredContent,
        );
      }

      // Ensure ALL 19 work-items tools were exercised
      assert.strictEqual(testedToolNames.size, workItemsFeature.tools.length);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('matches reference projection oracle across cached layouts, case collisions, cache saturation, and WebLayout variants', () => {
    const coreLower = new Set(
      CORE_WORK_ITEM_FIELDS.map((f) => f.toLowerCase()),
    );
    const oracleProject = (
      rawFields: Record<string, unknown>,
      layout: ParsedWorkItemFormLayout,
    ) => {
      const visOrder = new Map(
        layout.visibleFieldNames.map((f, idx) => [f.toLowerCase(), idx]),
      );
      const hidLower = new Set(
        layout.hiddenControlFieldNames.map((f) => f.toLowerCase()),
      );
      const vis: Array<{ key: string; value: unknown; order: number }> = [];
      const core: Array<[string, unknown]> = [];
      const hiddenFieldNames: string[] = [];
      for (const [k, v] of Object.entries(rawFields)) {
        const lower = k.toLowerCase();
        const order = visOrder.get(lower);
        if (order !== undefined) {
          vis.push({ key: k, value: v, order });
        } else if (!hidLower.has(lower) && coreLower.has(lower)) {
          core.push([k, v]);
        } else {
          hiddenFieldNames.push(k);
        }
      }
      vis.sort((a, b) => a.order - b.order);
      const fields: Record<string, unknown> = {};
      for (const item of vis) {
        fields[item.key] = item.value;
      }
      for (const [k, v] of core) {
        fields[k] = v;
      }
      return {
        fields,
        hiddenFieldCount: hiddenFieldNames.length,
        hiddenFieldNames,
      };
    };

    // WebLayout fast-path and regex-fallback variants
    const nsWebLayout = parseXmlFormLayout(
      '<FORM><ns:WebLayout mode="v2"><Control FieldName="System.Title" /><Control FieldName="System.State" Visible="false" /></ns:WebLayout></FORM>',
    );
    assert.deepStrictEqual(nsWebLayout.visibleFieldNames, ['System.Title']);
    assert.deepStrictEqual(nsWebLayout.hiddenControlFieldNames, [
      'System.State',
    ]);

    const unclosedWebLayout = parseXmlFormLayout(
      '<FORM><WebLayout><Control FieldName="System.Title" /></FORM>',
    );
    assert.deepStrictEqual(unclosedWebLayout.visibleFieldNames, [
      'System.Title',
    ]);

    const emptyWebLayoutFallback = parseXmlFormLayout(
      '<FORM><WebLayout></WebLayout><Layout><Control FieldName="System.Title" /></Layout></FORM>',
    );
    assert.deepStrictEqual(emptyWebLayoutFallback.visibleFieldNames, [
      'System.Title',
    ]);

    const emptyNsWebLayoutFallback = parseXmlFormLayout(
      '<FORM><ns:WebLayout></ns:WebLayout><Layout><Control FieldName="System.Title" /></Layout></FORM>',
    );
    assert.deepStrictEqual(emptyNsWebLayoutFallback.visibleFieldNames, [
      'System.Title',
    ]);

    // Case-insensitive duplicate visible keys + repeated cached projections + >512 key saturation
    const layout = parseXmlFormLayout(
      '<FORM><WebLayout><Control FieldName="System.Title" /><Control FieldName="System.Description" /><Control FieldName="System.BoardColumn" Visible="false" /></WebLayout></FORM>',
    );
    const duplicateCaseFields: Record<string, unknown> = {
      'System.Description': 'desc-1',
      'System.Title': 'title-1',
      'system.title': 'title-2',
      'SYSTEM.TITLE': 'title-3',
      'System.State': 'Active',
      'System.BoardColumn': 'Doing',
      'System.Watermark': 99,
    };

    // Call twice to cover both cache-miss and cache-hit paths with duplicates
    for (let pass = 0; pass < 2; pass += 1) {
      const actual = projectWorkItemFields(duplicateCaseFields, layout);
      const expected = oracleProject(duplicateCaseFields, layout);
      assert.deepStrictEqual(actual, expected);
      assert.deepStrictEqual(
        Object.keys(actual.fields),
        Object.keys(expected.fields),
      );
    }

    // Saturate keyDecisionCache beyond 512 unique keys and verify identical output
    const largeFields: Record<string, unknown> = {
      'System.Title': 'Large',
      'System.State': 'Active',
    };
    for (let i = 0; i < 530; i += 1) {
      largeFields[`Custom.Field_${i}`] = i;
    }
    const actualLarge = projectWorkItemFields(largeFields, layout);
    const expectedLarge = oracleProject(largeFields, layout);
    assert.deepStrictEqual(actualLarge, expectedLarge);
  });
});
