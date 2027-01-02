import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { parseEnv } from 'node:util';
import { AzureDevOpsValidationError } from '../shared/errors/index.ts';
import type { ClientPathContext } from './client-config.ts';
import { runDoctorCli, runInitCli } from './init.ts';
import type { TerminalIO, TerminalInputLike } from './prompts.ts';

function makeIo(
  scriptedInput = '',
  options: { readonly isTTY?: boolean; readonly term?: string } = {},
): {
  readonly io: TerminalIO;
  readonly input: PassThrough & TerminalInputLike;
  readonly getOutput: () => string;
} {
  const isTTY = options.isTTY ?? false;
  const input: PassThrough & TerminalInputLike = Object.assign(
    new PassThrough(),
    {
      isTTY,
      isRaw: false,
      ...(isTTY
        ? {
            setRawMode(mode: boolean) {
              input.isRaw = mode;
              return input;
            },
          }
        : {}),
    },
  );
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on('data', (c: Buffer | string) => {
    chunks.push(typeof c === 'string' ? c : c.toString('utf8'));
  });
  if (scriptedInput.length > 0) {
    input.end(scriptedInput);
  }
  return {
    io: {
      input,
      output,
      isTTY,
      noColor: true,
      term: options.term ?? (isTTY ? 'xterm-256color' : 'dumb'),
    },
    input,
    getOutput: () => chunks.join(''),
  };
}

