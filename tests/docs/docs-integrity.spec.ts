import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { SELF_DOCUMENTING_ENV_VARS } from '../../src/cli/env-template.ts';
import { PAT_SCOPE_AREAS } from '../../src/cli/pat-scopes.ts';
import { getRegisteredToolRegistry } from '../../src/server.ts';
import { AuthenticationMethod } from '../../src/shared/auth/auth-factory.ts';
import { ADO_EVENT_RESOURCE_TEMPLATES } from '../../src/shared/events/event-uri.ts';
import { ADO_RESOURCE_TEMPLATES } from '../../src/shared/resources/ado-resource-uri.ts';

const REPO_ROOT = process.cwd();

const TOOLSET_DOC_FILES: Record<string, string> = {
  users: 'docs/tools/user-tools.md',
  organizations: 'docs/tools/organizations.md',
  projects: 'docs/tools/projects.md',
  repositories: 'docs/tools/repositories.md',
  'work-items': 'docs/tools/work-items.md',
  search: 'docs/tools/search.md',
  'pull-requests': 'docs/tools/pull-requests.md',
  pipelines: 'docs/tools/pipelines.md',
  wikis: 'docs/tools/wiki.md',
  'test-plans': 'docs/tools/test-plans.md',
  work: 'docs/tools/work.md',
  analytics: 'docs/tools/analytics.md',
  events: 'docs/tools/events.md',
};

const ROOT_MANAGED_DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'ROADMAP.md',
  'AGENTS.md',
  'llms.txt',
  '.github/copilot-instructions.md',
  '.github/pull_request_template.md',
];

const REMOVED_LEGACY_DOCS = [
  'docs/azure-identity-authentication.md',
  'docs/testing/setup.md',
];

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function walkMarkdownFiles(dirRel: string): string[] {
  const absDir = path.join(REPO_ROOT, dirRel);
  if (!fs.existsSync(absDir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = path.posix.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkMarkdownFiles(rel));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(rel);
    }
  }
  return results.sort();
}

function getManagedDocFiles(): string[] {
  const docsFiles = walkMarkdownFiles('docs');
  const existingRoots = ROOT_MANAGED_DOCS.filter((p) =>
    fs.existsSync(path.join(REPO_ROOT, p)),
  );
  return [...existingRoots, ...docsFiles];
}

function slugifyGitHubHeading(headingText: string): string {
  return headingText
    .trim()
    .toLowerCase()
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*~]/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
}

