import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = resolve(import.meta.dirname, '..');
const distDir = resolve(rootDir, 'dist');

const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));
const { TOOLSET_NAMES } = require(
  resolve(distDir, 'shared/config/tool-filter.js'),
);
const { loadFeatureModules } = require(
  resolve(distDir, 'features/toolset-loader.js'),
);
const { DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES } = require(
  resolve(distDir, 'features/work-items/dynamic-output-schema.js'),
);

const modules = await loadFeatureModules(TOOLSET_NAMES);
const toolsets = {};
const indexToolsets = {};
const allToolsWithTasks = [];

for (const mod of modules) {
  const manifestEntries = [];
  const indexEntries = [];
  for (const tool of mod.tools) {
    const def = tool.toDefinition();
    const readOnly = tool.readOnly === true;
    manifestEntries.push({
      name: def.name,
      title: def.annotations.title,
      description: def.description,
      inputSchema: def.inputSchema,
      ...(def.outputSchema ? { outputSchema: def.outputSchema } : {}),
      annotations: def.annotations,
      readOnly,
    });
    indexEntries.push({
      name: def.name,
      readOnly,
    });
    allToolsWithTasks.push({
      name: def.name,
      title: def.annotations.title,
      description: def.description,
      inputSchema: def.inputSchema,
      ...(def.outputSchema ? { outputSchema: def.outputSchema } : {}),
      execution: { taskSupport: 'optional' },
      annotations: def.annotations,
    });
  }
  toolsets[mod.toolset] = manifestEntries;
  indexToolsets[mod.toolset] = indexEntries;
}

const dynamicWorkItemSchemaTools = Array.from(
  DYNAMIC_WORK_ITEM_SCHEMA_TOOL_NAMES,
);

const manifest = {
  version: pkg.version,
  dynamicWorkItemSchemaTools,
  toolsets,
};

const index = {
  version: pkg.version,
  dynamicWorkItemSchemaTools,
  toolsets: indexToolsets,
};

writeFileSync(
  resolve(distDir, 'tools-manifest.json'),
  JSON.stringify(manifest),
  'utf8',
);
writeFileSync(
  resolve(distDir, 'tools-index.json'),
  JSON.stringify(index),
  'utf8',
);
writeFileSync(
  resolve(distDir, 'tools-list-all.json'),
  JSON.stringify({ tools: allToolsWithTasks }),
  'utf8',
);
