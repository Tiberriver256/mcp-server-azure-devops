import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { parseEnv } from 'node:util';
import type { ClientPathContext } from './client-config.ts';
import { renderSelfDocumentingEnvFile } from './env-template.ts';
import { runInitCli } from './init.ts';
import type { TerminalIO, TerminalInputLike } from './prompts.ts';

void describe('CLI differential tests', () => {
  void it('renderSelfDocumentingEnvFile parses identically under Node 24 util.parseEnv and live process.loadEnvFile()', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ado-env-diff-'));
    try {
      const rendered = renderSelfDocumentingEnvFile({
        orgUrl: 'https://ado.corp:8080/tfs/DefaultCollection',
        authMethod: 'pat',
        pat: 'p@t$with#special chars & "quotes"',
        apiVersion: '6.0',
        defaultProject: 'Payments Core',
        toolsets: 'pr-review,boards',
        readOnly: true,
      });

      const envFile = path.join(tmpDir, 'ado-mcp.env');
      fs.writeFileSync(envFile, rendered, 'utf8');

      const fromParseEnv = { ...parseEnv(rendered) };

      const childOut = execFileSync(
        process.execPath,
        [
          '-e',
          `process.loadEnvFile(${JSON.stringify(envFile)});
           const out = {};
           for (const [k, v] of Object.entries(process.env)) {
             if (k.startsWith('AZURE_DEVOPS_')) out[k] = v;
           }
           process.stdout.write(JSON.stringify(out));`,
        ],
        {
          encoding: 'utf8',
          env: { PATH: process.env['PATH'] ?? '' },
        },
      );
      const fromProcessLoadEnvFile = JSON.parse(childOut) as Record<
        string,
        string
      >;

      assert.deepEqual(fromProcessLoadEnvFile, fromParseEnv);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('raw TTY interactive, TERM=dumb numbered interactive, and --non-interactive produce byte-for-byte identical ado-mcp.env and client JSON', async () => {
    const runVariant = async (
      mode: 'tty' | 'dumb' | 'non-interactive',
    ): Promise<{ readonly envText: string; readonly clientJson: string }> => {
      const tmpDir = fs.mkdtempSync(
        path.join(os.tmpdir(), `ado-diff-${mode}-`),
      );
      try {
        const homeDir = path.join(tmpDir, 'home');
        const cwd = path.join(tmpDir, 'work');
        fs.mkdirSync(homeDir, { recursive: true });
        fs.mkdirSync(cwd, { recursive: true });

        const envTarget = path.join(tmpDir, 'out.env');
        const clientTarget = path.join(tmpDir, 'claude_desktop_config.json');
        const ctx: ClientPathContext = {
          platform: 'linux',
          homeDir,
          cwd,
          env: { XDG_CONFIG_HOME: path.join(homeDir, '.config') },
        };

        const input = new PassThrough() as PassThrough & TerminalInputLike;
        const output = new PassThrough();
        const isTTY = mode === 'tty';
        input.isTTY = isTTY;
        input.isRaw = false;
        if (isTTY) {
          input.setRawMode = (raw: boolean) => {
            input.isRaw = raw;
            return input;
          };
        }

        const io: TerminalIO = {
          input,
          output,
          isTTY,
          noColor: true,
          term: isTTY ? 'xterm-256color' : 'dumb',
        };

        const sharedDeps = {
          io,
          pathContext: ctx,
          env: {},
          detectGitRemote: () => undefined,
          probePat: () =>
            Promise.resolve({
              ok: true as const,
              apiVersion: '6.0',
              serverLabel: 'Azure DevOps Server 2020',
              projects: [{ id: '1', name: 'Core' }],
            }),
        };

        if (mode === 'non-interactive') {
          const code = await runInitCli(
            [
              '--non-interactive',
              '--org-url',
              'https://ado.corp:8080/tfs/DefaultCollection',
              '--auth',
              'pat',
              '--pat',
              'diff-secret-token',
              '--project',
              'Core',
              '--toolsets',
              'pr-review',
              '--read-only',
              '--client',
              'claude-desktop',
              '--client-config',
              clientTarget,
              '--config',
              envTarget,
            ],
            sharedDeps,
          );
          assert.equal(code, 0);
        } else if (mode === 'dumb') {
          input.end(
            [
              '1', // Server (on-prem)
              'https://ado.corp:8080/tfs/DefaultCollection',
              '2', // Toolsets: pr-review
              'y', // Read-only: true
              'diff-secret-token',
              '2', // Project: Core (1 is None, 2 is Core)
              '1', // Client: claude-desktop
              envTarget,
            ].join('\n') + '\n',
          );
          const code = await runInitCli(
            ['--client-config', clientTarget],
            sharedDeps,
          );
          assert.equal(code, 0);
        } else {
          // Raw TTY mode: feed each prompt interactively as output prompts appear
          const runPromise = runInitCli(
            ['--client-config', clientTarget],
            sharedDeps,
          );
          const waitFor = (pattern: RegExp): Promise<void> =>
            new Promise((resolve) => {
              let seen = '';
              const onData = (chunk: Buffer | string) => {
                seen +=
                  typeof chunk === 'string' ? chunk : chunk.toString('utf8');
                if (pattern.test(seen)) {
                  output.off('data', onData);
                  resolve();
                }
              };
              output.on('data', onData);
            });

          // Wait slightly for initial select menu, press Enter (Server is index 0)
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 15);
          });
          const pUrl = waitFor(/Collection URL/);
          input.write('\r');
          await pUrl;

          const pToolsets = waitFor(/Toolset exposure/);
          input.write('https://ado.corp:8080/tfs/DefaultCollection\n');
          await pToolsets;

          const pReadOnly = waitFor(/Enable read-only mode/);
          // Press 'j' from All (0) to pr-review (1), Enter
          input.write('j\r');
          await pReadOnly;

          const pPat = waitFor(/Personal Access Token/);
          input.write('y\n');
          await pPat;

          const pProj = waitFor(/Default Azure DevOps project/);
          input.write('diff-secret-token\r');
          await pProj;

          const pClient = waitFor(/Which MCP client/);
          // Arrow down from None (0) to Core (1), Enter
          input.write('\u001b[B\r');
          await pClient;

          const pSave = waitFor(/Save self-documenting ado-mcp\.env to/);
          // Claude Desktop is index 0
          input.write('\r');
          await pSave;

          input.write(`${envTarget}\n`);
          const code = await runPromise;
          assert.equal(code, 0);
        }

        // Normalize temp envTarget path in client JSON so paths compare cleanly
        const envText = fs.readFileSync(envTarget, 'utf8');
        const clientJson = fs
          .readFileSync(clientTarget, 'utf8')
          .replaceAll(envTarget, '<ENV_FILE_PATH>');
        return { envText, clientJson };
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    };

    const nonInteractive = await runVariant('non-interactive');
    const dumb = await runVariant('dumb');
    const tty = await runVariant('tty');

    assert.equal(dumb.envText, nonInteractive.envText);
    assert.equal(dumb.clientJson, nonInteractive.clientJson);
    assert.equal(tty.envText, nonInteractive.envText);
    assert.equal(tty.clientJson, nonInteractive.clientJson);
  });
});