function makeTempCtx(prefix: string): {
  readonly tmpDir: string;
  readonly ctx: ClientPathContext;
  readonly cleanup: () => void;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const homeDir = path.join(tmpDir, 'home');
  const cwd = path.join(tmpDir, 'workspace');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  return {
    tmpDir,
    ctx: {
      platform: 'linux',
      homeDir,
      cwd,
      env: { XDG_CONFIG_HOME: path.join(homeDir, '.config') },
    },
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

async function withMockServer2020(
  validPat: string,
  fn: (collectionUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const expectedAuth = `Basic ${Buffer.from(`:${validPat}`, 'utf8').toString('base64')}`;
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401);
      res.end();
      return;
    }
    const ver = url.searchParams.get('api-version');
    if (ver === '7.0') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ typeKey: 'VssVersionOutOfRangeException' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        value: [
          { id: 'p1', name: 'Platform' },
          { id: 'p2', name: 'WebApp' },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  try {
    await fn(`http://127.0.0.1:${addr.port}/tfs/DefaultCollection`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

void describe('init and doctor CLI', () => {
  void it('completes interactive Server 2020 setup with PAT retry, writes 0600 ado-mcp.env, merges Claude Desktop, and passes doctor', async () => {
    const envTmp = makeTempCtx('ado-init-server-');
    try {
      await withMockServer2020('good-pat-2020', async (collectionUrl) => {
        // Seed existing Claude Desktop config with sibling server
        const claudeCfg = path.join(
          envTmp.ctx.homeDir,
          '.config',
          'Claude',
          'claude_desktop_config.json',
        );
        fs.mkdirSync(path.dirname(claudeCfg), { recursive: true });
        fs.writeFileSync(
          claudeCfg,
          JSON.stringify({
            mcpServers: { otherTool: { command: 'node', args: ['a.js'] } },
          }),
          'utf8',
        );

        // Interactive piped inputs (TERM=dumb numbered menus):
        // 1: Server (on-prem)
        // URL: collectionUrl
        // Toolsets: 2 (pr-review)
        // Read-only: y
        // (Server locks auth to pat; wizard prints tailored read-only PAT scopes + URL)
        // First PAT: wrong-pat -> 401 -> action 1 (retry-pat)
        // Second PAT: good-pat-2020 -> auto-detects Server 2020 (6.0), lists Platform & WebApp
        // Project choice: 2 (Platform)
        // Client: 1 (Claude Desktop)
        // Save env path: default (empty Enter)
        const answers =
          [
            '1',
            collectionUrl,
            '2',
            'y',
            'wrong-pat',
            '1',
            'good-pat-2020',
            '2',
            '1',
            '',
          ].join('\n') + '\n';

        const harness = makeIo(answers, { isTTY: false });
        const code = await runInitCli([], {
          io: harness.io,
          pathContext: envTmp.ctx,
          env: {},
          detectGitRemote: () => undefined,
        });
        assert.equal(code, 0, harness.getOutput());

        // Tailored least-privilege PAT URL and read-only scopes must be shown before PAT prompt
        const initOutput = harness.getOutput();
        assert.ok(
          initOutput.includes(`${collectionUrl}/_usersSettings/tokens`),
          `Expected direct PAT URL in output:\n${initOutput}`,
        );
        assert.match(initOutput, /Code \(Read\)/);
        assert.match(initOutput, /Work Items \(Read\)/);
        assert.match(initOutput, /Project and Team \(Read\)/);
        assert.match(initOutput, /User Profile \(Read\)/);
        assert.match(initOutput, /Show all scopes/);
        assert.equal(initOutput.includes('Code (Read & Write)'), false);
        assert.equal(initOutput.includes('Work Items (Read & Write)'), false);
        assert.equal(initOutput.includes('Identity (Read)'), false);
        const urlIdx = initOutput.indexOf('_usersSettings/tokens');
        const promptIdx = initOutput.indexOf(
          '? Personal Access Token (PAT) (hidden):',
        );
        assert.ok(
          urlIdx >= 0 && promptIdx > urlIdx,
          'PAT scope guidance must appear before the PAT prompt',
        );

        const expectedEnvPath = path.join(
          envTmp.ctx.homeDir,
          '.config',
          'ado-mcp',
          'ado-mcp.env',
        );
        assert.ok(fs.existsSync(expectedEnvPath));
        const parsedEnv = parseEnv(fs.readFileSync(expectedEnvPath, 'utf8'));
        assert.equal(parsedEnv['AZURE_DEVOPS_ORG_URL'], collectionUrl);
        assert.equal(parsedEnv['AZURE_DEVOPS_AUTH_METHOD'], 'pat');
        assert.equal(parsedEnv['AZURE_DEVOPS_PAT'], 'good-pat-2020');
        assert.equal(parsedEnv['AZURE_DEVOPS_API_VERSION'], '6.0');
        assert.equal(parsedEnv['AZURE_DEVOPS_DEFAULT_PROJECT'], 'Platform');
        assert.equal(parsedEnv['AZURE_DEVOPS_TOOLSETS'], 'pr-review');
        assert.equal(parsedEnv['AZURE_DEVOPS_READ_ONLY'], 'true');

        // Client JSON must preserve sibling and contain NO PAT
        const clientRaw = fs.readFileSync(claudeCfg, 'utf8');
        assert.equal(clientRaw.includes('good-pat-2020'), false);
        const clientJson = JSON.parse(clientRaw) as {
          mcpServers: Record<string, { args: string[] }>;
        };
        assert.ok(clientJson.mcpServers['otherTool']);
        const adoServerEntry = clientJson.mcpServers['azureDevOps'];
        assert.ok(adoServerEntry);
        assert.deepEqual(adoServerEntry.args, [
          '-y',
          '@tiberriver256/mcp-server-azure-devops',
          '--config',
          expectedEnvPath,
        ]);

        // Backup of original client config must exist
        assert.ok(fs.existsSync(`${claudeCfg}.bak`));

        // Run doctor against the generated ado-mcp.env
        const docHarness = makeIo();
        const docCode = await runDoctorCli(['--config', expectedEnvPath], {
          io: docHarness.io,
          pathContext: envTmp.ctx,
          env: {},
        });
        assert.equal(docCode, 0, docHarness.getOutput());
        assert.match(docHarness.getOutput(), /Azure DevOps Server 2020/);
        assert.match(docHarness.getOutput(), /Doctor checks passed/);
      });
    } finally {
      envTmp.cleanup();
    }
  });

  void it('supports --dry-run without writing files and redacts PAT in preview output', async () => {
    const envTmp = makeTempCtx('ado-init-dry-');
    try {
      const envPath = path.join(envTmp.tmpDir, 'dry.env');
      const harness = makeIo();
      const code = await runInitCli(
        [
          '--non-interactive',
          '--dry-run',
          '--skip-probe',
          '--org-url',
          'https://ado.corp:8080/tfs/DefaultCollection',
          '--auth',
          'pat',
          '--pat',
          'ultra-secret-pat-xyz',
          '--api-version',
          '7.0',
          '--client',
          'claude-code',
          '--config',
          envPath,
        ],
        {
          io: harness.io,
          pathContext: envTmp.ctx,
          env: {},
          detectGitRemote: () => undefined,
        },
      );
      assert.equal(code, 0, harness.getOutput());
      assert.equal(fs.existsSync(envPath), false);
      assert.equal(harness.getOutput().includes('ultra-secret-pat-xyz'), false);
      assert.match(harness.getOutput(), /AZURE_DEVOPS_PAT=<REDACTED>/);
      assert.match(harness.getOutput(), /claude mcp add azureDevOps/);
    } finally {
      envTmp.cleanup();
    }
  });

  void it('rejects non-PAT auth on Azure DevOps Server and Node < 24', async () => {
    const envTmp = makeTempCtx('ado-init-guard-');
    try {
      const h1 = makeIo();
      await assert.rejects(
        () =>
          runInitCli(
            [
              '--non-interactive',
              '--skip-probe',
              '--org-url',
              'https://ado.corp/tfs/DefaultCollection',
              '--auth',
              'azure-identity',
            ],
            {
              io: h1.io,
              pathContext: envTmp.ctx,
              env: {},
              detectGitRemote: () => undefined,
            },
          ),
        AzureDevOpsValidationError,
      );

      const h2 = makeIo();
      const oldNodeCode = await runInitCli(['--non-interactive'], {
        io: h2.io,
        pathContext: envTmp.ctx,
        env: {},
        nodeVersion: 'v20.11.0',
      });
      assert.equal(oldNodeCode, 1);
      assert.match(h2.getOutput(), /Node\.js >=24\.0\.0/);
    } finally {
      envTmp.cleanup();
    }
  });

  void it('prints --help for both init and doctor and fails doctor on misconfigured files', async () => {
    const envTmp = makeTempCtx('ado-doc-fail-');
    try {
      const hInit = makeIo();
      assert.equal(await runInitCli(['--help'], { io: hInit.io }), 0);
      assert.match(hInit.getOutput(), /--dry-run/);

      const hDocHelp = makeIo();
      assert.equal(await runDoctorCli(['--help'], { io: hDocHelp.io }), 0);
      assert.match(hDocHelp.getOutput(), /--config/);

      // Misconfigured Server + azure-identity + world-readable file
      const badEnv = path.join(envTmp.tmpDir, 'bad.env');
      fs.writeFileSync(
        badEnv,
        [
          'AZURE_DEVOPS_ORG_URL=https://ado.corp/tfs/DefaultCollection',
          'AZURE_DEVOPS_AUTH_METHOD=azure-identity',
        ].join('\n'),
        { mode: 0o644 },
      );

      const hDocBad = makeIo();
      const badCode = await runDoctorCli(['--config', badEnv, '--skip-probe'], {
        io: hDocBad.io,
        pathContext: envTmp.ctx,
        env: {},
      });
      assert.equal(badCode, 1);
      assert.match(
        hDocBad.getOutput(),
        /only supports AZURE_DEVOPS_AUTH_METHOD=pat/,
      );

      // Embedded credentials in AZURE_DEVOPS_ORG_URL must fail doctor
      const credEnv = path.join(envTmp.tmpDir, 'cred.env');
      fs.writeFileSync(
        credEnv,
        [
          'AZURE_DEVOPS_ORG_URL=https://alice:pw@ado.corp/tfs/DefaultCollection',
          'AZURE_DEVOPS_AUTH_METHOD=pat',
          'AZURE_DEVOPS_PAT=abc',
        ].join('\n'),
        { mode: 0o600 },
      );
      const hDocCred = makeIo();
      const credCode = await runDoctorCli(
        ['--config', credEnv, '--skip-probe'],
        {
          io: hDocCred.io,
          pathContext: envTmp.ctx,
          env: {},
        },
      );
      assert.equal(credCode, 1);
      assert.match(
        hDocCred.getOutput(),
        /must not contain embedded credentials/,
      );
      assert.equal(hDocCred.getOutput().includes('alice:pw'), false);

      // --dry-run on corrupted client JSON prints warning + fresh snippet without modifying disk
      const brokenClient = path.join(envTmp.tmpDir, 'broken.json');
      fs.writeFileSync(brokenClient, '{ broken json', 'utf8');
      const hDryCorrupt = makeIo();
      const dryCorruptCode = await runInitCli(
        [
          '--non-interactive',
          '--dry-run',
          '--skip-probe',
          '--org-url',
          'https://dev.azure.com/contoso',
          '--auth',
          'azure-identity',
          '--client',
          'claude-desktop',
          '--client-config',
          brokenClient,
          '--config',
          path.join(envTmp.tmpDir, 'never-written.env'),
        ],
        {
          io: hDryCorrupt.io,
          pathContext: envTmp.ctx,
          env: {},
          detectGitRemote: () => undefined,
        },
      );
      assert.equal(dryCorruptCode, 0);
      assert.match(hDryCorrupt.getOutput(), /Showing a standalone snippet/);
      assert.equal(fs.readFileSync(brokenClient, 'utf8'), '{ broken json');
    } finally {
      envTmp.cleanup();
    }
  });

  void it('prints /healthz and /readyz for docker-http and detects placeholders, OBO creds, CA certs, and 403 scopes in doctor', async () => {
    const envTmp = makeTempCtx('ado-audit-checks-');
    try {
      // 1. docker-http next-step message references /healthz and /readyz (never /health)
      const dockerEnv = path.join(envTmp.tmpDir, 'docker.env');
      const hDocker = makeIo();
      const dockerCode = await runInitCli(
        [
          '--non-interactive',
          '--skip-probe',
          '--org-url',
          'https://dev.azure.com/contoso',
          '--auth',
          'entra-obo',
          '--client',
          'docker-http',
          '--config',
          dockerEnv,
        ],
        {
          io: hDocker.io,
          pathContext: envTmp.ctx,
          env: {},
          detectGitRemote: () => undefined,
        },
      );
      assert.equal(dockerCode, 0, hDocker.getOutput());
      assert.match(hDocker.getOutput(), /GET \/healthz, GET \/readyz/);
      assert.equal(/GET \/health\b/.test(hDocker.getOutput()), false);

      // Doctor must fail on the unedited entra-obo template generated by init
      const hDocOboTemplate = makeIo();
      const oboTemplateCode = await runDoctorCli(
        ['--config', dockerEnv, '--skip-probe'],
        {
          io: hDocOboTemplate.io,
          pathContext: envTmp.ctx,
          env: {},
        },
      );
      assert.equal(oboTemplateCode, 1);
      assert.match(
        hDocOboTemplate.getOutput(),
        /AZURE_DEVOPS_OBO_TENANT_ID and AZURE_DEVOPS_OBO_CLIENT_ID still contain <PLACEHOLDER>/,
      );
      assert.match(
        hDocOboTemplate.getOutput(),
        /entra-obo requires exactly one app credential/,
      );
      assert.match(
        hDocOboTemplate.getOutput(),
        /AZURE_DEVOPS_ALLOWED_HOSTS still contains a <PLACEHOLDER>/,
      );

      // 2. Doctor fails on placeholder PAT, missing NODE_EXTRA_CA_CERTS, and invalid toolsets
      const placeholderEnv = path.join(envTmp.tmpDir, 'placeholder.env');
      fs.writeFileSync(
        placeholderEnv,
        [
          'AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<YOUR_ORG>',
          'AZURE_DEVOPS_AUTH_METHOD=pat',
          'AZURE_DEVOPS_PAT=<YOUR_PAT>',
          'AZURE_DEVOPS_TOOLSETS=not-a-real-toolset',
          'AZURE_DEVOPS_HTTP_AUTH_TOKEN=secret-bearer-token',
          `NODE_EXTRA_CA_CERTS=${path.join(envTmp.tmpDir, 'missing-ca.pem')}`,
        ].join('\n'),
        { mode: 0o644 },
      );
      const hDocPlaceholder = makeIo();
      const phCode = await runDoctorCli(
        ['--config', placeholderEnv, '--skip-probe'],
        {
          io: hDocPlaceholder.io,
          pathContext: envTmp.ctx,
          env: {},
        },
      );
      assert.equal(phCode, 1);
      const phOut = hDocPlaceholder.getOutput();
      assert.match(phOut, /broad permissions/);
      assert.match(phOut, /NODE_EXTRA_CA_CERTS file is missing or unreadable/);
      assert.match(
        phOut,
        /AZURE_DEVOPS_ORG_URL still contains a <PLACEHOLDER>/,
      );
      assert.match(phOut, /Invalid AZURE_DEVOPS_TOOLSETS/);
      assert.match(phOut, /AZURE_DEVOPS_PAT still contains a <PLACEHOLDER>/);

      // 3. Doctor fails on missing OBO certificate file and duplicate OBO credentials
      const certMissingEnv = path.join(envTmp.tmpDir, 'obo-cert.env');
      fs.writeFileSync(
        certMissingEnv,
        [
          'AZURE_DEVOPS_ORG_URL=https://dev.azure.com/contoso',
          'AZURE_DEVOPS_AUTH_METHOD=entra-obo',
          'AZURE_DEVOPS_TRANSPORT=http',
          'AZURE_DEVOPS_HTTP_MODE=stateless',
          'AZURE_DEVOPS_OBO_TENANT_ID=11111111-1111-4111-8111-111111111111',
          'AZURE_DEVOPS_OBO_CLIENT_ID=22222222-2222-4222-8222-222222222222',
          `AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH=${path.join(envTmp.tmpDir, 'missing-obo.pem')}`,
        ].join('\n'),
        { mode: 0o600 },
      );
      const hDocCert = makeIo();
      const certCode = await runDoctorCli(
        ['--config', certMissingEnv, '--skip-probe'],
        {
          io: hDocCert.io,
          pathContext: envTmp.ctx,
          env: {},
        },
      );
      assert.equal(certCode, 1);
      assert.match(
        hDocCert.getOutput(),
        /AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH is missing or unreadable/,
      );

      // 4. Doctor prints tailored PAT scopes when live probe fails with HTTP 403
      const pat403Env = path.join(envTmp.tmpDir, 'pat-403.env');
      fs.writeFileSync(
        pat403Env,
        [
          'AZURE_DEVOPS_ORG_URL=https://dev.azure.com/contoso',
          'AZURE_DEVOPS_AUTH_METHOD=pat',
          'AZURE_DEVOPS_PAT=valid-shape-pat-token',
          'AZURE_DEVOPS_TOOLSETS=ci-debug',
          'AZURE_DEVOPS_READ_ONLY=true',
        ].join('\n'),
        { mode: 0o600 },
      );
      const hDoc403 = makeIo();
      const code403 = await runDoctorCli(['--config', pat403Env], {
        io: hDoc403.io,
        pathContext: envTmp.ctx,
        env: {},
        probePat: () =>
          Promise.resolve({
            ok: false as const,
            status: 403,
            reason: 'Permission denied with HTTP 403.',
            hint: 'Ensure your PAT includes the Project and Team (Read) scope.',
          }),
      });
      assert.equal(code403, 1);
      const out403 = hDoc403.getOutput();
      assert.match(
        out403,
        /https:\/\/dev\.azure\.com\/contoso\/_usersSettings\/tokens/,
      );
      assert.match(out403, /Build \(Read\)/);
      assert.match(out403, /Code \(Read\)/);
      assert.match(out403, /Project and Team \(Read\)/);
      assert.match(out403, /Test Management \(Read\)/);
      assert.equal(out403.includes('Build (Read & Execute)'), false);
    } finally {
      envTmp.cleanup();
    }
  });
});
