import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../shared/errors/index.ts';
import {
  buildClientServerEntry,
  mergeClientMcpConfig,
  renderClaudeCodeCommand,
  renderDockerRunCommand,
  resolveClientConfigPath,
  resolveDefaultEnvFilePath,
  writeFileAtomically,
} from './client-config.ts';

void describe('client-config', () => {
  void it('resolves OS-specific default env file and Claude Desktop paths', () => {
    const macCtx = {
      platform: 'darwin' as const,
      homeDir: '/Users/alice',
      cwd: '/Users/alice/repo',
      env: {},
    };
    assert.equal(
      resolveDefaultEnvFilePath(macCtx),
      '/Users/alice/.config/ado-mcp/ado-mcp.env',
    );
    assert.equal(
      resolveClientConfigPath('claude-desktop', macCtx),
      '/Users/alice/Library/Application Support/Claude/claude_desktop_config.json',
    );

    const winCtx = {
      platform: 'win32' as const,
      homeDir: 'C:\\Users\\alice',
      cwd: 'C:\\repo',
      env: { APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' },
    };
    assert.equal(
      resolveDefaultEnvFilePath(winCtx),
      'C:\\Users\\alice\\AppData\\Roaming\\ado-mcp\\ado-mcp.env',
    );
    assert.equal(
      resolveClientConfigPath('claude-desktop', winCtx),
      'C:\\Users\\alice\\AppData\\Roaming\\Claude\\claude_desktop_config.json',
    );

    const linuxCtx = {
      platform: 'linux' as const,
      homeDir: '/home/alice',
      cwd: '/home/alice/repo',
      env: { XDG_CONFIG_HOME: '/home/alice/.xdg' },
    };
    assert.equal(
      resolveDefaultEnvFilePath(linuxCtx),
      '/home/alice/.xdg/ado-mcp/ado-mcp.env',
    );
    assert.equal(
      resolveClientConfigPath('claude-desktop', linuxCtx),
      '/home/alice/.xdg/Claude/claude_desktop_config.json',
    );
    assert.equal(
      resolveClientConfigPath('cursor', linuxCtx),
      path.join('/home/alice/repo', '.cursor', 'mcp.json'),
    );
    assert.equal(
      resolveClientConfigPath('vscode', linuxCtx),
      path.join('/home/alice/repo', '.vscode', 'mcp.json'),
    );
    assert.equal(resolveClientConfigPath('claude-code', linuxCtx), undefined);
    assert.equal(resolveClientConfigPath('docker-http', linuxCtx), undefined);
    assert.equal(resolveClientConfigPath('env-only', linuxCtx), undefined);
  });

  void it('builds zero-secret client entries using --config', () => {
    const entry = buildClientServerEntry('claude-desktop', {
      envFilePath: '/home/alice/.config/ado-mcp/ado-mcp.env',
    });
    assert.deepEqual(entry, {
      command: 'npx',
      args: [
        '-y',
        '@tiberriver256/mcp-server-azure-devops',
        '--config',
        '/home/alice/.config/ado-mcp/ado-mcp.env',
      ],
    });
    assert.equal('env' in entry, false);

    const vsEntry = buildClientServerEntry('vscode', {
      envFilePath: '/home/alice/.config/ado-mcp/ado-mcp.env',
    });
    assert.equal(vsEntry['type'], 'stdio');
  });

  void it('merges without clobbering siblings, strips UTF-8 BOM, and refuses malformed JSON', () => {
    const existingWithBom =
      '\uFEFF' +
      JSON.stringify({
        theme: 'dark',
        mcpServers: {
          github: { command: 'npx', args: ['-y', '@mcp/github'] },
        },
      });

    const merged = mergeClientMcpConfig(existingWithBom, 'claude-desktop', {
      envFilePath: '/tmp/ado-mcp.env',
    });
    const parsed = JSON.parse(merged) as {
      theme: string;
      mcpServers: Record<string, unknown>;
    };
    assert.equal(parsed.theme, 'dark');
    assert.deepEqual(parsed.mcpServers['github'], {
      command: 'npx',
      args: ['-y', '@mcp/github'],
    });
    assert.ok(parsed.mcpServers['azureDevOps']);

    // VS Code uses "servers"
    const vsMerged = mergeClientMcpConfig(undefined, 'vscode', {
      envFilePath: '/tmp/ado-mcp.env',
    });
    const vsParsed = JSON.parse(vsMerged) as {
      servers: Record<string, { type: string }>;
    };
    const vsAdo = vsParsed.servers['azureDevOps'];
    assert.ok(vsAdo);
    assert.equal(vsAdo.type, 'stdio');

    // Malformed JSON must fail closed
    assert.throws(
      () =>
        mergeClientMcpConfig('{ broken json', 'claude-desktop', {
          envFilePath: '/tmp/ado-mcp.env',
        }),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () =>
        mergeClientMcpConfig('[]', 'cursor', {
          envFilePath: '/tmp/ado-mcp.env',
        }),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () =>
        mergeClientMcpConfig('{"mcpServers": "not-an-object"}', 'cursor', {
          envFilePath: '/tmp/ado-mcp.env',
        }),
      AzureDevOpsValidationError,
    );
  });

  void it('renders safe Claude Code and Docker commands with POSIX single-quoting', () => {
    const cmd = renderClaudeCodeCommand('/home/alice/my config/ado-mcp.env');
    assert.equal(
      cmd,
      "claude mcp add azureDevOps -- npx -y @tiberriver256/mcp-server-azure-devops --config '/home/alice/my config/ado-mcp.env'",
    );

    const docker = renderDockerRunCommand('/tmp/quote\'s "$var"/ado-mcp.env');
    assert.match(
      docker,
      /--env-file '\/tmp\/quote'\\''s "\$var"\/ado-mcp\.env'/,
    );
    assert.equal(docker.includes('AZURE_DEVOPS_TRUSTED_PROXIES'), false);
  });

  void it('writes atomically with 0600 permissions and creates .bak backups on overwrite', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ado-atomic-'));
    try {
      const target = path.join(tmpDir, 'nested', 'ado-mcp.env');
      const first = writeFileAtomically(target, 'A=1\n', {
        mode: 0o600,
        createBackup: true,
      });
      assert.equal(first.backupPath, undefined);
      assert.equal(fs.readFileSync(target, 'utf8'), 'A=1\n');
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(target).mode & 0o777, 0o600);
      }

      const second = writeFileAtomically(target, 'A=2\n', {
        mode: 0o600,
        createBackup: true,
      });
      assert.equal(second.backupPath, `${target}.bak`);
      assert.equal(fs.readFileSync(target, 'utf8'), 'A=2\n');
      assert.equal(fs.readFileSync(`${target}.bak`, 'utf8'), 'A=1\n');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
