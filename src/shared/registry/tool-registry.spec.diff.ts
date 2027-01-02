import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import {
  ListToolsRequestSchema,
  ListToolsResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import {
  createAzureDevOpsServer,
  getFeatureModules,
  getRegisteredToolRegistry,
} from '../../server.ts';
import { AuthenticationMethod } from '../auth/index.ts';
import { TOOLSET_NAMES } from '../config/index.ts';
import {
  defineTool,
  formatToolResult,
  formatToolTitle,
  jsonToolResult,
  textToolResult,
} from './tool-registry.ts';
import { toJsonSchema, toOutputJsonSchema } from '../utils/to-json-schema.ts';

const EXPECTED_ANNOTATION_KEYS = [
  'destructiveHint',
  'idempotentHint',
  'openWorldHint',
  'readOnlyHint',
  'title',
];

void describe('tool-registry contract differential tests: Zod definitions vs MCP ListTools JSON Schema', () => {
  void it('validates all 106 tools against MCP ListToolsResultSchema with full annotations, invariants, and zero leaked internals', async () => {
    const server = createAzureDevOpsServer({
      organizationUrl: 'https://dev.azure.com/contract-org',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat',
    });

    const handlers = (
      server as unknown as {
        _requestHandlers: Map<
          string,
          (req: unknown, extra: unknown) => Promise<unknown>
        >;
      }
    )._requestHandlers;
    const listHandler = handlers.get(ListToolsRequestSchema.shape.method.value);
    assert.ok(listHandler !== undefined);

    const rawResult = (await listHandler(
      { method: 'tools/list', params: {} },
      {},
    )) as { tools: Array<Record<string, unknown>> };

    // 1. Validate against official MCP SDK ListToolsResultSchema
    const mcpResult = ListToolsResultSchema.parse(rawResult);
    assert.strictEqual(mcpResult.tools.length, 106);

    // 2. Build independent catalog from feature modules
    const modules = getFeatureModules();
    assert.deepStrictEqual(
      modules.map((m) => m.toolset),
      [...TOOLSET_NAMES],
    );

    const registeredRegistry = getRegisteredToolRegistry();
    const registeredList = TOOLSET_NAMES.flatMap(
      (ts) => registeredRegistry[ts],
    );
    assert.strictEqual(registeredList.length, 106);

    // 3. No duplicate tool names across all toolsets
    const names = registeredList.map((t) => t.name);
    assert.strictEqual(new Set(names).size, 106);
    assert.deepStrictEqual(
      mcpResult.tools.map((t) => t.name),
      names,
    );

    // 4. Differentially verify every single tool's emitted MCP schema and ToolAnnotations
    const ajvValidator = new AjvJsonSchemaValidator();
    const SENTINEL_DEFAULTS = new Set([
      'no default project',
      'unknown-organization',
    ]);

    for (let i = 0; i < registeredList.length; i++) {
      const registered = registeredList[i];
      const rawTool = rawResult.tools[i];
      assert.ok(registered !== undefined && rawTool !== undefined);
      const def = registered.toDefinition();

      // 100% outputSchema invariant across all 106 tools
      assert.ok(
        registered.outputSchema !== undefined,
        `Tool '${registered.name}' must declare an outputSchema`,
      );
      assert.ok(
        def.outputSchema !== undefined,
        `Tool '${registered.name}' definition must emit outputSchema`,
      );
      assert.strictEqual(def.outputSchema['type'], 'object');
      assert.deepStrictEqual(rawTool['outputSchema'], def.outputSchema);
      const compiledOutputValidator = ajvValidator.getValidator(
        def.outputSchema,
      );
      assert.strictEqual(typeof compiledOutputValidator, 'function');

      // No internal metadata leaked to wire payload
      assert.strictEqual(Object.hasOwn(rawTool, 'readOnly'), false);
      assert.strictEqual(Object.hasOwn(rawTool, 'mcp_enabled'), false);

      // Full 5-field MCP ToolAnnotations on RegisteredTool and ToolDefinition
      assert.deepStrictEqual(def.annotations, registered.annotations);
      assert.deepStrictEqual(
        Object.keys(def.annotations).sort(),
        EXPECTED_ANNOTATION_KEYS,
      );
      assert.strictEqual(typeof def.annotations.title, 'string');
      assert.ok(def.annotations.title.trim().length > 0);
      assert.strictEqual(typeof def.annotations.readOnlyHint, 'boolean');
      assert.strictEqual(typeof def.annotations.destructiveHint, 'boolean');
      assert.strictEqual(typeof def.annotations.idempotentHint, 'boolean');
      assert.strictEqual(typeof def.annotations.openWorldHint, 'boolean');
      assert.strictEqual(typeof registered.readOnly, 'boolean');
      assert.strictEqual(def.annotations.readOnlyHint, registered.readOnly);

      // Read-only invariant: readOnlyHint === true => destructiveHint === false && idempotentHint === true
      if (def.annotations.readOnlyHint) {
        assert.strictEqual(def.annotations.destructiveHint, false);
        assert.strictEqual(def.annotations.idempotentHint, true);
      }

      // Wire annotations must match full ToolAnnotations unconditionally
      const wireAnnotations = rawTool['annotations'] as Record<string, unknown>;
      assert.deepStrictEqual(wireAnnotations, def.annotations);

      // Description non-empty and matches definition
      assert.strictEqual(typeof def.description, 'string');
      assert.ok(def.description.trim().length > 0);
      assert.strictEqual(rawTool['description'], def.description);

      // JSON Schema must be Draft-07 object schema (type: 'object')
      const schema = rawTool['inputSchema'] as Record<string, unknown>;
      assert.strictEqual(schema['type'], 'object');
      assert.strictEqual(typeof schema['properties'], 'object');

      // No property may advertise a sentinel default value
      const properties =
        (schema['properties'] as Record<string, Record<string, unknown>>) ?? {};
      for (const propSchema of Object.values(properties)) {
        if (typeof propSchema['default'] === 'string') {
          assert.strictEqual(
            SENTINEL_DEFAULTS.has(propSchema['default']),
            false,
          );
        }
      }

      // Required keys (if any) must exist in properties and match Zod safeParse rejection of {}
      const required = Array.isArray(schema['required'])
        ? (schema['required'] as string[])
        : [];
      const propKeys = new Set(
        Object.keys((schema['properties'] as Record<string, unknown>) ?? {}),
      );
      for (const reqKey of required) {
        assert.ok(propKeys.has(reqKey));
      }

      if (required.length > 0) {
        assert.strictEqual(registered.schema.safeParse({}).success, false);
      }
    }
  });

  void it('classifies get_work_item_attachment as a destructive write tool and enforces expected write hint matrix', () => {
    const registeredRegistry = getRegisteredToolRegistry();
    const byName = new Map(
      TOOLSET_NAMES.flatMap((ts) => registeredRegistry[ts]).map((tool) => [
        tool.name,
        tool,
      ]),
    );

    const attachmentTool = byName.get('get_work_item_attachment');
    assert.ok(attachmentTool !== undefined);
    assert.strictEqual(attachmentTool.readOnly, false);
    assert.deepStrictEqual(attachmentTool.annotations, {
      title: 'Get Work Item Attachment',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    });

    const expectedWriteHints: Record<
      string,
      { destructiveHint: boolean; idempotentHint: boolean }
    > = {
      // Additive non-destructive
      create_work_item: { destructiveHint: false, idempotentHint: false },
      add_work_item_comment: { destructiveHint: false, idempotentHint: false },
      create_work_item_attachment: {
        destructiveHint: false,
        idempotentHint: false,
      },
      create_pull_request: { destructiveHint: false, idempotentHint: false },
      add_pull_request_comment: {
        destructiveHint: false,
        idempotentHint: false,
      },
      create_branch: { destructiveHint: false, idempotentHint: false },
      create_wiki: { destructiveHint: false, idempotentHint: false },
      create_wiki_page: { destructiveHint: true, idempotentHint: true },
      create_test_plan: { destructiveHint: false, idempotentHint: false },
      create_test_suite: { destructiveHint: false, idempotentHint: false },
      create_test_case: { destructiveHint: false, idempotentHint: false },
      reorder_backlog_work_items: {
        destructiveHint: false,
        idempotentHint: false,
      },
      create_iteration: { destructiveHint: false, idempotentHint: false },
      update_work_items_batch: {
        destructiveHint: false,
        idempotentHint: false,
      },
      create_pipeline: {
        destructiveHint: false,
        idempotentHint: false,
      },
      // Idempotent non-destructive
      vote_pull_request: { destructiveHint: false, idempotentHint: true },
      update_pull_request_thread_status: {
        destructiveHint: false,
        idempotentHint: true,
      },
      update_pull_request_comment: {
        destructiveHint: false,
        idempotentHint: true,
      },
      rename_pipeline: {
        destructiveHint: false,
        idempotentHint: true,
      },
      update_test_case_steps: {
        destructiveHint: false,
        idempotentHint: true,
      },
      add_test_cases_to_suite: {
        destructiveHint: false,
        idempotentHint: true,
      },
      update_team_capacity: { destructiveHint: false, idempotentHint: true },
      assign_iteration: { destructiveHint: false, idempotentHint: true },
      update_work_item_comment: {
        destructiveHint: false,
        idempotentHint: true,
      },
      link_work_item_to_pr: { destructiveHint: false, idempotentHint: true },
      // Destructive
      create_commit: { destructiveHint: true, idempotentHint: false },
      update_work_item: { destructiveHint: true, idempotentHint: true },
      manage_work_item_link: { destructiveHint: true, idempotentHint: true },
      delete_work_item_attachment: {
        destructiveHint: true,
        idempotentHint: true,
      },
      get_work_item_attachment: { destructiveHint: true, idempotentHint: true },
      merge_pull_request: { destructiveHint: true, idempotentHint: false },
      update_pull_request: { destructiveHint: true, idempotentHint: true },
      manage_pull_request_reviewers: {
        destructiveHint: true,
        idempotentHint: true,
      },
      trigger_pipeline: { destructiveHint: true, idempotentHint: false },
      retry_pipeline_stage: { destructiveHint: true, idempotentHint: false },
      update_wiki_page: { destructiveHint: true, idempotentHint: true },
      remove_test_cases_from_suite: {
        destructiveHint: true,
        idempotentHint: true,
      },
    };

    const actualWriteTools = [...byName.values()].filter((t) => !t.readOnly);
    assert.strictEqual(
      actualWriteTools.length,
      Object.keys(expectedWriteHints).length,
    );

    for (const tool of actualWriteTools) {
      const expected = expectedWriteHints[tool.name];
      assert.ok(expected !== undefined, `Unexpected write tool: ${tool.name}`);
      assert.strictEqual(tool.annotations.readOnlyHint, false);
      assert.strictEqual(
        tool.annotations.destructiveHint,
        expected.destructiveHint,
        `${tool.name} destructiveHint mismatch`,
      );
      assert.strictEqual(
        tool.annotations.idempotentHint,
        expected.idempotentHint,
        `${tool.name} idempotentHint mismatch`,
      );
    }
  });

  void it('keeps create_commit description and schema strictly within token/byte budgets without duplicated tutorials', () => {
    const repoTools = getRegisteredToolRegistry().repositories;
    const createCommitTool = repoTools.find((t) => t.name === 'create_commit');
    assert.ok(createCommitTool !== undefined);

    const def = createCommitTool.toDefinition();
    const descBytes = Buffer.byteLength(def.description, 'utf8');
    const schemaDesc = def.inputSchema['description'];
    const schemaDescBytes =
      typeof schemaDesc === 'string'
        ? Buffer.byteLength(schemaDesc, 'utf8')
        : 0;
    const totalBytes = Buffer.byteLength(JSON.stringify(def), 'utf8');

    assert.ok(
      descBytes < 1200,
      `create_commit description too large: ${descBytes} bytes`,
    );
    assert.strictEqual(
      schemaDesc,
      undefined,
      'CreateCommitSchema outer description must be omitted to prevent duplication',
    );
    assert.strictEqual(def.description.includes('Option 1'), false);
    assert.ok(
      descBytes + schemaDescBytes < 1500,
      `create_commit combined descriptions too large: ${descBytes + schemaDescBytes} bytes`,
    );
    assert.ok(
      totalBytes < 4200,
      `create_commit serialized ToolDefinition too large: ${totalBytes} bytes`,
    );
  });

  void it('formatToolTitle and defineTool produce crisp titles and support explicit overrides', () => {
    assert.strictEqual(formatToolTitle('get_work_item'), 'Get Work Item');
    assert.strictEqual(formatToolTitle('get_pr_url_by_id'), 'Get PR URL By ID');
    assert.strictEqual(formatToolTitle('run_wiql_api'), 'Run WIQL API');
    assert.strictEqual(formatToolTitle('___'), '___');

    const roTool = defineTool({
      name: 'sample_read',
      description: 'Read sample',
      schema: z.object({}),
      readOnly: true,
      title: 'Custom Read Title',
      openWorld: false,
      handler: () => Promise.resolve('ok'),
    });
    assert.deepStrictEqual(roTool.annotations, {
      title: 'Custom Read Title',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });

    const rwToolCustom = defineTool({
      name: 'sample_write_custom',
      description: 'Write sample custom',
      schema: z.object({}),
      readOnly: false,
      destructive: false,
      idempotent: true,
      title: 'Custom Write Title',
      openWorld: false,
      handler: () => Promise.resolve('ok'),
    });
    assert.deepStrictEqual(rwToolCustom.annotations, {
      title: 'Custom Write Title',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });

    const rwTool = defineTool({
      name: 'sample_write',
      description: 'Write sample',
      schema: z.object({}),
      readOnly: false,
      destructive: true,
      idempotent: false,
      handler: () => Promise.resolve('ok'),
    });
    assert.deepStrictEqual(rwTool.annotations, {
      title: 'Sample Write',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
  });

  void it('formatToolResult produces valid MCP text blocks for undefined and domain objects containing arbitrary content arrays', () => {
    assert.deepStrictEqual(formatToolResult(undefined), {
      content: [{ type: 'text', text: '' }],
    });

    const domainObject = { content: [{ foo: 1 }], id: 42 };
    const formatted = formatToolResult(domainObject);
    assert.strictEqual(formatted.content.length, 1);
    const formattedFirst = formatted.content[0];
    assert.ok(formattedFirst !== undefined);
    assert.strictEqual(formattedFirst.type, 'text');
    assert.deepStrictEqual(JSON.parse(formattedFirst.text), domainObject);

    const emptyContentDomain = { content: [] };
    const emptyFormattedFirst = formatToolResult(emptyContentDomain).content[0];
    assert.ok(emptyFormattedFirst !== undefined);
    assert.deepStrictEqual(
      JSON.parse(emptyFormattedFirst.text),
      emptyContentDomain,
    );

    const validMcp = { content: [{ type: 'text' as const, text: 'ok' }] };
    assert.strictEqual(formatToolResult(validMcp), validMcp);

    const validMcpWithMeta = {
      content: [{ type: 'text' as const, text: 'ok' }],
      structuredContent: { ok: true },
      isError: false,
    };
    assert.strictEqual(formatToolResult(validMcpWithMeta), validMcpWithMeta);

    assert.deepStrictEqual(formatToolResult('plain text'), {
      content: [{ type: 'text', text: 'plain text' }],
    });

    const invalidStructuredMcp = {
      content: [{ type: 'text' as const, text: 'ok' }],
      structuredContent: ['not-an-object'],
    };
    const wrappedInvalid = formatToolResult(invalidStructuredMcp);
    assert.notStrictEqual(wrappedInvalid, invalidStructuredMcp);
    const wrappedInvalidFirst = wrappedInvalid.content[0];
    assert.ok(wrappedInvalidFirst !== undefined);
    assert.deepStrictEqual(
      JSON.parse(wrappedInvalidFirst.text),
      invalidStructuredMcp,
    );

    const invalidIsErrorMcp = {
      content: [{ type: 'text' as const, text: 'ok' }],
      isError: 'yes',
    };
    const wrappedInvalidErr = formatToolResult(invalidIsErrorMcp);
    assert.notStrictEqual(wrappedInvalidErr, invalidIsErrorMcp);
  });

  void it('supports outputSchema, jsonToolResult, and structuredContent normalization with lazy caching', async () => {
    const outSchema = z.object({
      id: z.number(),
      createdAt: z.string(),
    });
    const inSchema = z.object({ id: z.number().optional() });
    assert.strictEqual(toJsonSchema(inSchema), toJsonSchema(inSchema));
    const firstConverted = toOutputJsonSchema(outSchema);
    const secondConverted = toOutputJsonSchema(outSchema);
    assert.strictEqual(firstConverted, secondConverted);
    assert.strictEqual(firstConverted['type'], 'object');

    assert.throws(
      () => toOutputJsonSchema(z.array(z.string())),
      /object-rooted JSON Schema/,
    );
    assert.throws(
      () => toOutputJsonSchema(z.string()),
      /object-rooted JSON Schema/,
    );

    const createdAt = new Date('2026-12-12T12:00:00.000Z');
    const structuredOnly = jsonToolResult({
      id: 7,
      createdAt,
      omitted: undefined,
    });
    assert.deepStrictEqual(structuredOnly.structuredContent, {
      id: 7,
      createdAt: '2026-12-12T12:00:00.000Z',
    });
    const structuredOnlyFirst = structuredOnly.content[0];
    assert.ok(structuredOnlyFirst !== undefined);
    assert.deepStrictEqual(
      JSON.parse(structuredOnlyFirst.text),
      structuredOnly.structuredContent,
    );

    const withLegacyArrayText = jsonToolResult(
      { items: [{ id: 1 }], count: 1 },
      [{ id: 1 }],
    );
    const legacyFirst = withLegacyArrayText.content[0];
    assert.ok(legacyFirst !== undefined);
    assert.deepStrictEqual(JSON.parse(legacyFirst.text), [{ id: 1 }]);
    assert.deepStrictEqual(withLegacyArrayText.structuredContent, {
      items: [{ id: 1 }],
      count: 1,
    });

    assert.throws(
      () =>
        jsonToolResult({
          toJSON: () => [1, 2, 3],
        }),
      /must serialize to a JSON object/,
    );
    assert.throws(
      () =>
        jsonToolResult({
          toJSON: () => undefined,
        }),
      /must serialize to a JSON object/,
    );

    const nonJsonObjText = jsonToolResult({ ok: true }, () => 'ignored');
    assert.strictEqual(nonJsonObjText.content[0]?.text, '');

    const verbatimText = textToolResult(
      { wikiId: 'w1', pagePath: '/Home', content: '# Hello\nWorld' },
      '# Hello\nWorld',
    );
    assert.strictEqual(verbatimText.content[0]?.text, '# Hello\nWorld');
    assert.deepStrictEqual(verbatimText.structuredContent, {
      wikiId: 'w1',
      pagePath: '/Home',
      content: '# Hello\nWorld',
    });

    // formatToolResult with includeStructuredContent handles non-object toJSON safely
    const arrayToJson = formatToolResult(
      { toJSON: () => [1, 2] },
      { includeStructuredContent: true },
    );
    assert.strictEqual(arrayToJson.structuredContent, undefined);
    assert.strictEqual(arrayToJson.content[0]?.text, '[\n  1,\n  2\n]');

    const undefinedToJson = formatToolResult(
      { toJSON: () => undefined },
      { includeStructuredContent: true },
    );
    assert.strictEqual(undefinedToJson.structuredContent, undefined);
    assert.strictEqual(undefinedToJson.content[0]?.text, '');

    const structuredTool = defineTool({
      name: 'sample_structured',
      description: 'Return structured object',
      schema: z.object({ id: z.number() }),
      outputSchema: outSchema,
      readOnly: true,
      handler: (_ctx, input) => Promise.resolve({ id: input.id, createdAt }),
    });
    assert.strictEqual(structuredTool.outputSchema, outSchema);
    const def1 = structuredTool.toDefinition();
    const def2 = structuredTool.toDefinition();
    assert.strictEqual(def1, def2);
    assert.strictEqual(def1.outputSchema?.['type'], 'object');

    const execResult = await structuredTool.execute(
      {} as Parameters<typeof structuredTool.execute>[0],
      { id: 42 },
    );
    assert.deepStrictEqual(execResult.structuredContent, {
      id: 42,
      createdAt: '2026-12-12T12:00:00.000Z',
    });
    const execFirst = execResult.content[0];
    assert.ok(execFirst !== undefined);
    assert.deepStrictEqual(
      JSON.parse(execFirst.text),
      execResult.structuredContent,
    );

    const defaultArgsTool = defineTool({
      name: 'sample_default_args',
      description: 'Execute with undefined rawArgs',
      schema: z.object({}),
      readOnly: true,
      handler: () => Promise.resolve('done'),
    });
    assert.strictEqual(defaultArgsTool.toDefinition().outputSchema, undefined);
    const defaultArgsRes = await defaultArgsTool.execute(
      {} as Parameters<typeof defaultArgsTool.execute>[0],
      undefined,
    );
    assert.deepStrictEqual(defaultArgsRes, {
      content: [{ type: 'text', text: 'done' }],
    });
  });

  void it('matches JSON.parse(JSON.stringify) oracle across primitives, Date/toJSON, NaN/Infinity, arrays, __proto__, and BigInt', () => {
    const withProto: Record<string, unknown> = {
      str: 'hello',
      num: 42,
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      negInf: Number.NEGATIVE_INFINITY,
      bool: true,
      nil: null,
      undef: undefined,
      fn: () => 1,
      sym: Symbol('s'),
      when: new Date('2026-01-02T03:04:05.000Z'),
      custom: {
        toJSON() {
          return { nested: [1, undefined, () => 2, Symbol('x'), Number.NaN] };
        },
      },
      arr: [1, 'two', undefined, Number.POSITIVE_INFINITY, { ok: true }],
    };
    Object.defineProperty(withProto, '__proto__', {
      value: { polluted: false },
      enumerable: true,
      writable: true,
      configurable: true,
    });

    const serialized = JSON.stringify(withProto);
    const oracle = JSON.parse(serialized) as Record<string, unknown>;
    const formatted = formatToolResult(withProto, {
      includeStructuredContent: true,
    });
    assert.deepStrictEqual(formatted.structuredContent, oracle);
    assert.strictEqual(
      Object.getPrototypeOf(formatted.structuredContent),
      Object.prototype,
    );
    assert.deepStrictEqual(
      Object.getOwnPropertyDescriptor(formatted.structuredContent, '__proto__')
        ?.value,
      { polluted: false },
    );

    const jsonRes = jsonToolResult(withProto);
    assert.deepStrictEqual(jsonRes.structuredContent, oracle);

    assert.throws(
      () => jsonToolResult({ big: 10n }),
      /Do not know how to serialize a BigInt/,
    );
  });

  void it('matches JSON.stringify on toJSON() returning this, primitives, nested objects, shared DAGs, and rejects circular references', () => {
    const selfToJson = {
      a: 1,
      nested: { ok: true },
      toJSON() {
        return this;
      },
    };
    const primitiveToJson = {
      toJSON() {
        return 'serialized-primitive';
      },
    };
    const sharedLeaf = { id: 7, tag: 'shared' };
    const dagPayload: Record<string, unknown> = {
      selfRef: selfToJson,
      prim: primitiveToJson,
      first: sharedLeaf,
      second: sharedLeaf,
      arr: [sharedLeaf, sharedLeaf],
    };

    const serializedDag = JSON.stringify(dagPayload);
    const oracle = JSON.parse(serializedDag) as Record<string, unknown>;
    assert.deepStrictEqual(
      jsonToolResult(dagPayload).structuredContent,
      oracle,
    );
    assert.deepStrictEqual(
      formatToolResult(dagPayload, { includeStructuredContent: true })
        .structuredContent,
      oracle,
    );

    // Top-level object whose toJSON() returns this
    const topLevelSelf: Record<string, unknown> = {
      x: 42,
      toJSON() {
        return this;
      },
    };
    const serializedTopLevelSelf = JSON.stringify(topLevelSelf);
    assert.deepStrictEqual(
      jsonToolResult(topLevelSelf).structuredContent,
      JSON.parse(serializedTopLevelSelf),
    );

    // Circular object reference throws TypeError matching JSON.stringify
    const circularObj: Record<string, unknown> = { name: 'loop' };
    circularObj['self'] = circularObj;
    assert.throws(
      () => jsonToolResult(circularObj),
      (err: unknown) =>
        err instanceof TypeError &&
        /Converting circular structure to JSON/.test(err.message),
    );

    // Circular array reference throws TypeError matching JSON.stringify
    const circularArr: unknown[] = [1];
    circularArr.push(circularArr);
    assert.throws(
      () => jsonToolResult({ items: circularArr }),
      (err: unknown) =>
        err instanceof TypeError &&
        /Converting circular structure to JSON/.test(err.message),
    );
  });

  void it('accepts Azure DevOps nullable payloads in AJV outputSchema validation for pipelines, test-plans, and raw REST tools', () => {
    const registeredRegistry = getRegisteredToolRegistry();
    const byName = new Map(
      TOOLSET_NAMES.flatMap((ts) => registeredRegistry[ts]).map((tool) => [
        tool.name,
        tool,
      ]),
    );
    const ajvValidator = new AjvJsonSchemaValidator();

    const assertValidPayload = (
      toolName: string,
      payload: Record<string, unknown>,
    ) => {
      const tool = byName.get(toolName);
      assert.ok(tool !== undefined, `Missing tool ${toolName}`);
      const outputSchema = tool.toDefinition().outputSchema;
      assert.ok(
        outputSchema !== undefined,
        `Missing outputSchema on ${toolName}`,
      );
      const validate = ajvValidator.getValidator(outputSchema);
      const result = validate(payload);
      assert.strictEqual(
        result.valid,
        true,
        `${toolName} AJV validation failed: ${result.errorMessage ?? ''}`,
      );
    };

    // Bug 1: in-progress pipeline runs emit null result and finishedDate
    const inProgressRun = {
      id: 10,
      name: '20261212.1',
      state: 'inProgress',
      result: null,
      createdDate: '2026-12-12T00:00:00Z',
      finishedDate: null,
      url: null,
      pipeline: null,
      resources: null,
      artifacts: null,
    };
    assertValidPayload('get_pipeline_run', inProgressRun);
    assertValidPayload('trigger_pipeline', inProgressRun);

    // Bug 2: static and root test suites emit null parentSuite, queryString, requirementId
    const rootSuite = {
      id: 100,
      name: 'Root Suite',
      suiteType: 'staticTestSuite',
      plan: { id: 1, name: 'Release Plan' },
      parentSuite: null,
      queryString: null,
      requirementId: null,
      defaultConfigurations: null,
      url: null,
    };
    const staticSuite = {
      id: 101,
      name: 'Smoke Suite',
      suiteType: 2,
      plan: { id: 1, name: 'Release Plan' },
      parentSuite: { id: 100, name: 'Root Suite' },
      queryString: null,
      requirementId: null,
    };
    assertValidPayload('create_test_suite', staticSuite);
    assertValidPayload('list_test_suites', {
      suites: [rootSuite, staticSuite],
      value: [rootSuite, staticSuite],
      count: 2,
      continuationToken: null,
    });

    const testPlanWithNulls = {
      id: 1,
      name: 'Release Plan',
      description: null,
      state: null,
      areaPath: null,
      iteration: null,
      startDate: null,
      endDate: null,
      owner: null,
      rootSuite: null,
      url: null,
    };
    assertValidPayload('create_test_plan', testPlanWithNulls);
    assertValidPayload('list_test_plans', {
      plans: [testPlanWithNulls],
      count: 1,
      continuationToken: null,
    });

    // Systemic sweep: raw Azure DevOps C# null fields across toolsets
    assertValidPayload('get_project', {
      id: 'proj-1',
      name: 'Demo',
      description: null,
      url: null,
      state: null,
      revision: null,
      visibility: null,
      lastUpdateTime: null,
    });
    assertValidPayload('get_repository', {
      id: 'repo-1',
      name: 'empty-repo',
      defaultBranch: null,
      remoteUrl: null,
      webUrl: null,
      url: null,
      project: null,
      size: null,
      isDisabled: null,
    });
    assertValidPayload('list_pull_requests', {
      count: 1,
      hasMoreResults: false,
      value: [
        {
          pullRequestId: 7,
          title: 'Draft PR',
          description: null,
          status: 'active',
          sourceRefName: 'refs/heads/feat',
          targetRefName: 'refs/heads/main',
          createdBy: null,
          reviewers: null,
          repository: null,
          url: null,
          closedDate: null,
          completionOptions: null,
          mergeStatus: null,
          lastMergeCommit: null,
        },
      ],
    });
    assertValidPayload('get_work_item_comments', {
      totalCount: 1,
      count: 1,
      continuationToken: null,
      nextPage: null,
      url: null,
      comments: [
        {
          id: 5,
          text: 'Hello',
          renderedText: null,
          createdBy: { id: 'u1', displayName: null, uniqueName: null },
          modifiedBy: null,
          modifiedDate: null,
          isDeleted: null,
        },
      ],
    });
    assertValidPayload('get_wikis', {
      count: 1,
      items: [
        {
          id: 'wiki-1',
          name: 'Demo.wiki',
          type: 'projectWiki',
          mappedPath: null,
          remoteUrl: null,
          url: null,
        },
      ],
    });
    assertValidPayload('search_code', {
      count: 0,
      results: [],
      infoCode: null,
      facets: null,
    });
    assertValidPayload('list_iterations', {
      id: 1,
      name: 'Sprint 1',
      attributes: null,
      children: null,
      hasChildren: null,
    });
    assertValidPayload('get_team_settings', {
      backlogIteration: null,
      defaultIteration: null,
      workingDays: null,
      bugsBehavior: null,
      areaPaths: null,
    });
  });
});
