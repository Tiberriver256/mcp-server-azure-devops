import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseEnv } from 'node:util';
import {
  loadEnvFile,
  parseCliRuntimeArgs,
  resolveServerRuntimeOptions,
} from '../shared/config/index.ts';
import { AzureDevOpsValidationError } from '../shared/errors/index.ts';
import {
  SELF_DOCUMENTING_ENV_VARS,
  formatDotEnvValue,
  renderSelfDocumentingEnvFile,
} from './env-template.ts';

void describe('env-template and --env-file', () => {
  void it('renders Squid-style active settings above the divider and commented defaults below', () => {
    const rendered = renderSelfDocumentingEnvFile({
      orgUrl: 'https://ado.corp:8080/tfs/DefaultCollection',
      authMethod: 'pat',
      pat: 'secret#with spaces',
      apiVersion: '6.0',
      defaultProject: 'CorePlatform',
      toolsets: 'pr-review',
      readOnly: true,
    });

    const divider = '# The values below this line do not need to be changed';
    const dividerIdx = rendered.indexOf(divider);
    assert.ok(dividerIdx > 0, 'divider line must appear');

    const top = rendered.slice(0, dividerIdx);
    const bottom = rendered.slice(dividerIdx + divider.length);

    assert.match(
      top,
      /^AZURE_DEVOPS_ORG_URL=https:\/\/ado\.corp:8080\/tfs\/DefaultCollection$/m,
    );
    assert.match(top, /^AZURE_DEVOPS_AUTH_METHOD=pat$/m);
    assert.match(top, /^AZURE_DEVOPS_PAT='secret#with spaces'$/m);
    assert.match(top, /^AZURE_DEVOPS_API_VERSION=6\.0$/m);
    assert.match(top, /^AZURE_DEVOPS_DEFAULT_PROJECT=CorePlatform$/m);
    assert.match(top, /^AZURE_DEVOPS_TOOLSETS=pr-review$/m);
    assert.match(top, /^AZURE_DEVOPS_READ_ONLY=true$/m);

    // Every uncommented key at the top must not appear uncommented below the divider
    for (const line of bottom.split('\n')) {
      assert.ok(
        line === '' || line.startsWith('#'),
        `Every line below divider must be blank or commented, found: ${line}`,
      );
    }

    // Node 24's native parseEnv must recover exact active values
    const parsed = parseEnv(rendered);
    assert.equal(
      parsed['AZURE_DEVOPS_ORG_URL'],
      'https://ado.corp:8080/tfs/DefaultCollection',
    );
    assert.equal(parsed['AZURE_DEVOPS_AUTH_METHOD'], 'pat');
    assert.equal(parsed['AZURE_DEVOPS_PAT'], 'secret#with spaces');
    assert.equal(parsed['AZURE_DEVOPS_API_VERSION'], '6.0');
    assert.equal(parsed['AZURE_DEVOPS_DEFAULT_PROJECT'], 'CorePlatform');
    assert.equal(parsed['AZURE_DEVOPS_TOOLSETS'], 'pr-review');
    assert.equal(parsed['AZURE_DEVOPS_READ_ONLY'], 'true');
    assert.equal(parsed['AZURE_DEVOPS_SPOTLIGHTING'], undefined);

    // Every documented var appears somewhere in the file (active or commented)
    for (const key of SELF_DOCUMENTING_ENV_VARS) {
      assert.ok(
        rendered.includes(`${key}=`),
        `Expected ${key}= to appear in rendered ado-mcp.env`,
      );
    }
  });

  void it('renders HTTP and entra-obo settings when configured', () => {
    const rendered = renderSelfDocumentingEnvFile({
      orgUrl: 'https://dev.azure.com/contoso',
      authMethod: 'entra-obo',
      transport: 'http',
      httpHost: '0.0.0.0',
      httpPort: 3000,
      httpMode: 'stateless',
      allowedHosts: 'mcp.contoso.com',
      trustedProxies: '10.0.0.0/8',
      oboTenantId: '11111111-1111-1111-1111-111111111111',
      oboClientId: '22222222-2222-2222-2222-222222222222',
    });

    const parsed = parseEnv(rendered);
    assert.equal(parsed['AZURE_DEVOPS_AUTH_METHOD'], 'entra-obo');
    assert.equal(parsed['AZURE_DEVOPS_TRANSPORT'], 'http');
    assert.equal(parsed['AZURE_DEVOPS_HTTP_MODE'], 'stateless');
    assert.equal(parsed['AZURE_DEVOPS_ALLOWED_HOSTS'], 'mcp.contoso.com');
    assert.equal(parsed['AZURE_DEVOPS_TRUSTED_PROXIES'], '10.0.0.0/8');
    assert.equal(
      parsed['AZURE_DEVOPS_OBO_TENANT_ID'],
      '11111111-1111-1111-1111-111111111111',
    );
  });

  void it('formatDotEnvValue quotes special characters safely and rejects CR/LF/NUL', () => {
    assert.equal(formatDotEnvValue('plain-value_123', 'K'), 'plain-value_123');
    assert.equal(formatDotEnvValue('has # hash', 'K'), "'has # hash'");
    assert.equal(
      formatDotEnvValue("has 'single' quote", 'K'),
      "`has 'single' quote`",
    );
    assert.equal(
      formatDotEnvValue("has 'single' and `backtick`", 'K'),
      `"has 'single' and \`backtick\`"`,
    );
    assert.throws(
      () => formatDotEnvValue('line1\nINJECTED=1', 'AZURE_DEVOPS_PAT'),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => formatDotEnvValue('line1\rINJECTED=1', 'AZURE_DEVOPS_PAT'),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => formatDotEnvValue('bad\u0000byte', 'AZURE_DEVOPS_PAT'),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => formatDotEnvValue(`all three ' " \` and #`, 'AZURE_DEVOPS_PAT'),
      AzureDevOpsValidationError,
    );
  });

  void it('loadEnvFile fails fast when required=true and path is missing', () => {
    const missing = path.join(os.tmpdir(), `does-not-exist-${Date.now()}.env`);
    assert.equal(loadEnvFile(missing), false);
    assert.throws(
      () => loadEnvFile(missing, { required: true }),
      AzureDevOpsValidationError,
    );
  });

  void it('parses --config CLI flag and AZURE_DEVOPS_ENV_FILE precedence', () => {
    const cli = parseCliRuntimeArgs(['--config', '/tmp/custom.env']);
    assert.equal(cli.envFile, '/tmp/custom.env');

    const resolvedFromCli = resolveServerRuntimeOptions(cli, {
      AZURE_DEVOPS_ENV_FILE: '/tmp/from-env.env',
    });
    assert.equal(resolvedFromCli.envFile, '/tmp/custom.env');

    const resolvedFromEnv = resolveServerRuntimeOptions(
      parseCliRuntimeArgs([]),
      { AZURE_DEVOPS_ENV_FILE: '/tmp/from-env.env' },
    );
    assert.equal(resolvedFromEnv.envFile, '/tmp/from-env.env');

    // Verify loadEnvFile actually loads an existing file
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ado-env-unit-'));
    try {
      const envPath = path.join(tmpDir, 'sample.env');
      fs.writeFileSync(envPath, 'ADO_UNIT_TEMP_FLAG=loaded-ok\n', 'utf8');
      delete process.env['ADO_UNIT_TEMP_FLAG'];
      assert.equal(loadEnvFile(envPath, { required: true }), true);
      assert.equal(process.env['ADO_UNIT_TEMP_FLAG'], 'loaded-ok');
    } finally {
      delete process.env['ADO_UNIT_TEMP_FLAG'];
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
