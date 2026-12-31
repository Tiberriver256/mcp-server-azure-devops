import { readFileSync } from 'node:fs';
import { defineConfig } from 'rolldown';

const pkg = JSON.parse(readFileSync('./package.json', 'utf8'));

export default defineConfig({
  input: {
    index: 'src/index.ts',
  },
  platform: 'node',
  external: [
    /^node:/,
    '@azure/identity',
    /^@azure\/identity\//,
    'azure-devops-node-api',
    /^azure-devops-node-api\//,
    'typed-rest-client',
    /^typed-rest-client\//,
    'diff',
  ],
  transform: {
    define: {
      __ADO_MCP_BUNDLED_CLI__: 'true',
      __ADO_MCP_BUNDLED_VERSION__: JSON.stringify(pkg.version),
    },
  },
  output: {
    dir: 'dist/bundle',
    format: 'cjs',
    entryFileNames: '[name].cjs',
    chunkFileNames: 'chunks/[name]-[hash].cjs',
    minify: true,
    codeSplitting: {
      groups: [
        {
          name: 'core-shared',
          test: /[\\/]src[\\/](?:shared[\\/](?:config[\\/]|logging\.ts|azure-devops-url\.ts|lazy-load\.ts|mcp-metadata\.ts|errors[\\/]azure-devops-errors\.ts|auth[\\/]auth-method\.ts)|transport[\\/](?:stdio-fast-path|http-session-config)\.ts)/,
          priority: 30,
        },
        {
          name: 'startup-runtime',
          test: /[\\/]node_modules[\\/](?:@modelcontextprotocol|zod|ajv|zod-to-json-schema|fast-uri|fast-deep-equal|json-schema-traverse)[\\/]/,
          priority: 20,
        },
        {
          name: 'startup-schemas',
          test: /[\\/]src[\\/](?:server-core\.ts|features[\\/](?:toolset-loader\.ts|[^\\/]+[\\/](?:feature-module|schemas|output-schemas|types)\.ts))/,
          priority: 10,
        },
      ],
    },
  },
});