function extractHeadingSlugs(markdown: string): Set<string> {
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  let inFence = false;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    const match = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (!match || match[1] === undefined) {
      continue;
    }
    const base = slugifyGitHubHeading(match[1]);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

function extractMarkdownLinks(
  markdown: string,
): Array<{ line: number; text: string; target: string }> {
  const links: Array<{ line: number; text: string; target: string }> = [];
  let inFence = false;
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (rawLine === undefined) {
      continue;
    }
    if (/^\s*```/.test(rawLine)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    // Match inline code spans first so code examples containing `[a](b)` are skipped,
    // while markdown links with code-formatted labels such as `[`get_me`](./user-tools.md#get_me)` are preserved.
    const tokenRegex =
      /`[^`]*`|(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(rawLine)) !== null) {
      if (match[1] !== undefined && match[2] !== undefined) {
        links.push({ line: i + 1, text: match[1], target: match[2] });
      }
    }
  }
  return links;
}

function stripInlineCode(line: string): string {
  return line.replace(/`[^`]*`/g, '');
}

function stripMarkdownFormattingForWordCount(line: string): string {
  return line
    .replace(/`[^`]*`/g, 'CODE')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~]/g, '')
    .trim();
}

function collectRuntimeEnvVarsFromSource(): string[] {
  const files = [
    'src/index.ts',
    'src/shared/config/runtime-options.ts',
    'src/shared/config/tool-filter.ts',
    'src/shared/auth/entra-obo.ts',
    'src/shared/logging.ts',
  ];
  const vars = new Set<string>();
  const pattern =
    /\b(?:env|process\.env)\.((?:AZURE_DEVOPS_[A-Z0-9_]+)|LOG_LEVEL)\b/g;
  for (const file of files) {
    const text = readRepoFile(file);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      if (match[1] !== undefined) {
        vars.add(match[1]);
      }
    }
  }
  // Standard @azure/identity service principal env vars supported by azure-identity
  vars.add('AZURE_TENANT_ID');
  vars.add('AZURE_CLIENT_ID');
  vars.add('AZURE_CLIENT_SECRET');
  return [...vars].sort();
}

function collectRuntimeCliFlagsFromSource(): string[] {
  const runtimeSrc = readRepoFile('src/shared/config/runtime-options.ts');
  const filterSrc = readRepoFile('src/shared/config/tool-filter.ts');
  const flags = new Set<string>();

  for (const match of runtimeSrc.matchAll(/case\s+'(--[a-z0-9-]+)':/g)) {
    if (match[1] !== undefined) {
      flags.add(match[1]);
    }
  }
  for (const match of filterSrc.matchAll(/case\s+'(--[a-z0-9-]+)':/g)) {
    if (match[1] !== undefined) {
      flags.add(match[1]);
    }
  }
  return [...flags].sort();
}

interface JsonSchemaNode {
  readonly description?: string;
  readonly enum?: readonly unknown[];
  readonly items?: JsonSchemaNode;
  readonly anyOf?: readonly JsonSchemaNode[];
  readonly oneOf?: readonly JsonSchemaNode[];
  readonly properties?: Readonly<Record<string, JsonSchemaNode>>;
}

function collectStringEnums(
  node: JsonSchemaNode | undefined,
  out: Set<string> = new Set(),
  includeProperties = true,
): Set<string> {
  if (!node || typeof node !== 'object') {
    return out;
  }
  if (Array.isArray(node.enum)) {
    for (const val of node.enum) {
      if (typeof val === 'string') {
        out.add(val);
      }
    }
  }
  if (node.items) {
    collectStringEnums(node.items, out, includeProperties);
  }
  if (Array.isArray(node.anyOf)) {
    for (const branch of node.anyOf) {
      collectStringEnums(branch, out, includeProperties);
    }
  }
  if (Array.isArray(node.oneOf)) {
    for (const branch of node.oneOf) {
      collectStringEnums(branch, out, includeProperties);
    }
  }
  if (includeProperties && node.properties) {
    for (const child of Object.values(node.properties)) {
      collectStringEnums(child, out, includeProperties);
    }
  }
  return out;
}

function countGfmTableCells(line: string): number {
  let content = line.trim();
  if (content.startsWith('|')) {
    content = content.slice(1);
  }
  if (content.endsWith('|') && !/(?:^|[^\\])(?:\\\\)*\\\|$/.test(content)) {
    content = content.slice(0, -1);
  }
  let count = 1;
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === '\\') {
      i += 1;
      continue;
    }
    if (content[i] === '|') {
      count += 1;
    }
  }
  return count;
}

function extractYamlJobBlock(workflowYaml: string, jobName: string): string {
  const lines = workflowYaml.split(/\r?\n/);
  const startIdx = lines.indexOf(`  ${jobName}:`);
  if (startIdx === -1) {
    return '';
  }
  const startLine = lines[startIdx];
  if (startLine === undefined) {
    return '';
  }
  const block: string[] = [startLine];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined || /^ {2}[a-zA-Z0-9_-]+:\s*$/.test(line)) {
      break;
    }
    block.push(line);
  }
  return block.join('\n');
}

function extractToolSections(markdown: string): Map<string, string> {
  const sections = new Map<string, string>();
  const lines = markdown.split(/\r?\n/);
  let currentTool: string | null = null;
  let buffer: string[] = [];
  let inFence = false;

  const flush = (): void => {
    if (currentTool !== null) {
      sections.set(currentTool, buffer.join('\n'));
    }
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
    }
    if (!inFence) {
      const h3 = /^###\s+`([a-z0-9_]+)`\s*$/.exec(line.trim());
      if (h3 && h3[1] !== undefined) {
        flush();
        currentTool = h3[1];
        buffer = [line];
        continue;
      }
      if (/^##\s+/.test(line.trim()) && currentTool !== null) {
        flush();
        currentTool = null;
        buffer = [];
        continue;
      }
    }
    if (currentTool !== null) {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

void describe('Documentation Integrity Suite', () => {
  void describe('Tool registry, schema, and resource parity', () => {
    const registry = getRegisteredToolRegistry();
    const toolsets = Object.keys(registry);
    const allTools = Object.values(registry).flat();

    void it('maps every registered toolset to an existing docs/tools file [TOOL-03]', () => {
      for (const toolset of toolsets) {
        const docRel = TOOLSET_DOC_FILES[toolset];
        assert.ok(docRel, `No doc mapping defined for toolset '${toolset}'`);
        assert.ok(
          fs.existsSync(path.join(REPO_ROOT, docRel)),
          `Missing toolset documentation file: ${docRel}`,
        );
      }
    });

    void it('links every registered tool in docs/tools/README.md with accurate read-only/write badge [TOOL-01, TOOL-04]', () => {
      const indexDoc = readRepoFile('docs/tools/README.md');
      assert.ok(
        indexDoc.includes(`${allTools.length} tools`),
        `docs/tools/README.md must report ${allTools.length} tools`,
      );
      assert.ok(
        indexDoc.includes(`${toolsets.length} toolsets`),
        `docs/tools/README.md must report ${toolsets.length} toolsets`,
      );

      const missing: string[] = [];
      for (const [toolset, tools] of Object.entries(registry)) {
        const docRel = TOOLSET_DOC_FILES[toolset];
        assert.ok(docRel, `No doc mapping defined for toolset '${toolset}'`);
        const fileName = path.posix.basename(docRel);
        for (const tool of tools) {
          const linkPattern = `[\`${tool.name}\`](./${fileName}#${tool.name})`;
          if (!indexDoc.includes(linkPattern)) {
            missing.push(`${tool.name} (expected link ${linkPattern})`);
            continue;
          }
          const line = indexDoc
            .split(/\r?\n/)
            .find((l) => l.includes(linkPattern));
          const expectedBadge = tool.readOnly ? 'read-only' : 'write';
          if (!line || !line.includes(expectedBadge)) {
            missing.push(
              `${tool.name} (expected '${expectedBadge}' badge on index line)`,
            );
          }
        }
      }
      assert.deepEqual(
        missing,
        [],
        `docs/tools/README.md parity gaps:\n${missing.join('\n')}`,
      );
    });

    void it('documents every tool, parameter, and string enum across all registered tools [TOOL-02, TOOL-05, TOOL-06]', () => {
      const errors: string[] = [];
      for (const [toolset, tools] of Object.entries(registry)) {
        const docRel = TOOLSET_DOC_FILES[toolset];
        assert.ok(docRel, `No doc mapping defined for toolset '${toolset}'`);
        const content = readRepoFile(docRel);
        const sections = extractToolSections(content);

        for (const tool of tools) {
          const section = sections.get(tool.name);
          if (!section) {
            errors.push(`${docRel}: missing section '### \`${tool.name}\`'`);
            continue;
          }
          const definition = tool.toDefinition();
          const schema = definition.inputSchema as {
            properties?: Record<string, JsonSchemaNode>;
          };
          const props = schema.properties ?? {};
          for (const [paramName, propSchema] of Object.entries(props)) {
            if (!section.includes(`\`${paramName}\``)) {
              errors.push(
                `${docRel} (${tool.name}): missing parameter \`${paramName}\``,
              );
            }
            for (const val of collectStringEnums(propSchema)) {
              if (
                !section.includes(`\`${val}\``) &&
                !section.includes(`"${val}"`)
              ) {
                errors.push(
                  `${docRel} (${tool.name}): missing enum value \`${val}\` on parameter \`${paramName}\``,
                );
              }
            }
          }
        }
      }
      assert.deepEqual(
        errors,
        [],
        `Tool detail parity gaps:\n${errors.join('\n')}`,
      );
    });

    void it('marks projectId as Conditional or Yes in tool docs whenever handlers call ctx.resolveProjectId [TOOL-07]', () => {
      const errors: string[] = [];
      for (const [toolset, docRel] of Object.entries(TOOLSET_DOC_FILES)) {
        const featureModuleRel = `src/features/${toolset}/feature-module.ts`;
        const indexRel = `src/features/${toolset}/index.ts`;
        const src = fs.existsSync(path.join(REPO_ROOT, featureModuleRel))
          ? readRepoFile(featureModuleRel)
          : readRepoFile(indexRel);
        const sections = extractToolSections(readRepoFile(docRel));
        const blocks = src.split(/defineTool\(\{/).slice(1);

        for (const block of blocks) {
          const nameMatch = /name:\s*'([^']+)'/.exec(block);
          if (
            !nameMatch ||
            nameMatch[1] === undefined ||
            !block.includes('ctx.resolveProjectId(')
          ) {
            continue;
          }
          const toolName = nameMatch[1];
          const section = sections.get(toolName);
          if (!section) {
            continue;
          }
          const projRow = /\|\s*`projectId`\s*\|[^|]+\|\s*([^|]+?)\s*\|/.exec(
            section,
          );
          const requiredValue = projRow?.[1]?.trim();
          if (requiredValue !== 'Conditional' && requiredValue !== 'Yes') {
            errors.push(
              `${docRel} (${toolName}): handler calls ctx.resolveProjectId() but projectId Required column is '${requiredValue ?? 'missing'}' (expected 'Conditional' or 'Yes')`,
            );
          }
        }
      }
      assert.deepEqual(
        errors,
        [],
        `Tool projectId Required parity gaps:\n${errors.join('\n')}`,
      );
    });

    void it('ensures every registered tool has an imperative, clean description, explicit annotations, and enum option docs [TOOL-17, TOOL-18, TOOL-19]', () => {
      const errors: string[] = [];
      const thirdPersonStart =
        /^(?:Displays|Lists|Gets|Creates|Updates|Deletes|Returns|Fetches|Searches|Triggers|Retrieves|Adds|Removes)\b/;
      const runtimeBannedPatterns: Array<{ re: RegExp; label: string }> = [
        { re: /\bon-prem\b/i, label: 'shorthand "on-prem"' },
        { re: /\u2014|\s\u2013\s/, label: 'em dash or spaced en dash' },
        { re: /;/, label: 'semicolon in tool description' },
        { re: /\b(?:e\.g\.|i\.e\.)/i, label: 'Latin abbreviation' },
        {
          re: /\bserver\s*7\.[1-9]/i,
          label: 'unsupported "Server 7.1+" version (Server max GA is 7.0)',
        },
      ];
      for (const tool of allTools) {
        if (!tool.description || tool.description.trim().length < 10) {
          errors.push(`${tool.name}: description is empty or too short`);
        } else {
          if (thirdPersonStart.test(tool.description.trim())) {
            errors.push(
              `${tool.name}: description starts with third-person verb instead of imperative mood`,
            );
          }
          for (const rule of runtimeBannedPatterns) {
            if (rule.re.test(tool.description)) {
              errors.push(
                `${tool.name}: runtime description contains ${rule.label}`,
              );
            }
          }
        }
        if (
          !tool.annotations ||
          typeof tool.annotations.readOnlyHint !== 'boolean'
        ) {
          errors.push(
            `${tool.name}: missing explicit annotations.readOnlyHint`,
          );
        }

        const definition = tool.toDefinition();
        const schema = definition.inputSchema as JsonSchemaNode;
        const walkSchemaDescriptions = (
          node: JsonSchemaNode | undefined,
          fieldPath: string,
        ): void => {
          if (!node || typeof node !== 'object') {
            return;
          }
          if (typeof node.description === 'string') {
            const label = fieldPath ? `${tool.name}.${fieldPath}` : tool.name;
            if (/\bon-prem\b/i.test(node.description)) {
              errors.push(
                `${label}: parameter description contains shorthand "on-prem"`,
              );
            }
            if (/\u2014|\s\u2013\s/.test(node.description)) {
              errors.push(
                `${label}: parameter description contains em dash or spaced en dash`,
              );
            }
            if (/;/.test(node.description)) {
              errors.push(
                `${label}: parameter description contains semicolon [TOOL-19]`,
              );
            }
            if (/\b(?:e\.g\.|i\.e\.|etc\.|vs\.?)\b/i.test(node.description)) {
              errors.push(
                `${label}: parameter description contains Latin abbreviation [TOOL-19]`,
              );
            }
            if (/\bserver\s*7\.[1-9]/i.test(node.description)) {
              errors.push(
                `${label}: parameter description cites unsupported "Server 7.1+" (Server max GA is 7.0) [TOOL-19]`,
              );
            }
          }
          if (node.properties) {
            for (const [childName, childSchema] of Object.entries(
              node.properties,
            )) {
              walkSchemaDescriptions(
                childSchema,
                fieldPath ? `${fieldPath}.${childName}` : childName,
              );
            }
          }
          if (node.items) {
            walkSchemaDescriptions(node.items, `${fieldPath}[]`);
          }
          for (const branch of [...(node.anyOf ?? []), ...(node.oneOf ?? [])]) {
            walkSchemaDescriptions(branch, fieldPath);
          }
        };
        walkSchemaDescriptions(schema, '');

        const props = schema.properties ?? {};
        for (const [paramName, propSchema] of Object.entries(props)) {
          const pdesc = propSchema.description ?? '';
          if (
            (paramName === 'sourceRefName' ||
              paramName === 'targetRefName' ||
              paramName === 'branchName') &&
            !pdesc.includes('refs/heads/')
          ) {
            errors.push(
              `${tool.name}.${paramName}: branch parameter .describe() must specify refs/heads/ format [TOOL-19]`,
            );
          }
          const directEnums = collectStringEnums(propSchema, new Set(), false);
          for (const val of directEnums) {
            if (!pdesc.includes(val)) {
              errors.push(
                `${tool.name}.${paramName}: Zod enum value "${val}" missing from parameter .describe() text [TOOL-19]`,
              );
            }
          }
        }
      }
      assert.deepEqual(errors, [], errors.join('\n'));
    });

    void it('enforces a uniform five-part layout and imperative summaries across all 13 toolset docs [TOOL-11, LANG-04]', () => {
      const errors: string[] = [];
      const thirdPersonStart =
        /^(?:Lists|Gets|Retrieves|Fetches|Executes|Compiles|Polls|Creates|Updates|Deletes|Returns|Displays|Searches|Triggers|Adds|Removes)\b/;

      for (const [toolset, tools] of Object.entries(registry)) {
        const docRel = TOOLSET_DOC_FILES[toolset];
        assert.ok(docRel, `No doc mapping defined for toolset '${toolset}'`);
        const sections = extractToolSections(readRepoFile(docRel));

        for (const tool of tools) {
          const section = sections.get(tool.name);
          if (!section) {
            continue;
          }
          const bodyLines = section.split(/\r?\n/).slice(1);
          const firstSummary = bodyLines.find((l) => l.trim().length > 0) ?? '';
          if (thirdPersonStart.test(firstSummary.trim())) {
            errors.push(
              `${docRel} (${tool.name}): summary starts with third-person verb instead of imperative mood`,
            );
          }
          if (!section.includes('- **Access**:')) {
            errors.push(`${docRel} (${tool.name}): missing "- **Access**:"`);
          }
          if (!section.includes('- **Compatibility**:')) {
            errors.push(
              `${docRel} (${tool.name}): missing "- **Compatibility**:"`,
            );
          }
          if (!section.includes('**Parameters**')) {
            errors.push(`${docRel} (${tool.name}): missing "**Parameters**"`);
          }
          if (
            !section.includes('| Parameter | Type | Required | Description |')
          ) {
            errors.push(
              `${docRel} (${tool.name}): must use 4-column parameter table "| Parameter | Type | Required | Description |"`,
            );
          }
          if (!section.includes('**Response**')) {
            errors.push(`${docRel} (${tool.name}): missing "**Response**"`);
          }
          if (!section.includes('**Error Cases**')) {
            errors.push(`${docRel} (${tool.name}): missing "**Error Cases**"`);
          }
          if (!section.includes('**Example**')) {
            errors.push(`${docRel} (${tool.name}): missing "**Example**"`);
          }
          if (
            section.includes('**Access and Compatibility**') ||
            section.includes('**Error Handling**') ||
            section.includes('**Example Arguments**')
          ) {
            errors.push(
              `${docRel} (${tool.name}): uses legacy section heading instead of uniform TOOL-11 template`,
            );
          }
        }
      }
      assert.deepEqual(errors, [], errors.join('\n'));
    });

    void it('documents Spotlighting wrapper link in docs/tools/README.md [TOOL-20]', () => {
      const indexDoc = readRepoFile('docs/tools/README.md');
      assert.ok(
        indexDoc.includes('Spotlighting') &&
          indexDoc.includes(
            '../configuration.md#prompt-injection-spotlighting-format',
          ),
        'docs/tools/README.md must summarize Spotlighting and link to ../configuration.md#prompt-injection-spotlighting-format',
      );
    });

    void it('documents 100% of ADO_RESOURCE_TEMPLATES and ADO_EVENT_RESOURCE_TEMPLATES in docs/tools/resources.md [TOOL-14]', () => {
      const resourcesDoc = readRepoFile('docs/tools/resources.md');
      const allTemplates = [
        ...ADO_RESOURCE_TEMPLATES,
        ...ADO_EVENT_RESOURCE_TEMPLATES,
      ];
      const missing: string[] = [];
      for (const template of allTemplates) {
        if (!resourcesDoc.includes(template.uriTemplate)) {
          missing.push(template.uriTemplate);
        }
      }
      assert.deepEqual(
        missing,
        [],
        `docs/tools/resources.md missing templates:\n${missing.join('\n')}`,
      );
    });

    void it('documents Azure DevOps Server collection override on organizationId and matches GUID/UUID hints in Zod [TOOL-09, TOOL-19]', () => {
      const errors: string[] = [];
      for (const [toolset, tools] of Object.entries(registry)) {
        const docRel = TOOLSET_DOC_FILES[toolset];
        assert.ok(docRel, `No doc mapping defined for toolset '${toolset}'`);
        const sections = extractToolSections(readRepoFile(docRel));

        for (const tool of tools) {
          const section = sections.get(tool.name);
          if (!section) {
            continue;
          }
          const lines = section.split(/\r?\n/);
          const orgRow = lines.find((line) =>
            /^\|\s*`organizationId`\s*\|/.test(line.trim()),
          );
          if (orgRow) {
            if (/override on Azure DevOps Services/i.test(orgRow)) {
              errors.push(
                `${docRel} (${tool.name}): organizationId row claims Services-only override instead of organization or Server collection [TOOL-09]`,
              );
            }
            if (!/\bcollection\b/i.test(orgRow)) {
              errors.push(
                `${docRel} (${tool.name}): organizationId row must mention Azure DevOps Server collection override [TOOL-09]`,
              );
            }
          }

          const definition = tool.toDefinition();
          const schema = definition.inputSchema as {
            properties?: Record<string, JsonSchemaNode>;
          };
          const props = schema.properties ?? {};
          for (const [paramName, propSchema] of Object.entries(props)) {
            const row = lines.find((line) =>
              line.trim().startsWith(`| \`${paramName}\` |`),
            );
            const pdesc = propSchema.description ?? '';
            if (paramName === 'organizationId' && !/collection/i.test(pdesc)) {
              errors.push(
                `${tool.name}.organizationId: Zod .describe() must mention Azure DevOps Server collection override [TOOL-19]`,
              );
            }
            if (
              row &&
              /\b(?:GUID|UUID)\b/i.test(row) &&
              !/\b(?:GUID|UUID)\b/i.test(pdesc)
            ) {
              errors.push(
                `${tool.name}.${paramName}: documented as GUID/UUID in ${docRel} but Zod .describe() omits GUID/UUID format [TOOL-19]`,
              );
            }
          }
        }
      }
      assert.deepEqual(errors, [], errors.join('\n'));
    });
  });

  void describe('Configuration, CLI flag, auth method, and package parity', () => {
    void it('documents 100% of runtime env vars in docs/configuration.md and SELF_DOCUMENTING_ENV_VARS [USER-10]', () => {
      const configDoc = readRepoFile('docs/configuration.md');
      const envVars = collectRuntimeEnvVarsFromSource();
      const missing = envVars.filter((v) => !configDoc.includes(`\`${v}\``));
      assert.deepEqual(
        missing,
        [],
        `docs/configuration.md missing environment variables:\n${missing.join('\n')}`,
      );

      const templateSet = new Set(SELF_DOCUMENTING_ENV_VARS);
      const missingFromTemplate = envVars.filter((v) => !templateSet.has(v));
      assert.deepEqual(
        missingFromTemplate,
        [],
        `src/cli/env-template.ts SELF_DOCUMENTING_ENV_VARS missing runtime variables:\n${missingFromTemplate.join('\n')}`,
      );
    });

    void it('documents 100% of CLI flags in docs/configuration.md and runtime unknown-flag error [USER-11]', () => {
      const configDoc = readRepoFile('docs/configuration.md');
      const runtimeSrc = readRepoFile('src/shared/config/runtime-options.ts');
      const unknownFlagMatch =
        /Unknown flag '[^']+'\.\s+Supported flags:\s+([^`]+)/.exec(runtimeSrc);
      assert.ok(
        unknownFlagMatch,
        'Could not find Supported flags error string',
      );
      const unknownFlagText = unknownFlagMatch[1];
      assert.ok(unknownFlagText !== undefined);

      const flags = collectRuntimeCliFlagsFromSource();
      const missingDoc = flags.filter((f) => !configDoc.includes(`\`${f}\``));
      const missingErr = flags.filter((f) => !unknownFlagText.includes(f));

      assert.deepEqual(
        missingDoc,
        [],
        `docs/configuration.md missing CLI flags:\n${missingDoc.join('\n')}`,
      );
      assert.deepEqual(
        missingErr,
        [],
        `runtime-options.ts unknown-flag error missing CLI flags:\n${missingErr.join('\n')}`,
      );
    });

    void it('lists all four authentication methods in README.md, docs/authentication.md, and .env.example [USER-13, USER-14]', () => {
      const authMethods = Object.values(AuthenticationMethod);
      for (const rel of [
        'README.md',
        'docs/authentication.md',
        '.env.example',
      ]) {
        const text = readRepoFile(rel);
        for (const method of authMethods) {
          assert.ok(
            text.includes(method),
            `${rel} must document authentication method '${method}'`,
          );
        }
      }
      const envExample = readRepoFile('.env.example');
      assert.ok(
        envExample.includes(
          'The values below this line do not need to be changed',
        ),
        '.env.example must contain the required-versus-optional divider',
      );
      const activeAzureIdentity =
        /^AZURE_DEVOPS_AUTH_METHOD=azure-identity\s*$/m.test(envExample);
      const activePat = /^AZURE_DEVOPS_PAT=/m.test(envExample);
      assert.equal(
        activeAzureIdentity && activePat,
        false,
        '.env.example must not leave AZURE_DEVOPS_PAT uncommented when AZURE_DEVOPS_AUTH_METHOD=azure-identity is active',
      );
    });

    void it('matches package.json name, engines.node, and npm scripts across managed docs [USER-04, DEV-01]', () => {
      const pkg = JSON.parse(readRepoFile('package.json')) as {
        name: string;
        engines: { node: string };
        scripts: Record<string, string>;
      };
      const readme = readRepoFile('README.md');
      assert.ok(
        readme.includes(pkg.name),
        `README.md must mention ${pkg.name}`,
      );
      assert.ok(
        readme.includes(pkg.engines.node),
        `README.md must mention Node ${pkg.engines.node}`,
      );

      const badScripts: string[] = [];
      for (const docRel of getManagedDocFiles()) {
        const content = readRepoFile(docRel);
        for (const match of content.matchAll(/\bnpm run ([a-zA-Z0-9:_-]+)/g)) {
          const scriptName = match[1];
          if (scriptName !== undefined && !(scriptName in pkg.scripts)) {
            badScripts.push(
              `${docRel}: unknown script 'npm run ${scriptName}'`,
            );
          }
        }
      }
      assert.deepEqual(badScripts, [], badScripts.join('\n'));
    });

    void it('enforces CI docs job, build gate, and lint-staged wiring [DEV-18, DEV-19, DEV-20]', () => {
      const workflow = readRepoFile('.github/workflows/main.yml');
      const docsJob = extractYamlJobBlock(workflow, 'docs');
      assert.ok(
        docsJob.length > 0,
        '.github/workflows/main.yml must define a docs job',
      );
      assert.ok(
        !/^\s{4}if:/m.test(docsJob),
        '.github/workflows/main.yml docs job must run unconditionally on every pull request [DEV-18]',
      );
      assert.ok(
        docsJob.includes('npm run docs:check'),
        '.github/workflows/main.yml docs job must run npm run docs:check [DEV-18]',
      );

      const buildJob = extractYamlJobBlock(workflow, 'build');
      assert.ok(
        buildJob.length > 0,
        '.github/workflows/main.yml must define a build job',
      );
      assert.match(
        buildJob,
        /needs:\s*\[[^\]]*\bdocs\b[^\]]*\]/,
        '.github/workflows/main.yml build job must depend on docs [DEV-19]',
      );
      assert.ok(
        buildJob.includes('needs.docs.result'),
        '.github/workflows/main.yml build job must gate on needs.docs.result [DEV-19]',
      );

      const pkg = JSON.parse(readRepoFile('package.json')) as {
        'lint-staged'?: Record<string, string[]>;
      };
      const lintStaged = pkg['lint-staged'] ?? {};
      for (const glob of ['*.md', 'llms.txt', '.env.example']) {
        const commands = lintStaged[glob];
        assert.ok(
          Array.isArray(commands) && commands.length > 0,
          `package.json lint-staged must include '${glob}' [DEV-20]`,
        );
        const runsDocsCheckViaNode = commands.some(
          (cmd) => cmd.startsWith('node ') && cmd.includes('docs:check'),
        );
        assert.ok(
          runsDocsCheckViaNode,
          `package.json lint-staged '${glob}' must invoke docs:check via Node [DEV-20]`,
        );
        const hasUnsafeWin32CmdExec = commands.some(
          (cmd) =>
            cmd.includes('execFileSync') &&
            cmd.includes('npm.cmd') &&
            !cmd.includes('shell:'),
        );
        assert.equal(
          hasUnsafeWin32CmdExec,
          false,
          `package.json lint-staged '${glob}' calls execFileSync('npm.cmd') without shell option, which throws EINVAL on Windows Node >=24 [DEV-20]`,
        );
      }
    });

    void it('removes consolidated legacy docs and stale non-HTTP claims in examples [USER-23, DEV-05]', () => {
      for (const legacy of REMOVED_LEGACY_DOCS) {
        assert.ok(
          !fs.existsSync(path.join(REPO_ROOT, legacy)),
          `Legacy duplicate doc must be removed: ${legacy}`,
        );
      }
      const envFilesToCheck = [
        '.env.example',
        ...fs
          .readdirSync(path.join(REPO_ROOT, 'docs/examples'))
          .filter((file) => file.endsWith('.env'))
          .map((file) => `docs/examples/${file}`),
      ];
      for (const relPath of envFilesToCheck) {
        const text = readRepoFile(relPath);
        assert.ok(
          !text.toLowerCase().includes('not http'),
          `${relPath} still contains stale non-HTTP claim`,
        );
        assert.ok(
          !/\bon-prem\b/i.test(text),
          `${relPath} uses shorthand "on-prem" instead of "on-premises" or "Azure DevOps Server" [LANG-14]`,
        );
        assert.ok(
          !/\bAzure AD\b/.test(text),
          `${relPath} uses legacy product name "Azure AD" instead of "Microsoft Entra ID" [LANG-13]`,
        );
        assert.ok(
          !/(?<!Microsoft )Entra (?:ID|OBO|JWT)\b/.test(text),
          `${relPath} uses shortened Entra product name instead of "Microsoft Entra ID" [LANG-13]`,
        );
      }

      const authDoc = readRepoFile('docs/authentication.md');
      assert.ok(
        authDoc.includes('ChainedTokenCredential authentication failed.') &&
          !authDoc.includes(
            'DefaultAzureCredential failed to retrieve a token',
          ),
        'docs/authentication.md must quote the exact DefaultAzureCredential runtime error from auth-factory.ts and @azure/identity [USER-24]',
      );
      const chainStart = authDoc.indexOf(
        '`azure-identity` builds a scoped `ChainedTokenCredential` that tries credential sources in this order',
      );
      const chainEnd = authDoc.indexOf('### Option A:', chainStart);
      assert.ok(
        chainStart !== -1 && chainEnd > chainStart,
        'docs/authentication.md must document the scoped ChainedTokenCredential order',
      );
      const chainSection = authDoc.slice(chainStart, chainEnd);
      const envPos = chainSection.indexOf('Environment variables');
      const azCliPos = chainSection.indexOf('Azure CLI');
      const imdsFallbackPos = chainSection.indexOf('Managed Identity fallback');
      assert.ok(
        envPos !== -1 &&
          azCliPos !== -1 &&
          imdsFallbackPos !== -1 &&
          envPos < azCliPos &&
          azCliPos < imdsFallbackPos,
        'docs/authentication.md must list Environment variables before Azure CLI and Azure CLI before the IMDS fallback',
      );
    });

    void it('uses explicit placeholders for trusted proxies and requires npm run build before E2E suites [USER-20, USER-22, DEV-06]', () => {
      const proxyTargets = [
        ...getManagedDocFiles(),
        '.env.example',
        ...fs
          .readdirSync(path.join(REPO_ROOT, 'docs/examples'))
          .filter((file) => file.endsWith('.env'))
          .map((file) => `docs/examples/${file}`),
      ];
      for (const relPath of proxyTargets) {
        const lines = readRepoFile(relPath).split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (line === undefined) {
            continue;
          }
          const trimmed = line.trim();
          if (trimmed.startsWith('#')) {
            continue;
          }
          const envMatch =
            /AZURE_DEVOPS_TRUSTED_PROXIES=("?)([^"\s\\]+)\1/.exec(trimmed);
          if (envMatch && envMatch[2] !== undefined) {
            const assigned = envMatch[2];
            if (
              /^\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?$/.test(assigned) &&
              !assigned.includes('<')
            ) {
              assert.fail(
                `${relPath}:${i + 1}: AZURE_DEVOPS_TRUSTED_PROXIES hardcodes IP/CIDR '${assigned}' instead of a placeholder like '<PROXY_IP_OR_CIDR>' [USER-20, USER-22]`,
              );
            }
          }
          const cliMatch = /--trusted-proxies(?:=|\s+)("?)([^"\s\\]+)\1/.exec(
            trimmed,
          );
          if (cliMatch && cliMatch[2] !== undefined) {
            const assigned = cliMatch[2];
            if (
              /^\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?$/.test(assigned) &&
              !assigned.includes('<')
            ) {
              assert.fail(
                `${relPath}:${i + 1}: --trusted-proxies hardcodes IP/CIDR '${assigned}' instead of a placeholder like '<PROXY_IP_OR_CIDR>' [USER-20, USER-22]`,
              );
            }
          }
        }
      }

      const testingDoc = readRepoFile('docs/testing/README.md');
      const offlineStart = testingDoc.indexOf('### 7. Offline E2E Suite');
      const liveIntStart = testingDoc.indexOf('### 8. Live Integration Tests');
      assert.ok(
        offlineStart !== -1 && liveIntStart > offlineStart,
        'docs/testing/README.md must document Section 7 Offline E2E Suite',
      );
      const offlineSection = testingDoc.slice(offlineStart, liveIntStart);
      assert.ok(
        /```bash\r?\nnpm run build\r?\nnpm run test:e2e:offline\r?\n```/.test(
          offlineSection,
        ),
        'docs/testing/README.md Section 7 must run npm run build before npm run test:e2e:offline [DEV-06]',
      );
      const localSetupStart = testingDoc.indexOf(
        '## Local Test Environment Setup',
      );
      const localSetupEnd = testingDoc.indexOf(
        '## Test Structure and Import Conventions',
      );
      assert.ok(
        localSetupStart !== -1 && localSetupEnd > localSetupStart,
        'docs/testing/README.md must document Local Test Environment Setup',
      );
      const localSetupSection = testingDoc.slice(
        localSetupStart,
        localSetupEnd,
      );
      assert.match(
        localSetupSection,
        /`npm run build`[\s\S]*`npm run test:e2e`/,
        'docs/testing/README.md Local Test Environment Setup must note npm run build before npm run test:e2e [DEV-06]',
      );
    });
  });

  void describe('Links, anchors, orphan checks, and agent-file invariants', () => {
    const managedDocs = getManagedDocFiles();

    void it('resolves all relative links and heading anchors with zero hardcoded blob/main links [LANG-21, LANG-22, DEV-02]', () => {
      const errors: string[] = [];
      const slugCache = new Map<string, Set<string>>();

      const getSlugs = (relPath: string): Set<string> => {
        let cached = slugCache.get(relPath);
        if (!cached) {
          cached = extractHeadingSlugs(readRepoFile(relPath));
          slugCache.set(relPath, cached);
        }
        return cached;
      };

      for (const docRel of managedDocs) {
        const content = readRepoFile(docRel);
        const links = extractMarkdownLinks(content);
        for (const link of links) {
          if (
            /^https?:\/\/github\.com\/tiberriver256\/mcp-server-azure-devops\/(?:blob|tree)\/main\//i.test(
              link.target,
            )
          ) {
            errors.push(
              `${docRel}:${link.line}: hardcoded GitHub blob/tree link '${link.target}'`,
            );
            continue;
          }
          if (/^(?:https?:|mailto:|tel:)/i.test(link.target)) {
            continue;
          }

          const [rawPath, rawAnchor] = link.target.split('#');
          const targetRel = rawPath
            ? path.posix.normalize(
                path.posix.join(path.posix.dirname(docRel), rawPath),
              )
            : docRel;
          const targetAbs = path.join(REPO_ROOT, targetRel);
          if (!fs.existsSync(targetAbs)) {
            errors.push(
              `${docRel}:${link.line}: broken relative link '${link.target}' (resolved '${targetRel}')`,
            );
            continue;
          }
          if (
            rawAnchor &&
            fs.statSync(targetAbs).isFile() &&
            targetRel.endsWith('.md')
          ) {
            const slugs = getSlugs(targetRel);
            if (!slugs.has(rawAnchor.toLowerCase())) {
              errors.push(
                `${docRel}:${link.line}: broken anchor '#${rawAnchor}' in '${targetRel}'`,
              );
            }
          }
        }
      }
      assert.deepEqual(
        errors,
        [],
        `Link check failures:\n${errors.join('\n')}`,
      );
    });

    void it('keeps zero orphan docs under docs/ and preserves copilot skill table [DEV-13, DEV-14, DEV-16]', () => {
      const indexFiles = [
        'README.md',
        'docs/tools/README.md',
        'AGENTS.md',
        'llms.txt',
        'CONTRIBUTING.md',
      ];
      const reachable = new Set<string>();
      for (const idx of indexFiles) {
        assert.ok(
          fs.existsSync(path.join(REPO_ROOT, idx)),
          `Missing index file: ${idx}`,
        );
        const content = readRepoFile(idx);
        for (const link of extractMarkdownLinks(content)) {
          if (/^(?:https?:|mailto:|#)/i.test(link.target)) {
            continue;
          }
          const [rawPath] = link.target.split('#');
          if (rawPath === undefined) {
            continue;
          }
          const resolved = path.posix.normalize(
            path.posix.join(path.posix.dirname(idx), rawPath),
          );
          reachable.add(resolved);
        }
        // Also capture XML <read-this-entire-file> references in AGENTS.md
        for (const match of content.matchAll(
          /<read-this-entire-file>([^<]+)<\/read-this-entire-file>/g,
        )) {
          if (match[1] !== undefined) {
            reachable.add(match[1].trim());
          }
        }
      }

      const docsFiles = walkMarkdownFiles('docs');
      const orphans = docsFiles.filter((f) => !reachable.has(f));
      assert.deepEqual(
        orphans,
        [],
        `Orphan documentation files not linked from any index:\n${orphans.join('\n')}`,
      );

      const copilot = readRepoFile('.github/copilot-instructions.md');
      assert.match(
        copilot,
        /^\| skill-creator \|.*$/m,
        '.github/copilot-instructions.md must preserve the | skill-creator | table row for update-skills.yml',
      );

      const readme = readRepoFile('README.md');
      const contribLine = readme
        .split(/\r?\n/)
        .find((line) => line.includes('**Contributing:**'));
      assert.ok(
        contribLine &&
          contribLine.includes('./CONTRIBUTING.md') &&
          contribLine.includes('./docs/testing/README.md'),
        'README.md Contributing entry must link both ./CONTRIBUTING.md and ./docs/testing/README.md [USER-03]',
      );
      assert.ok(
        readme.includes('./docs/quickstart.md'),
        'README.md must link ./docs/quickstart.md for client configs [USER-06]',
      );
      const quickstart = readRepoFile('docs/quickstart.md');
      const optionAStart = quickstart.indexOf(
        '## Option A: Azure DevOps Services (Cloud)',
      );
      const optionBStart = quickstart.indexOf(
        '## Option B: Azure DevOps Server (On-Premises)',
      );
      assert.ok(
        optionAStart !== -1 && optionBStart > optionAStart,
        'docs/quickstart.md must separate Option A (Cloud) and Option B (On-Premises) quickstarts [USER-05]',
      );
      const optionASection = quickstart.slice(optionAStart, optionBStart);
      assert.ok(
        optionASection.includes('`AZURE_DEVOPS_PAT`'),
        'docs/quickstart.md Option A (Cloud) quickstart must instruct PAT users to set AZURE_DEVOPS_PAT',
      );

      const authDoc = readRepoFile('docs/authentication.md');
      for (const area of PAT_SCOPE_AREAS) {
        assert.ok(
          authDoc.includes(area.readScope),
          `docs/authentication.md must document PAT read scope '${area.readScope}' from src/cli/pat-scopes.ts`,
        );
        if (area.writeScope) {
          assert.ok(
            authDoc.includes(area.writeScope),
            `docs/authentication.md must document PAT write scope '${area.writeScope}' from src/cli/pat-scopes.ts`,
          );
        }
      }
      assert.ok(
        authDoc.includes('init') && authDoc.includes('doctor'),
        'docs/authentication.md must document guided init and doctor verification commands',
      );
    });

    void it('preserves code-formatted link labels, skips inline-code examples, and keeps underscores in heading slugs [LANG-22]', () => {
      const sample = [
        '### `get_me`',
        '- [`get_me`](./user-tools.md#get_me) and `[ignored](./broken.md#nope)`',
      ].join('\n');
      const links = extractMarkdownLinks(sample);
      assert.deepEqual(links, [
        { line: 2, text: '`get_me`', target: './user-tools.md#get_me' },
      ]);
      const slugs = extractHeadingSlugs(sample);
      assert.ok(slugs.has('get_me'), 'heading slug must preserve underscores');
    });
  });

  void describe('Markdown structure and ASD-STE100 prose hygiene', () => {
    const managedDocs = getManagedDocFiles();

    void it('keeps README.md concise (<= 50 visible lines, <= 175 raw lines) and every managed doc <= 45,000 chars [USER-02, LANG-24]', () => {
      const readmeLines = readRepoFile('README.md').split(/\r?\n/);
      assert.ok(
        readmeLines.length <= 175,
        `README.md has ${readmeLines.length} raw lines (limit is 175)`,
      );

      let inDetailsBody = false;
      let visibleLines = 0;
      for (const rawLine of readmeLines) {
        const trimmed = rawLine.trim();
        if (trimmed === '<details>') {
          inDetailsBody = true;
          continue;
        }
        if (trimmed === '</details>') {
          inDetailsBody = false;
          continue;
        }
        if (inDetailsBody && !trimmed.startsWith('<summary>')) {
          continue;
        }
        if (trimmed.startsWith('<!--') && trimmed.endsWith('-->')) {
          continue;
        }
        visibleLines += 1;
      }
      assert.ok(
        visibleLines <= 50,
        `README.md has ${visibleLines} rendered visible lines (limit is 50)`,
      );

      const oversized: string[] = [];
      for (const docRel of managedDocs) {
        const len = readRepoFile(docRel).length;
        if (len > 45_000) {
          oversized.push(`${docRel}: ${len} chars (limit is 45,000)`);
        }
      }
      assert.deepEqual(oversized, [], oversized.join('\n'));
    });

    void it('enforces heading hierarchy, fenced code languages, and prose rules [LANG-08, LANG-09, LANG-11, LANG-13, LANG-19, LANG-20, LANG-23, USER-22]', () => {
      const errors: string[] = [];
      const bannedProsePatterns: Array<{
        id: string;
        re: RegExp;
        label: string;
      }> = [
        {
          id: 'LANG-08',
          re: /\u2014|\s\u2013\s/,
          label: 'em dash or spaced en dash',
        },
        {
          id: 'LANG-09',
          re: /(?<!&[a-z0-9#]+);/i,
          label: 'semicolon in prose',
        },
        {
          id: 'LANG-11',
          re: /\b(?:simply|easily|in order to|please note that|it is important to note)\b/i,
          label: 'dismissive or filler phrase',
        },
        { id: 'LANG-11', re: /\bjust\b/i, label: 'dismissive word "just"' },
        {
          id: 'LANG-12',
          re: /\b(?:vs\.|e\.g\.|i\.e\.|etc\.)/i,
          label: 'Latin abbreviation (use plain English words)',
        },
        {
          id: 'LANG-12',
          re: /\bvs\b/,
          label: 'unpunctuated Latin abbreviation "vs" (use "versus")',
        },
        {
          id: 'LANG-13',
          re: /\bAzure AD\b/,
          label: 'legacy product name "Azure AD" (use Microsoft Entra ID)',
        },
        {
          id: 'LANG-13',
          re: /(?<!Microsoft )Entra (?:ID|OBO|JWT)\b/,
          label:
            'shortened product name "Entra ID", "Entra OBO", or "Entra JWT" (use Microsoft Entra ID)',
        },
        {
          id: 'LANG-14',
          re: /\benv vars?\b/i,
          label: 'shorthand "env var(s)" (use "environment variable(s)")',
        },
        {
          id: 'LANG-14',
          re: /\bon-prem\b/i,
          label:
            'shorthand "on-prem" (use "on-premises" or "Azure DevOps Server")',
        },
        {
          id: 'LANG-14',
          re: /\brepos?\b/i,
          label: 'shorthand "repo(s)" (use "repository" or "repositories")',
        },
        {
          id: 'LANG-14',
          re: /\bconfigs?\b/i,
          label:
            'shorthand "config(s)" (use "configuration" or "configurations")',
        },
        {
          id: 'LANG-14',
          re: /\bTS\b/,
          label: 'shorthand "TS" (use "TypeScript")',
        },
        {
          id: 'LANG-23',
          re: /\[(?:click here|here)\]\(/i,
          label: 'non-descriptive link text',
        },
        {
          id: 'USER-22',
          re: /docs\.microsoft\.com|abcdefghijklmnopqrstuvwxyz0123456789/i,
          label: 'legacy URL or fake token literal',
        },
      ];

      for (const docRel of managedDocs) {
        const lines = readRepoFile(docRel).split(/\r?\n/);
        let inFence = false;
        let fenceLang = '';
        let h1Count = 0;
        let prevHeadingLevel = 0;
        let tableColumnCount: number | null = null;

        for (let i = 0; i < lines.length; i += 1) {
          const lineNo = i + 1;
          const rawLine = lines[i];
          if (rawLine === undefined) {
            continue;
          }
          const trimmed = rawLine.trim();

          if (/^```/.test(trimmed)) {
            tableColumnCount = null;
            if (!inFence) {
              const prevLine = i > 0 ? lines[i - 1] : undefined;
              if (prevLine !== undefined && prevLine.trim().length > 0) {
                errors.push(
                  `${docRel}:${lineNo} [LANG-20]: missing blank line before opening code fence`,
                );
              }
              const lang = trimmed.slice(3).trim();
              if (!lang) {
                errors.push(
                  `${docRel}:${lineNo} [LANG-20]: fenced code block missing language tag`,
                );
              }
              fenceLang = lang.toLowerCase();
              inFence = true;
            } else {
              const nextLine = lines[i + 1];
              if (nextLine !== undefined && nextLine.trim().length > 0) {
                errors.push(
                  `${docRel}:${lineNo} [LANG-20]: missing blank line after closing code fence`,
                );
              }
              inFence = false;
              fenceLang = '';
            }
            continue;
          }
          if (inFence) {
            if (fenceLang === 'text') {
              if (/\bAzure AD\b/.test(rawLine)) {
                errors.push(
                  `${docRel}:${lineNo} [LANG-13]: legacy product name "Azure AD" in text block (use Microsoft Entra ID)`,
                );
              }
              if (/(?<!Microsoft )Entra (?:ID|OBO|JWT)\b/.test(rawLine)) {
                errors.push(
                  `${docRel}:${lineNo} [LANG-13]: shortened Entra product name in text block (use Microsoft Entra ID)`,
                );
              }
            }
            continue;
          }

          const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
          if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
            const cols = countGfmTableCells(trimmed);
            if (tableColumnCount === null) {
              tableColumnCount = cols;
            } else if (cols !== tableColumnCount) {
              errors.push(
                `${docRel}:${lineNo} [LANG-25]: Markdown table row has ${cols} columns (expected ${tableColumnCount}; escape literal pipes as \\|)`,
              );
            }
          } else {
            tableColumnCount = null;
          }
          if (
            headingMatch &&
            headingMatch[1] !== undefined &&
            headingMatch[2] !== undefined
          ) {
            const level = headingMatch[1].length;
            if (level === 1) {
              h1Count += 1;
            }
            if (level > 3) {
              errors.push(
                `${docRel}:${lineNo} [LANG-19]: heading depth H${level} exceeds H3 limit`,
              );
            }
            if (prevHeadingLevel > 0 && level > prevHeadingLevel + 1) {
              errors.push(
                `${docRel}:${lineNo} [LANG-19]: skipped heading level H${prevHeadingLevel} to H${level}`,
              );
            }
            if (/\s\+\s/.test(headingMatch[2])) {
              errors.push(
                `${docRel}:${lineNo} [LANG-15]: heading uses "+" shorthand instead of "and"`,
              );
            }
            if (/\s&\s/.test(headingMatch[2])) {
              errors.push(
                `${docRel}:${lineNo} [LANG-15]: heading uses "&" shorthand instead of "and"`,
              );
            }
            prevHeadingLevel = level;
          }

          if (/\bazure-devops-server-7\.[1-9]\b/i.test(rawLine)) {
            errors.push(
              `${docRel}:${lineNo} [DEV-25]: cites unsupported Azure DevOps Server 7.1+ spec folder (Server max GA is 7.0)`,
            );
          }

          // Skip prose checks on HTML/XML tags and hidden HTML metadata comments
          if (trimmed.startsWith('<!--') && trimmed.endsWith('-->')) {
            continue;
          }
          const prose = stripInlineCode(rawLine);
          if (/^\s*<\/?[a-z-]+/i.test(prose)) {
            continue;
          }

          if (
            docRel !== 'docs/standards/technical-writing-standards.md' &&
            docRel !== '.github/pull_request_template.md'
          ) {
            if (/`(?:USER|OPS|CONTRIB|AGENT-REPO|AGENT-MCP)`/.test(rawLine)) {
              errors.push(
                `${docRel}:${lineNo} [LANG-18]: internal audience tag leaked into visible prose (keep tags inside <!-- doc-meta: ... -->)`,
              );
            }
            if (
              /^This (?:tutorial|how-to|reference|explanation|concise reference|runbook|guide)\b/.test(
                prose.trim(),
              )
            ) {
              errors.push(
                `${docRel}:${lineNo} [LANG-18]: author meta-opener in visible prose (state user value directly and keep mode in <!-- doc-meta: ... -->)`,
              );
            }
          }

          for (const rule of bannedProsePatterns) {
            // Allow "click here" or "Azure AD" when explicitly inside backticks (already stripped above)
            if (rule.re.test(prose)) {
              errors.push(`${docRel}:${lineNo} [${rule.id}]: ${rule.label}`);
            }
          }

          const proseWithoutLinks = prose
            .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
            .replace(/\[[^\]]*\]\([^)]*\)/g, '')
            .replace(/<https?:\/\/[^>]+>/g, '');
          if (/\bhttps?:\/\/\S+/i.test(proseWithoutLinks)) {
            errors.push(
              `${docRel}:${lineNo} [LANG-23]: bare URL in prose (use a descriptive Markdown link or inline code)`,
            );
          }

          // LANG-01: numbered procedural step sentences <= 20 words (skip standards table / non-step prose)
          if (
            docRel !== 'docs/standards/technical-writing-standards.md' &&
            /^\d+\.\s+/.test(trimmed)
          ) {
            const stepText = stripMarkdownFormattingForWordCount(
              trimmed.replace(/^\d+\.\s+/, ''),
            );
            const sentences = stepText
              .split(/(?<=[.!?])\s+/)
              .map((s) => s.trim())
              .filter((s) => s.length > 0);
            if (sentences.length > 1) {
              errors.push(
                `${docRel}:${lineNo} [LANG-01]: numbered step has ${sentences.length} sentences (max 1 action sentence per step)`,
              );
            }
            for (const sentence of sentences) {
              const words = sentence.split(/\s+/).filter(Boolean);
              if (words.length > 20) {
                errors.push(
                  `${docRel}:${lineNo} [LANG-01]: numbered step sentence has ${words.length} words (max 20)`,
                );
              }
            }
          } else if (
            trimmed.length > 0 &&
            !trimmed.startsWith('#') &&
            !trimmed.startsWith('|') &&
            !trimmed.startsWith('<') &&
            !/^\d+\.\s+/.test(trimmed)
          ) {
            // LANG-02: descriptive prose sentences <= 25 words
            const proseText = stripMarkdownFormattingForWordCount(
              trimmed.replace(/^[-*]\s+/, ''),
            );
            const sentences = proseText
              .split(/(?<=[.!?])\s+/)
              .map((s) => s.trim())
              .filter((s) => s.length > 0);
            for (const sentence of sentences) {
              const words = sentence.split(/\s+/).filter(Boolean);
              if (words.length > 25) {
                errors.push(
                  `${docRel}:${lineNo} [LANG-02]: descriptive sentence has ${words.length} words (max 25)`,
                );
              }
            }
          }
        }

        if (docRel !== '.github/pull_request_template.md' && h1Count !== 1) {
          errors.push(
            `${docRel} [LANG-19]: expected 1 H1 heading, found ${h1Count}`,
          );
        }

        if (
          docRel !== 'llms.txt' &&
          docRel !== '.github/pull_request_template.md'
        ) {
          const hasDocMeta = lines
            .slice(0, 10)
            .some((l) =>
              /^<!--\s*doc-meta:\s*mode=[a-z-]+,\s*audience=(?:USER|OPS|CONTRIB|AGENT-REPO|AGENT-MCP)(?:,\s*(?:USER|OPS|CONTRIB|AGENT-REPO|AGENT-MCP))*\s*-->$/.test(
                l.trim(),
              ),
            );
          if (!hasDocMeta) {
            errors.push(
              `${docRel} [LANG-18]: missing hidden <!-- doc-meta: mode=..., audience=... --> comment near top of file`,
            );
          }
        }
      }

      assert.deepEqual(
        errors,
        [],
        `Markdown & prose violations (${errors.length}):\n${errors.slice(0, 60).join('\n')}${errors.length > 60 ? `\n... and ${errors.length - 60} more` : ''}`,
      );
    });

    void it('requires non-empty audience in doc-meta and allows ordinary mid-sentence cross-references [LANG-18]', () => {
      const docMetaRe =
        /^<!--\s*doc-meta:\s*mode=[a-z-]+,\s*audience=(?:USER|OPS|CONTRIB|AGENT-REPO|AGENT-MCP)(?:,\s*(?:USER|OPS|CONTRIB|AGENT-REPO|AGENT-MCP))*\s*-->$/;
      const metaOpenerRe =
        /^This (?:tutorial|how-to|reference|explanation|concise reference|runbook|guide)\b/;

      assert.equal(
        docMetaRe.test('<!-- doc-meta: mode=reference, audience=USER -->'),
        true,
      );
      assert.equal(docMetaRe.test('<!-- doc-meta: mode=reference -->'), false);
      assert.equal(
        metaOpenerRe.test('This reference document covers all tools.'),
        true,
      );
      assert.equal(
        metaOpenerRe.test('For setup steps, follow this guide.'),
        false,
      );
    });

    void it('keeps docs/assets/banner.svg static without SMIL animations or indefinite repeatCount', () => {
      const bannerSvg = readRepoFile('docs/assets/banner.svg');
      const forbiddenTokens = [
        '<animate',
        '<animateTransform',
        '<animateMotion',
        'repeatCount="indefinite"',
      ];
      for (const token of forbiddenTokens) {
        assert.equal(
          bannerSvg.includes(token),
          false,
          `docs/assets/banner.svg must not contain '${token}' (WCAG 2.2 SC 2.2.2 Pause, Stop, Hide)`,
        );
      }
      assert.ok(
        bannerSvg.includes('role="img"') &&
          bannerSvg.includes('aria-label=') &&
          bannerSvg.includes('<title>'),
        'docs/assets/banner.svg must preserve role="img", aria-label, and <title> accessibility metadata',
      );
    });
  });
});
